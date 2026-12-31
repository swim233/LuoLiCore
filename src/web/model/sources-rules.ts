import type {
  ListedModel,
  ModelChoice,
  ModelListResponse,
  ModelPurpose,
  ModelSource,
  ModelSourcesState,
  ModelSourcesStatus,
  NewSourceModel,
  SettingProblemItem,
  SourceModel,
} from '../../server/types';
import { ApiError, settingProblems } from './api';
import { draftValue, pruneDrafts, textDrafted } from './draft-rules';
import { problemText } from './settings-rules';
import type { Problem } from './settings-rules';

/* 模型来源（ADR 见 docs/behavior/settings.md「模型来源」）的纯逻辑：哪几项算草稿、送之前自己先查哪几条、核心服务不收时换成
   什么字、点了就存的几种改动在回复回来以前怎么显示、拖动换到第几个、模型列表怎么写。不碰界面和网络；状态与操作在 sources.ts。 */

/* ---------- 暂停 ---------- */

/** 此刻回复会先用的那一家：照先后第一个没有暂停的，都暂停着时是第一个。和核心服务是同一条规矩（settings.md「暂停」）；
    这里自己算，不用核心服务给的 using，拖动改先后时等回复的那一下也是对的 */
export const usingSource = (sources: readonly ModelSource[]): string | undefined =>
  (sources.find((s) => !s.paused) ?? sources[0])?.id;

/** 暂停的还剩几分钟：往上取整，最少写 1（到时间核心服务会再推一次，推到之前停在 1） */
export const pauseMinutes = (until: string, now: number): number =>
  Math.max(1, Math.ceil((Date.parse(until) - now) / 60_000));

/** model-sources 事件：照 id 换掉各来源的 paused（事件里没有这一项就是没有暂停），手里没有的 id 不理，别的不动 */
export function withPauses(
  state: ModelSourcesState,
  status: ModelSourcesStatus,
): ModelSourcesState {
  const pauses = new Map(status.sources.map((s) => [s.id, s.paused]));
  return {
    ...state,
    sources: state.sources.map((s) => {
      if (!pauses.has(s.id)) return s;
      const next = { ...s, paused: pauses.get(s.id) };
      if (!next.paused) delete next.paused;
      return next;
    }),
  };
}

/* ---------- 点了就存的改动 ---------- */

/** 一处点了就存的改动。回复回来以前照它显示，没存进去就去掉它（控件弹回去） */
export type SourceOp =
  | { t: 'order'; ids: string[] }
  | { t: 'source'; id: string; patch: SourcePatch }
  | { t: 'model'; id: string; model: string; patch: ModelPatch }
  | { t: 'add-models'; id: string; models: NewSourceModel[] }
  | { t: 'remove-models'; id: string; models: string[] }
  | { t: 'purpose'; purpose: ModelPurpose; choice: ModelChoice | null }
  | { t: 'remove'; id: string };

export type SourcePatch = Partial<
  Pick<ModelSource, 'currentModel' | 'sessionHeader' | 'filesApi' | 'filesApiDays'>
>;
export type ModelPatch = Partial<Pick<SourceModel, 'contextLimit' | 'images'>>;

/** 接口和填写里没写的：上下文不限，支持图片 */
export const toModel = (m: NewSourceModel | ListedModel): SourceModel => ({
  id: m.id,
  contextLimit: m.contextLimit ?? null,
  images: m.images ?? true,
});

/** 指着的模型没有了、图片描述指着的不支持图片了：那个用途改回与回复相同（和核心服务一样） */
function tidy(state: ModelSourcesState): ModelSourcesState {
  const purposes = Object.fromEntries(
    (Object.entries(state.purposes) as [ModelPurpose, ModelChoice][]).filter(
      ([purpose, choice]) => {
        const model = state.sources
          .find((s) => s.id === choice.source)
          ?.models.find((m) => m.id === choice.model);
        return model !== undefined && (purpose !== 'caption' || model.images);
      },
    ),
  );
  return { sources: state.sources, purposes };
}

