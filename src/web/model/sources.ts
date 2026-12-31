import { useMemo } from 'react';
import { createStore, useStore } from '@luoli/ui/store';
import type {
  ListedModel,
  ModelChoice,
  ModelPurpose,
  ModelSource,
  ModelSourcesResponse,
  ModelSourcesState,
  NewSourceModel,
  SettingsTestRequest,
  SettingsTestResponse,
  SourceModel,
} from '../../server/types';
import { ApiError, settingProblems } from './api';
import type { ModelSourcesApi } from './api';
import { draftValue, rejectionOf } from './draft-rules';
import { isDown } from './link';
import { loadSettings, pausesSeq, setModelSources, settings, sourcesSeq } from './settings';
import type { Problem } from './settings-rules';
import {
  DRAFT_FIELDS,
  FIELDS,
  applyOp,
  checkField,
  draftValues,
  draftedFields,
  failureText,
  fieldRejection,
  listFailureText,
  movedIds,
  pruneSourceDrafts,
  purposesOn,
  toModel,
} from './sources-rules';
import type {
  DraftName,
  FieldName,
  ModelPatch,
  SecretName,
  SourceDrafts,
  SourceOp,
  SourcePatch,
} from './sources-rules';
import { reachText, secondsText, without } from './store-util';
import { boundApi } from './sync';

/* 模型来源的状态和操作。核心服务给的样子在 settings.ts（modelSources）；这里是面板自己的几样：
   - 点了就存的改动：发出去以前先照改了的显示，没存进去就弹回去（返回原因，界面写在提示条里）；请求排着一个个发；
   - 每个来源的名称：离开输入框就存，没存进去的字和原因留着；
   - 每个来源「接口」一节其余三项的草稿、测试连接、保存；
   - 「新来源」表单（点「放弃」才清掉）；
   - 获取模型列表：一次只有一处，关掉右栏、换了来源、改了地址或 key，回来的结果作废。 */

/** 「新来源」在获取模型列表里的记号 */
export const NEW_SOURCE = 'new';

export type Probe =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'ok'; model: string; seconds: string }
  | { phase: 'fail'; error: string }
  /** 还缺一样，没有送出去 */
  | { phase: 'invalid'; problem: Problem };

export interface DraftState {
  drafts: SourceDrafts;
  /** 正在输入的那一项：它的草稿不被「和存着的一样」去掉 */
  focused: DraftName | null;
  errors: Partial<Record<DraftName, Problem>>;
  /** 不挂在某一行的失败 */
  footError: Problem | null;
  applying: boolean;
  probe: Probe;
}

export interface AddState {
  name: string;
  baseURL: string;
  apiKey: string;
  headers: string;
  models: SourceModel[];
  errors: Partial<Record<FieldName, Problem>>;
  /** 不挂在某一行的失败 */
  foot: string | null;
  submitting: boolean;
  probe: Probe;
}

export type Adder =
  | { phase: 'idle' }
  | { phase: 'busy'; owner: string }
  | { phase: 'open'; owner: string; list: ListedModel[] }
  | { phase: 'fail'; owner: string; error: string };

/** 一个来源的名称里还没存下的字。和存着的一样、也没在存时没有这一份 */
export interface NameState {
  text: string;
  /** 改过、还没交去存的 */
  dirty: boolean;
  /** 正在存 sent */
  busy: boolean;
  sent?: string;
  /** 正在存时又交来的：这一次回来再存 */
  queued?: string;
  /** 没存的原因 */
  problem?: Problem;
  /** 能不能原样再送一次 */
  retry?: boolean;
}

interface SourcesState {
  /** 还没等到回复的改动，照发出的次序 */
  ops: { n: number; op: SourceOp }[];
  by: Record<string, DraftState>;
  names: Record<string, NameState>;
  add: AddState;
  adder: Adder;
}

const EMPTY_DRAFT: DraftState = {
  drafts: {},
  focused: null,
  errors: {},
  footError: null,
  applying: false,
  probe: { phase: 'idle' },
};
const emptyAdd = (): AddState => ({
  name: '',
  baseURL: '',
  apiKey: '',
  headers: '',
  models: [],
  errors: {},
  foot: null,
  submitting: false,
  probe: { phase: 'idle' },
});