/** 改动叠到核心服务给的样子上。同一处改动叠两次和叠一次一样（回复已经换进来、改动还没去掉的那一下） */
export function applyOp(state: ModelSourcesState, op: SourceOp): ModelSourcesState {
  const edit = (id: string, change: (s: ModelSource) => ModelSource): ModelSourcesState =>
    tidy({ ...state, sources: state.sources.map((s) => (s.id === id ? change(s) : s)) });
  switch (op.t) {
    case 'order': {
      const at = (s: ModelSource) => {
        const i = op.ids.indexOf(s.id);
        return i < 0 ? op.ids.length : i;
      };
      return { ...state, sources: [...state.sources].sort((a, b) => at(a) - at(b)) };
    }
    case 'source':
      return edit(op.id, (s) => ({ ...s, ...op.patch }));
    case 'model':
      return edit(op.id, (s) => ({
        ...s,
        models: s.models.map((m) => (m.id === op.model ? { ...m, ...op.patch } : m)),
      }));
    case 'add-models':
      return edit(op.id, (s) => ({
        ...s,
        models: [
          ...s.models,
          ...op.models.filter((m) => !s.models.some((x) => x.id === m.id)).map(toModel),
        ],
      }));
    case 'remove-models':
      return edit(op.id, (s) => ({
        ...s,
        models: s.models.filter((m) => m.id === s.currentModel || !op.models.includes(m.id)),
      }));
    case 'purpose': {
      const purposes = { ...state.purposes };
      if (op.choice) purposes[op.purpose] = op.choice;
      else delete purposes[op.purpose];
      return { ...state, purposes };
    }
    case 'remove':
      return tidy({ ...state, sources: state.sources.filter((s) => s.id !== op.id) });
  }
}

/** 指着这个模型的几个用途（撤销移除、撤销关掉支持图片时一起改回去） */
export function purposesOn(
  state: ModelSourcesState,
  source: string,
  model: string,
): ModelPurpose[] {
  return (Object.entries(state.purposes) as [ModelPurpose, ModelChoice][])
    .filter(([, c]) => c.source === source && c.model === model)
    .map(([purpose]) => purpose);
}