export const sources = createStore<SourcesState>({
  ops: [],
  by: {},
  names: {},
  add: emptyAdd(),
  adder: { phase: 'idle' },
});

/** 整份清空（测试用） */
export function resetSources() {
  chain = Promise.resolve();
  sources.set({ ops: [], by: {}, names: {}, add: emptyAdd(), adder: { phase: 'idle' } });
}

const shown = (server: ModelSourcesState | undefined, ops: SourcesState['ops']) =>
  server && ops.reduce((state, { op }) => applyOp(state, op), server);

/** 此刻界面上该显示的来源和各用途（核心服务给的加上还没等到回复的改动）；还没读到是 undefined */
export const shownSources = () => shown(settings.get().modelSources, sources.get().ops);

export function useModelSources(): ModelSourcesState | undefined {
  const server = useStore(settings, (s) => s.modelSources);
  const ops = useStore(sources, (s) => s.ops);
  return useMemo(() => shown(server, ops), [server, ops]);
}

export const useSourceDraft = (id: string) => useStore(sources, (s) => s.by[id] ?? EMPTY_DRAFT);
export const useSourceName = (id: string) =>
  useStore(sources, (s): NameState | undefined => s.names[id]);
export const useAddForm = () => useStore(sources, (s) => s.add);
export const useAdder = () => useStore(sources, (s) => s.adder);

const stored = (id: string): ModelSource | undefined =>
  settings.get().modelSources?.sources.find((s) => s.id === id);

/* ---------- 请求 ---------- */

const sourcesApi = () => boundApi().modelSources;

let chain: Promise<unknown> = Promise.resolve();

/**
 * 改来源的请求排着一个个发。回复里是整份样子：发出以后没有别的地方换过就用它；换过（事件先到了，暂停状态变了也算）时
 * 分不出谁新，重新取一次
 */
function run<R extends ModelSourcesResponse>(call: (api: ModelSourcesApi) => Promise<R>) {
  const task = chain.then(async () => {
    const seen = sourcesSeq();
    const seenPauses = pausesSeq();
    const res = await call(sourcesApi());
    if (sourcesSeq() === seen && pausesSeq() === seenPauses) setModelSources(res.modelSources);
    else await loadSettings();
    return res;
  });
  chain = task.catch(() => {});
  return task;
}

/* ---------- 点了就存的改动 ---------- */

/** 存下了的带撤销（删除来源没有）；没存进去的带要写在提示条里的原因。什么都没做（连不上、没有变化）是 undefined */
export type Changed =
  { ok: true; undo?: () => Promise<Changed | undefined> } | { ok: false; reason: string };

let opSeq = 0;
async function change<R extends ModelSourcesResponse>(
  op: SourceOp,
  call: (api: ModelSourcesApi) => Promise<R>,
): Promise<{ ok: true; res: R } | { ok: false; reason: string } | undefined> {
  if (isDown()) return undefined;
  const n = ++opSeq;
  sources.set((s) => ({ ops: [...s.ops, { n, op }] }));
  try {
    return { ok: true, res: await run(call) };
  } catch (e) {
    return { ok: false, reason: failureText(e) };
  } finally {
    sources.set((s) => ({ ops: s.ops.filter((x) => x.n !== n) }));
  }
}

const sourceIn = (id: string) => shownSources()?.sources.find((s) => s.id === id);

const order = (ids: string[]) => change({ t: 'order', ids }, (api) => api.order(ids));

/** 调先后：第 from 个挪到第 to 个 */
export async function moveSource(from: number, to: number): Promise<Changed | undefined> {
  const before = shownSources()?.sources.map((s) => s.id);
  const ids = before && movedIds(before, from, to);
  if (!ids) return undefined;
  const out = await order(ids);
  if (!out?.ok) return out;
  return { ok: true, undo: async () => done(await order(before)) };
}

const done = (
  out: { ok: true } | { ok: false; reason: string } | undefined,
): Changed | undefined => (out?.ok ? { ok: true } : out);

const sendSource = (id: string, patch: SourcePatch) =>
  change({ t: 'source', id, patch }, (api) => api.patch(id, patch));

/** 改来源的当前模型、三个开关类的项 */
export async function patchSource(id: string, patch: SourcePatch): Promise<Changed | undefined> {
  const source = sourceIn(id);
  if (!source) return undefined;
  const keys = Object.keys(patch) as (keyof SourcePatch)[];
  if (keys.every((key) => source[key] === patch[key])) return undefined;
  const before = Object.fromEntries(keys.map((key) => [key, source[key]])) as SourcePatch;
  const out = await sendSource(id, patch);
  if (!out?.ok) return out;
  return {
    ok: true,
    undo: async () => {
      const model = before.currentModel;
      // 换回去的模型这时可能已经移除了
      if (model !== undefined && !sourceIn(id)?.models.some((m) => m.id === model))
        return undefined;
      return done(await sendSource(id, before));
    },
  };
}

const sendModel = (id: string, model: string, patch: ModelPatch) =>
  change({ t: 'model', id, model, patch }, (api) => api.patchModel(id, { model, ...patch }));

const sendPurpose = (purpose: ModelPurpose, choice: ModelChoice | null) =>
  change({ t: 'purpose', purpose, choice }, (api) => api.choose(purpose, choice));

/** 撤销以后把当时指着这个模型、被一起改回「与回复相同」的用途指回去 */
async function restorePurposes(
  purposes: readonly ModelPurpose[],
  choice: ModelChoice,
): Promise<Changed> {
  for (const purpose of purposes) {
    if (shownSources()?.purposes[purpose]) continue;
    const out = await sendPurpose(purpose, choice);
    if (out && !out.ok) return out;
  }
  return { ok: true };
}

/** 改一个模型的上下文上限、是否支持图片 */
export async function patchModel(
  id: string,
  model: string,
  patch: ModelPatch,
): Promise<Changed | undefined> {
  const state = shownSources();
  const now = sourceIn(id)?.models.find((m) => m.id === model);
  if (!state || !now) return undefined;
  const keys = Object.keys(patch) as (keyof ModelPatch)[];
  if (keys.every((key) => now[key] === patch[key])) return undefined;
  const before = Object.fromEntries(keys.map((key) => [key, now[key]])) as ModelPatch;
  const purposes = patch.images === false ? purposesOn(state, id, model) : [];
  const out = await sendModel(id, model, patch);
  if (!out?.ok) return out;
  return {
    ok: true,
    undo: async () => {
      const back = await sendModel(id, model, before);
      if (!back?.ok) return back;
      return restorePurposes(purposes, { source: id, model });
    },
  };
}

const sendAdd = (id: string, models: NewSourceModel[]) =>
  change({ t: 'add-models', id, models }, (api) => api.addModels(id, models));

const sendRemove = (id: string, models: string[]) =>
  change({ t: 'remove-models', id, models }, (api) => api.removeModels(id, models));

/** 移除一个模型（当前的那个不移除） */
export async function removeModel(id: string, model: string): Promise<Changed | undefined> {
  const state = shownSources();
  const source = sourceIn(id);
  const gone = source?.models.find((m) => m.id === model);
  if (!state || !source || !gone || source.currentModel === model) return undefined;
  const purposes = purposesOn(state, id, model);
  const out = await sendRemove(id, [model]);
  if (!out?.ok) return out;
  return {
    ok: true,
    undo: async () => {
      const back = await sendAdd(id, [gone]);
      if (!back?.ok) return back;
      return restorePurposes(purposes, { source: id, model });
    },
  };
}

/** 加几个模型。count 是真的加了的个数（已经有的跳过） */
export async function addModels(
  id: string,
  models: NewSourceModel[],
): Promise<(Changed & { count?: number }) | undefined> {
  if (!models.length) return undefined;
  const out = await sendAdd(id, models);
  if (!out?.ok) return out;
  const { added } = out.res;
  return {
    ok: true,
    count: added.length,
    undo: async () => done(await sendRemove(id, added)),
  };
}