/** 把第 from 个挪到第 to 个以后各来源 id 的次序；挪不动（出界、没挪）是 null */
export function movedIds(ids: readonly string[], from: number, to: number): string[] | null {
  if (from === to || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** 拖动中的一行此刻偏多少、松手会落在第几个。往下拖看下边、往上拖看上边：过了别的行的中线就换到它那里 */
export function dragAt(
  rows: readonly { top: number; height: number }[],
  from: number,
  moved: number,
): { dy: number; to: number } {
  const row = rows[from];
  const bottom = (r: { top: number; height: number }) => r.top + r.height;
  const first = rows[0].top - row.top;
  const last = bottom(rows[rows.length - 1]) - bottom(row);
  const dy = Math.max(first, Math.min(last, moved));
  let to = from;
  rows.forEach((r, i) => {
    const mid = r.top + r.height / 2;
    if (i > from && bottom(row) + dy > mid) to++;
    if (i < from && row.top + dy < mid) to--;
  });
  return { dy, to };
}

/* ---------- 草稿 ---------- */

/** 右栏「接口」一节里点「保存」才生效的三项，照界面上的次序（也是请求体里的字段名） */
export const DRAFT_FIELDS = ['baseURL', 'apiKey', 'headers'] as const;
export type DraftName = (typeof DRAFT_FIELDS)[number];
/** 「接口」一节的全部四项。存着的来源的名称不是草稿（离开输入框就存），「新来源」表单里四项一起送 */
export type FieldName = 'name' | DraftName;
export const FIELDS: readonly FieldName[] = ['name', ...DRAFT_FIELDS];
export type SecretName = 'apiKey' | 'headers';
export const isSecretName = (name: FieldName): name is SecretName =>
  name === 'apiKey' || name === 'headers';

/** 改过、还没保存的。地址是输入框里的字；两项密钥是粘贴的新值，null 是「保存后清除」。键在不一定算草稿 */
export type SourceDrafts = {
  baseURL?: string;
  apiKey?: string | null;
  headers?: string | null;
};

export function isSourceDraft(name: DraftName, drafts: SourceDrafts, source: ModelSource): boolean {
  if (!(name in drafts)) return false;
  const v = drafts[name];
  if (isSecretName(name)) return v === null || (typeof v === 'string' && v.trim() !== '');
  return textDrafted(v, source[name]);
}

export const draftedFields = (drafts: SourceDrafts, source: ModelSource): DraftName[] =>
  DRAFT_FIELDS.filter((name) => isSourceDraft(name, drafts, source));

/** 有草稿的几项送出去的值：文字去掉首尾空白，清除送空字符串；附加请求头照原样（核心服务报的行号照输入框里的实际行） */
export function draftValues(
  drafts: SourceDrafts,
  source: ModelSource,
): Partial<Record<DraftName, string>> {
  return Object.fromEntries(
    draftedFields(drafts, source).map((name) => [
      name,
      draftValue(drafts[name], name !== 'headers'),
    ]),
  );
}

export function pruneSourceDrafts(
  drafts: SourceDrafts,
  source: ModelSource,
  focused: DraftName | null,
): SourceDrafts {
  return pruneDrafts(
    drafts,
    (name) => name === focused || isSecretName(name) || isSourceDraft(name, drafts, source),
  );
}

/** 送之前自己先查的：名称须填、不和别的来源重复（不分大小写）；地址须填、是合法的 http 或 https 地址 */
export function checkField(
  name: FieldName,
  v: string,
  otherNames: readonly string[],
): Problem | null {
  const t = v.trim();
  if (name === 'name') {
    if (!t) return { code: 'required' };
    const same = otherNames.some((x) => x.toLowerCase() === t.toLowerCase());
    return same ? { code: 'name-taken' } : null;
  }
  if (name === 'baseURL') {
    if (!t) return { code: 'required' };
    if (!URL.canParse(t)) return { code: 'url-bad' };
    return /^https?:$/.test(new URL(t).protocol) ? null : { code: 'url-scheme' };
  }
  return null;
}

/** 核心服务不收时这一项的原因；原因里没有这一项的是 undefined */
export function fieldRejection(
  name: FieldName,
  problems: readonly SettingProblemItem[] | undefined,
): Problem | undefined {
  const hit = problems?.find((p) => p.name === name);
  if (!hit) return undefined;
  switch (hit.code) {
    case 'required':
    case 'url-scheme':
    case 'name-taken':
      return { code: hit.code };
    case 'url':
      return { code: 'url-bad' };
    default:
      return { code: 'rejected', detail: hit.text };
  }
}

/** 说来源本身的几种不过：核心服务给的那句话就是要显示的 */
const OWN_WORDS = new Set([
  'context-limit',
  'too-many',
  'no-images',
  'last-source',
  'model-in-use',
  'order-stale',
  'source-missing',
  'model-missing',
  'name-taken',
]);

/** 点了就存的改动没存进去时，提示条里写的原因 */
export function failureText(e: unknown): string {
  const failed = problemText({ code: 'failed' }, '');
  if (!(e instanceof ApiError) || e.status === 0) return failed;
  const first = settingProblems(e)?.[0];
  if (first && OWN_WORDS.has(first.code)) return first.text;
  if (e.status === 400) {
    return problemText({ code: 'rejected', detail: first?.text ?? e.message }, '');
  }
  return e.message;
}

/* ---------- 各用途的模型 ---------- */

/** 各用途，照界面上的次序：名称和名称下面的说明 */
export const PURPOSES: readonly { purpose: ModelPurpose; label: string; desc?: string }[] = [
  { purpose: 'caption', label: '图片描述', desc: '' },
  { purpose: 'title', label: '标题摘要' },
  { purpose: 'merge', label: '合并往事' },
  { purpose: 'worker', label: 'worker' },
  {
    purpose: 'summary',
    label: '整理记忆与摘要',
    desc: '注意：使用额外的模型可能会产生大量的缓存未命中计费',
  },
];

/** 下拉框的值须是字符串且不能为空：来源和模型写成一个 JSON 数组，「与回复相同」另用一个 */
export const SAME_AS_REPLY = 'same';
export const choiceValue = (c: ModelChoice | undefined): string =>
  c ? JSON.stringify([c.source, c.model]) : SAME_AS_REPLY;
export function choiceOf(value: string): ModelChoice | null {
  if (value === SAME_AS_REPLY) return null;
  const [source, model] = JSON.parse(value) as [string, string];
  return { source, model };
}

/** 下拉框的选项。source、model 分开给：界面写成「来源 · 模型」，放不下时先省略来源的名字 */
export function choiceOptions(sources: readonly ModelSource[], purpose: ModelPurpose) {
  return [
    { value: SAME_AS_REPLY, source: undefined, model: '与回复相同' },
    ...sources.flatMap((s) =>
      s.models.map((m) => {
        const no = purpose === 'caption' && !m.images;
        return {
          value: choiceValue({ source: s.id, model: m.id }),
          source: s.name,
          model: m.id,
          disabled: no,
          hint: no ? '不支持图片' : undefined,
        };
      }),
    ),
  ];
}

/* ---------- 模型列表 ---------- */

/** 名单里模型名右边的几个字：上下文长度、是否支持图片，接口没给的不写 */
export const listedInfo = (m: ListedModel): string =>
  [
    m.contextLimit === undefined ? null : `${m.contextLimit / 1000}k`,
    m.images === undefined ? null : m.images ? '支持图片' : '不支持图片',
  ]
    .filter(Boolean)
    .join(' · ');

/** 不分大小写，按包含匹配 */
export function searchModels(list: readonly ListedModel[], query: string): readonly ListedModel[] {
  const q = query.trim().toLowerCase();
  return q ? list.filter((m) => m.id.toLowerCase().includes(q)) : list;
}

/** 列表没取到时写在钮旁边的话 */
export function listFailureText(res: Exclude<ModelListResponse, { result: 'ok' }>): string {
  switch (res.result) {
    case 'unsupported':
      return '此接口未提供模型列表，请手动填写。';
    case 'empty':
      return '模型列表为空，请手动填写。';
    case 'failed':
      return `无法获取模型列表：${res.error}`;
  }
}