/** 改一个用途选的模型 */
export async function choosePurpose(
  purpose: ModelPurpose,
  choice: ModelChoice | null,
): Promise<Changed | undefined> {
  const state = shownSources();
  if (!state) return undefined;
  const before = state.purposes[purpose] ?? null;
  if (before?.source === choice?.source && before?.model === choice?.model) return undefined;
  const out = await sendPurpose(purpose, choice);
  if (!out?.ok) return out;
  return { ok: true, undo: async () => done(await sendPurpose(purpose, before)) };
}

export async function removeSource(id: string): Promise<Changed | undefined> {
  return done(await change({ t: 'remove', id }, (api) => api.remove(id)));
}

/* ---------- 接口的草稿 ---------- */

const draftOf = (id: string): DraftState => sources.get().by[id] ?? EMPTY_DRAFT;
const setDraftState = (id: string, patch: Partial<DraftState>) =>
  sources.set((s) => ({ by: { ...s.by, [id]: { ...(s.by[id] ?? EMPTY_DRAFT), ...patch } } }));

/** 测试连接的第几次（按来源）：草稿变了、取消了，上一次还没回来的结果作废 */
const probeGen = new Map<string, number>();
const nextProbe = (id: string) => {
  const gen = (probeGen.get(id) ?? 0) + 1;
  probeGen.set(id, gen);
  return gen;
};
function resetProbe(id: string): Probe {
  nextProbe(id);
  return { phase: 'idle' };
}

/** 草稿变了：这一行的红字、底下的失败、上一次测试连接的结果都清掉；改了地址、密钥时还在取的模型列表也作废 */
function touched(id: string, name: DraftName, drafts: SourceDrafts) {
  setDraftState(id, {
    drafts,
    errors: without(draftOf(id).errors, name),
    footError: null,
    probe: resetProbe(id),
  });
  dropBusyList(id);
}

/** 输入框里改了一项。密钥的 null 是「保存后清除」，字符串是粘贴的新值（空字符串是输入框开着、还没粘贴） */
export function setDraft(id: string, name: DraftName, v: string | null) {
  touched(id, name, { ...draftOf(id).drafts, [name]: v });
}

/** 去掉一项的草稿（密钥的取消替换、撤销清除） */
export function dropDraft(id: string, name: SecretName) {
  touched(id, name, without(draftOf(id).drafts, name));
}

/** 丢掉这个来源的全部草稿（「放弃」） */
export function dropDrafts(id: string) {
  setDraftState(id, { drafts: {}, errors: {}, footError: null, probe: resetProbe(id) });
  dropBusyList(id);
}

export function focusDraft(id: string, name: DraftName) {
  setDraftState(id, { focused: name });
}

const otherNames = (id: string) =>
  (settings.get().modelSources?.sources ?? []).filter((s) => s.id !== id).map((s) => s.name);

/** 失焦：查这一项，和存着的一样了就把键去掉 */
export function blurDraft(id: string, name: DraftName) {
  setDraftState(id, { focused: null });
  const source = stored(id);
  if (!source) return;
  const { drafts, errors } = draftOf(id);
  const v = drafts[name];
  const drafted = typeof v === 'string' && draftedFields(drafts, source).includes(name);
  const problem = drafted ? checkField(name, v, otherNames(id)) : null;
  setDraftState(id, {
    errors: problem ? { ...errors, [name]: problem } : without(errors, name),
  });
  prune();
}

/* ---------- 名称 ---------- */

const setName = (id: string, next: NameState | undefined) =>
  sources.set((s) => ({ names: next ? { ...s.names, [id]: next } : without(s.names, id) }));

/** 名称框里打字 */
export function editName(id: string, text: string) {
  const cur = sources.get().names[id];
  setName(id, { ...cur, busy: !!cur?.busy, text, dirty: true, problem: undefined });
}

/** 放弃没存下的字，回到存着的名称。正在存时放弃的只是还没交去存的字：回到交了的最后一个，它照样存 */
export function revertName(id: string) {
  const cur = sources.get().names[id];
  if (!cur) return;
  setName(id, cur.busy ? { ...cur, text: cur.queued ?? cur.sent!, dirty: false } : undefined);
}

/** 这一次存下了：before 是撤销时改回的名称 */
export type NameSaved = { before: string } | undefined;

/**
 * 交去存：整理后和存着的一样就什么都不做；自己查不过、连不上时不送，原因留着；正在存时记下来，这一次回来再存。
 * retry：没存进去的，没改过也再送一次（「重试」、Ctrl+S）
 */
export async function commitName(id: string, { retry = false } = {}): Promise<NameSaved> {
  const cur = sources.get().names[id];
  const source = stored(id);
  if (!cur || !source || !(cur.dirty || (retry && cur.problem))) return undefined;
  const name = cur.text.trim();
  if (cur.busy) {
    setName(id, { ...cur, dirty: false, queued: name === cur.sent ? undefined : name });
    return undefined;
  }
  if (name === source.name) {
    setName(id, undefined);
    return undefined;
  }
  const problem = nameProblem(id, name);
  if (problem) {
    setName(id, { ...cur, dirty: false, problem, retry: problem.code === 'failed' });
    return undefined;
  }
  setName(id, { text: cur.text, busy: false, dirty: false });
  return sendName(id, name);
}

/** 交了的名称送之前查不过的原因：空、重名，或者连不上 */
const nameProblem = (id: string, name: string): Problem | null =>
  checkField('name', name, otherNames(id)) ?? (isDown() ? { code: 'failed' } : null);

/** 送一次。名称框里的字（可能又在打别的了）不动 */
async function sendName(id: string, name: string): Promise<NameSaved> {
  const before = stored(id)!.name;
  setName(id, { ...sources.get().names[id]!, sent: name, queued: undefined, busy: true });
  let failed: Problem | undefined;
  try {
    await run((api) => api.patch(id, { name }));
  } catch (e) {
    failed =
      e instanceof ApiError && e.status === 400
        ? (fieldRejection('name', settingProblems(e)) ?? { code: 'rejected', detail: e.message })
        : { code: 'failed' };
  }
  const now = sources.get().names[id];
  const source = stored(id);
  if (!now || !source) return undefined;
  const saved = failed ? undefined : { before };
  const idle = { text: now.text, busy: false, dirty: now.dirty };
  // 排队的那个接着送，正在打别的字也送
  const next = now.queued;
  if (next !== undefined && next !== source.name) {
    const problem = nameProblem(id, next);
    if (!problem) {
      setName(id, idle);
      return sendName(id, next);
    }
    setName(
      id,
      now.dirty ? idle : { ...idle, text: next, problem, retry: problem.code === 'failed' },
    );
  } else if (now.dirty) {
    setName(id, idle);
  } else {
    setName(
      id,
      failed && next === undefined
        ? { ...idle, text: name, problem: failed, retry: true }
        : undefined,
    );
  }
  return saved;
}

/** 撤销改名：和改一次一样存，没存进去时原因写在名称下面 */
export async function undoName(id: string, before: string) {
  if (!stored(id)) return;
  editName(id, before);
  await commitName(id);
}

/** 别处删掉的来源的草稿、名称里的字不留；和存着的一样了的键去掉 */
function prune() {
  const state = settings.get().modelSources;
  if (!state) return;
  const { by } = sources.get();
  let changed = false;
  const next: Record<string, DraftState> = {};
  for (const [id, draft] of Object.entries(by)) {
    const source = state.sources.find((s) => s.id === id);
    if (!source) {
      changed = true;
      continue;
    }
    const drafts = pruneSourceDrafts(draft.drafts, source, draft.focused);
    if (drafts !== draft.drafts) changed = true;
    next[id] = drafts === draft.drafts ? draft : { ...draft, drafts };
  }
  if (changed) sources.set({ by: next });
  for (const [id, n] of Object.entries(sources.get().names)) {
    const source = state.sources.find((s) => s.id === id);
    if (!source || (!n.dirty && !n.busy && n.text.trim() === source.name)) setName(id, undefined);
  }
}
settings.subscribe(prune);

/** 草稿里第一项自己先查不过的 */
function firstProblem(id: string, source: ModelSource) {
  const { drafts } = draftOf(id);
  for (const name of draftedFields(drafts, source)) {
    const v = drafts[name];
    const problem = typeof v === 'string' ? checkField(name, v, otherNames(id)) : null;
    if (problem) return { name, problem };
  }
  return null;
}

/** 失败的结果是核心服务回 400 时，各行下面写原因（返回 true）；认不出是哪一项的写在底下 */
function rejectedByServer(id: string, e: unknown, names: readonly DraftName[]): boolean {
  const r = rejectionOf(e, (problems) => {
    const rows: Partial<Record<DraftName, Problem>> = {};
    for (const name of names) {
      const p = fieldRejection(name, problems);
      if (p) rows[name] = p;
    }
    return rows;
  });
  if (!r) return false;
  setDraftState(id, {
    errors: { ...draftOf(id).errors, ...r.rows },
    footError: r.footText === null ? null : { code: 'rejected', detail: r.footText },
  });
  return true;
}

const probeResult = (res: SettingsTestResponse): Probe =>
  res.ok
    ? { phase: 'ok', model: res.model, seconds: secondsText(res.durationMs) }
    : { phase: 'fail', error: res.error };

/** 测试连接：有草稿的几项送去（没改的用存着的）。返回自己先查没过的第一项 */
export async function probeSource(id: string): Promise<DraftName | undefined> {
  const source = stored(id);
  const d = draftOf(id);
  if (!source || d.probe.phase === 'busy' || d.applying || isDown()) return undefined;
  const bad = firstProblem(id, source);
  if (bad) {
    setDraftState(id, { errors: { ...d.errors, [bad.name]: bad.problem } });
    return bad.name;
  }
  const names = draftedFields(d.drafts, source);
  // 没改过的当前模型不送（用它存着的）
  const values = draftValues(d.drafts, source);
  const body: SettingsTestRequest = { source: id, ...values };
  const gen = nextProbe(id);
  const current = () => probeGen.get(id) === gen;
  setDraftState(id, { probe: { phase: 'busy' }, errors: {}, footError: null });
  try {
    const probe = probeResult(await sourcesApi().test(body));
    if (!current()) return undefined;
    setDraftState(id, { probe });
  } catch (e) {
    if (!current()) return undefined;
    if (rejectedByServer(id, e, names)) setDraftState(id, { probe: { phase: 'idle' } });
    else setDraftState(id, { probe: { phase: 'fail', error: reachText(e) } });
  }
  return undefined;
}

/** 一项密钥存下的是替换还是清除 */
type SecretChange = 'replaced' | 'cleared';

export type ApplyOutcome =
  | { ok: true; apiKey?: SecretChange; headers?: SecretChange }
  /** 没存：focus 是自己先查没过的第一项 */
  | { ok: false; focus?: DraftName };

/** 保存这个来源的草稿：一次送出，一起成败。没有草稿、正在保存、连不上时什么都不做 */
export async function applySource(id: string): Promise<ApplyOutcome | undefined> {
  const source = stored(id);
  const d = draftOf(id);
  if (!source || d.applying || isDown()) return undefined;
  const names = draftedFields(d.drafts, source);
  if (!names.length) return undefined;
  const bad = firstProblem(id, source);
  if (bad) {
    setDraftState(id, { errors: { ...d.errors, [bad.name]: bad.problem } });
    return { ok: false, focus: bad.name };
  }
  const values = draftValues(d.drafts, source);
  const change = (name: SecretName): SecretChange | undefined =>
    names.includes(name) ? (d.drafts[name] === null ? 'cleared' : 'replaced') : undefined;
  const apiKey = change('apiKey');
  const headers = change('headers');
  setDraftState(id, { applying: true, errors: {}, footError: null, probe: resetProbe(id) });
  try {
    await run((api) => api.patch(id, values));
    const cur = draftOf(id);
    let { drafts, errors } = cur;
    for (const name of names) {
      drafts = without(drafts, name);
      errors = without(errors, name);
    }
    setDraftState(id, { applying: false, drafts, errors, footError: null });
    return { ok: true, ...(apiKey ? { apiKey } : {}), ...(headers ? { headers } : {}) };
  } catch (e) {
    setDraftState(id, { applying: false });
    if (!rejectedByServer(id, e, names)) setDraftState(id, { footError: { code: 'failed' } });
    return { ok: false };
  }
}

/* ---------- 新来源 ---------- */

export function setAdd(name: FieldName, v: string) {
  sources.set((s) => ({
    add: { ...s.add, [name]: v, errors: without(s.add.errors, name), foot: null },
  }));
  if (name === 'name') return;
  dropAddProbe();
  dropBusyList(NEW_SOURCE);
}

/** 上一次测试的结果作废：改了接口，或换了拿去测的那个模型 */
const dropAddProbe = () =>
  sources.set((s) => ({ add: { ...s.add, probe: resetProbe(NEW_SOURCE) } }));
/** 换表单里的模型。拿去测的是第一个 */
function setFormModels(next: (models: readonly SourceModel[]) => SourceModel[]) {
  const before = sources.get().add.models;
  const models = next(before);
  sources.set((s) => ({ add: { ...s.add, models, foot: null } }));
  if (models[0]?.id !== before[0]?.id) dropAddProbe();
}

/** 新来源里选好的模型：加在后面（已经有的跳过） */
export function addToForm(models: NewSourceModel[]) {
  setFormModels((have) => {
    const next = [...have];
    for (const m of models) {
      if (!next.some((x) => x.id === m.id)) next.push(toModel(m));
    }
    return next;
  });
}

export function dropFromForm(ids: readonly string[]) {
  setFormModels((have) => have.filter((m) => !ids.includes(m.id)));
}

/** 「放弃」：表单清掉 */
export function resetAdd() {
  nextProbe(NEW_SOURCE);
  sources.set({ add: emptyAdd() });
  dropList(NEW_SOURCE);
}

/** 表单里填过东西没有（算一份草稿） */
export const formStarted = (a: AddState): boolean =>
  !!(a.name.trim() || a.baseURL.trim() || a.apiKey.trim() || a.headers.trim() || a.models.length);

/** 能不能点「添加来源」 */
export const formReady = (a: AddState): boolean =>
  !!(a.name.trim() && a.baseURL.trim() && a.models.length);

/** 核心服务不收时（400）各行下面的原因；认不出是哪一项的写在底下 */
function addRejection(e: unknown): Pick<AddState, 'errors' | 'foot'> | null {
  const r = rejectionOf(e, (problems) => {
    const rows: AddState['errors'] = {};
    for (const name of FIELDS) {
      const p = fieldRejection(name, problems);
      if (p) rows[name] = p;
    }
    return rows;
  });
  return r && { errors: r.rows, foot: r.footText === null ? null : failureText(e) };
}

/** 新来源的测试连接：用表单里填的接口和第一个模型，不保存。地址没填对时返回这一项 */
export async function probeAdd(): Promise<FieldName | undefined> {
  const a = sources.get().add;
  if (a.probe.phase === 'busy' || a.submitting || isDown()) return undefined;
  const set = (patch: Partial<AddState>) => sources.set((s) => ({ add: { ...s.add, ...patch } }));
  const bad = checkField('baseURL', a.baseURL, []);
  if (bad) {
    set({ errors: { ...a.errors, baseURL: bad } });
    return 'baseURL';
  }
  const model = a.models[0]?.id;
  if (!model) {
    set({ probe: { phase: 'invalid', problem: { code: 'model-empty' } } });
    return undefined;
  }
  const gen = nextProbe(NEW_SOURCE);
  set({ probe: { phase: 'busy' }, errors: {}, foot: null });
  try {
    const probe = probeResult(await sourcesApi().test({ ...endpointBody(NEW_SOURCE), model }));
    if (probeGen.get(NEW_SOURCE) === gen) set({ probe });
  } catch (e) {
    if (probeGen.get(NEW_SOURCE) !== gen) return undefined;
    const rejected = addRejection(e);
    if (rejected) set({ ...rejected, probe: { phase: 'idle' } });
    else set({ probe: { phase: 'fail', error: reachText(e) } });
  }
  return undefined;
}

/** 添加来源。成了返回新来源的 id，表单清掉 */
export async function submitAdd(): Promise<string | undefined> {
  const a = sources.get().add;
  if (!formReady(a) || a.submitting || isDown()) return undefined;
  const names = (settings.get().modelSources?.sources ?? []).map((s) => s.name);
  const errors: AddState['errors'] = {};
  for (const name of ['name', 'baseURL'] as const) {
    const problem = checkField(name, a[name], names);
    if (problem) errors[name] = problem;
  }
  if (Object.keys(errors).length) {
    sources.set((s) => ({ add: { ...s.add, errors } }));
    return undefined;
  }
  const body = {
    name: a.name.trim(),
    baseURL: a.baseURL.trim(),
    ...(a.apiKey.trim() ? { apiKey: a.apiKey.trim() } : {}),
    ...(a.headers.trim() ? { headers: a.headers } : {}),
    models: a.models,
  };
  const probe = resetProbe(NEW_SOURCE);
  sources.set((s) => ({ add: { ...s.add, submitting: true, errors: {}, foot: null, probe } }));
  try {
    const res = await run((api) => api.add(body));
    resetAdd();
    return res.id;
  } catch (e) {
    const why = addRejection(e) ?? { errors: {}, foot: failureText(e) };
    sources.set((s) => ({ add: { ...s.add, submitting: false, ...why } }));
    return undefined;
  }
}

/* ---------- 获取模型列表 ---------- */

let listGen = 0;
const closeList = () => {
  listGen++;
  sources.set({ adder: { phase: 'idle' } });
};
/** 收起这一处的列表（还在取的作废）：关掉右栏、换了来源、点「收起」、添加以后 */
export function dropList(owner: string) {
  const { adder } = sources.get();
  if (adder.phase !== 'idle' && adder.owner === owner) closeList();
}
/** 这一处还在取的作废（改了地址或密钥）；已经展开的列表留着 */
function dropBusyList(owner: string) {
  const { adder } = sources.get();
  if (adder.phase === 'busy' && adder.owner === owner) closeList();
}

/** 用哪个接口去取：存着的来源叠上没保存的地址和密钥；新来源用表单里填的 */
function endpointBody(owner: string) {
  if (owner === NEW_SOURCE) {
    const a = sources.get().add;
    if (!a.baseURL.trim()) return undefined;
    return {
      baseURL: a.baseURL.trim(),
      ...(a.apiKey.trim() ? { apiKey: draftValue(a.apiKey) } : {}),
      ...(a.headers.trim() ? { headers: a.headers } : {}),
    };
  }
  const source = stored(owner);
  if (!source) return undefined;
  const values = draftValues(draftOf(owner).drafts, source);
  return { source: owner, ...values };
}

export async function fetchModels(owner: string) {
  const { adder } = sources.get();
  if (isDown() || (adder.phase === 'busy' && adder.owner === owner)) return;
  const body = endpointBody(owner);
  if (!body) return;
  const gen = ++listGen;
  sources.set({ adder: { phase: 'busy', owner } });
  try {
    const res = await sourcesApi().fetchModels(body);
    if (gen !== listGen) return;
    sources.set({
      adder:
        res.result === 'ok'
          ? { phase: 'open', owner, list: res.models }
          : { phase: 'fail', owner, error: listFailureText(res) },
    });
  } catch (e) {
    if (gen !== listGen) return;
    // 送的值不合规（400）：说了是哪一项的写在那一行下面
    const rows = rejectionOf(e, (problems) => {
      const found: Partial<Record<DraftName, Problem>> = {};
      for (const name of DRAFT_FIELDS) {
        const p = fieldRejection(name, problems);
        if (p) found[name] = p;
      }
      return found;
    });
    if (rows) {
      if (owner === NEW_SOURCE) sources.set((s) => ({ add: { ...s.add, errors: rows.rows } }));
      else setDraftState(owner, { errors: rows.rows });
    }
    const error = rows ? (e as ApiError).message : `无法获取模型列表：${reachText(e)}`;
    sources.set({ adder: { phase: 'fail', owner, error } });
  }
}

/* ---------- 草稿的数目 ---------- */

/** 「模型」一组里没保存的：各来源改了几项，「新来源」表单填过的算一份 */
export function sourceDraftCount(): number {
  const state = settings.get().modelSources;
  if (!state) return 0;
  const { by, add } = sources.get();
  const edited = state.sources.reduce(
    (n, source) => n + draftedFields(by[source.id]?.drafts ?? {}, source).length,
    0,
  );
  return edited + (formStarted(add) ? 1 : 0);
}
