import { createStore, useStore } from '@luoli/ui/store';
import { ApiError, settingProblems } from './api';
import {
  API_KEY,
  HEADERS,
  checkEndpointValue,
  endpointDrafted,
  endpointRejection,
  endpointValues,
  firstEndpointProblem,
  pruneEndpointDrafts,
  secondsText,
} from './endpoint-rules';
import type { EndpointDrafts, EndpointName, EndpointSecret } from './endpoint-rules';
import { link } from './link';
import { mergeSaved, settings } from './settings';
import type { Problem } from './settings-rules';
import { getSource } from './source';

/* 模型的接口四项（地址、API key、附加请求头、模型）的草稿、测试连接和应用（ADR-0016）。
   和别的设置不同，这四项不是改一项存一项：改了的先是草稿，点「应用」才一起存、一起生效（一次 PATCH，一起成败）；
   「测试连接」把有草稿的几项送去试一次，不保存。
   草稿只留在页面的状态里（这个 store），不进浏览器的存储，刷新就没了；两项密钥的草稿不写日志，API key 的不显示（输入框是
   密码框）。
   应用成功后草稿清掉；没成功时草稿留着，原因写在对应的行下面（核心服务说了是哪一项）或底下一条里。
   和核心服务断开时不能应用、不能测试，草稿留着，重连后接着用。
   数据源是 source.ts 里的 saveSettings、testSettings。 */

export type ProbeState =
  | { phase: 'idle' }
  | { phase: 'busy' }
  | { phase: 'ok'; model: string; seconds: string }
  | { phase: 'fail'; error: string };

interface EndpointState {
  drafts: EndpointDrafts;
  /** 正在输入的那一项：它的草稿不被「和存着的一样」去掉 */
  focused: EndpointName | null;
  /** 这一行下面的红字：校验没过、核心服务没收 */
  errors: Partial<Record<EndpointName, Problem>>;
  /** 不挂在某一行的失败（核心服务没响应、没收但原因里没有这四项）：写在底下一条里 */
  footError: Problem | null;
  applying: boolean;
  probe: ProbeState;
}

export const endpoint = createStore<EndpointState>({
  drafts: {},
  focused: null,
  errors: {},
  footError: null,
  applying: false,
  probe: { phase: 'idle' },
});
export const useEndpoint = () => useStore(endpoint, (s) => s);

const without = <T>(o: Partial<Record<EndpointName, T>>, name: EndpointName) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== name)) as Partial<
    Record<EndpointName, T>
  >;

/** 测试连接的第几次：草稿变了、取消了，上一次还没回来的结果作废 */
let probeGen = 0;
function resetProbe(): ProbeState {
  probeGen++;
  return { phase: 'idle' };
}

/** 草稿变了：这一行的红字、底下的失败、上一次测试连接的结果都清掉 */
function touched(name: EndpointName) {
  return {
    errors: without(endpoint.get().errors, name),
    footError: null,
    probe: resetProbe(),
  };
}

/* ---------- 草稿 ---------- */

/** 输入框里改了一项。密钥的 null 是「应用后清除」，字符串是粘贴的新值（空字符串是输入框开着、还没粘贴） */
export function setEndpointDraft(name: EndpointName, v: string | null) {
  endpoint.set((s) => ({
    drafts: { ...s.drafts, [name]: v } as EndpointDrafts,
    ...touched(name),
  }));
}

/** 替换密钥（不给时是 API key）：打开输入框 */
export function startKeyEdit(name: EndpointSecret = API_KEY) {
  setEndpointDraft(name, '');
}

/** 去掉密钥（不给时是 API key）的草稿（取消替换、撤销清除） */
export function dropKeyDraft(name: EndpointSecret = API_KEY) {
  endpoint.set((s) => ({
    drafts: without(s.drafts, name) as EndpointDrafts,
    ...touched(name),
  }));
}

/** 输入框得到焦点 */
export function focusEndpoint(name: EndpointName) {
  endpoint.set({ focused: name });
}

/** 输入框失去焦点：查这一项，草稿不过就在行下面写原因；和存着的一样了就把键去掉 */
export function blurEndpoint(name: EndpointName) {
  endpoint.set({ focused: null });
  checkEndpointRow(name);
  prune();
}

function checkEndpointRow(name: EndpointName) {
  const s = endpoint.get();
  const items = settings.get().items;
  const v = s.drafts[name];
  if (typeof v !== 'string' || !endpointDrafted(s.drafts, items).includes(name)) {
    endpoint.set({ errors: without(s.errors, name) });
    return;
  }
  const problem = checkEndpointValue(name, v);
  endpoint.set({ errors: problem ? { ...s.errors, [name]: problem } : without(s.errors, name) });
}

/** 丢掉四项的全部草稿（「取消」） */
export function dropEndpointDrafts() {
  endpoint.set({ drafts: {}, errors: {}, footError: null, probe: resetProbe() });
}

/** 草稿和存着的值一样了（改回去了、别的标签页改成了这个值）就去掉键；正在输入的不去 */
function prune() {
  const s = endpoint.get();
  const next = pruneEndpointDrafts(s.drafts, settings.get().items, s.focused);
  if (next !== s.drafts) endpoint.set({ drafts: next });
}
settings.subscribe(prune);

/* ---------- 测试连接 ---------- */

/** 原因：认得的说「核心服务未响应」，核心服务自己报的（503 正在退出等）用它的说明 */
const reachText = (e: unknown) =>
  e instanceof ApiError && e.status !== 0 && e.status !== 400 ? e.message : '核心服务未响应';

/** 失败的结果交回去：核心服务回 400 时，各行下面写原因（返回 true）；认不出是哪一项的，写在底下一条里 */
function rejectedByServer(e: unknown, names: readonly EndpointName[]): boolean {
  if (!(e instanceof ApiError) || e.status !== 400) return false;
  const problems = settingProblems(e);
  const errors: Partial<Record<EndpointName, Problem>> = {};
  for (const name of names) {
    const p = endpointRejection(name, problems);
    if (p) errors[name] = p;
  }
  endpoint.set((s) => ({
    errors: { ...s.errors, ...errors },
    footError: Object.keys(errors).length
      ? null
      : { code: 'rejected', detail: problems?.[0]?.text ?? e.message },
  }));
  return true;
}

/** 测试连接：有草稿的几项送去（没改的用当前的）。返回自己先查没过的第一项（给界面把焦点放过去），都过了是 undefined */
export async function probeEndpoint(): Promise<EndpointName | undefined> {
  const s = endpoint.get();
  if (s.probe.phase === 'busy' || s.applying || link.get().phase === 'down') return undefined;
  const items = settings.get().items;
  const bad = firstEndpointProblem(s.drafts, items);
  if (bad) {
    endpoint.set({ errors: { ...s.errors, [bad.name]: bad.problem } });
    return bad.name;
  }
  const names = endpointDrafted(s.drafts, items);
  const gen = ++probeGen;
  // 上一次核心服务没收的红字去掉（自己先查的都过了，再没收是新的结果）
  endpoint.set({ probe: { phase: 'busy' }, errors: {}, footError: null });
  try {
    const res = await getSource().testSettings(endpointValues(s.drafts, items));
    if (gen !== probeGen) return undefined;
    endpoint.set({
      probe: res.ok
        ? { phase: 'ok', model: res.model, seconds: secondsText(res.durationMs) }
        : { phase: 'fail', error: res.error },
    });
  } catch (e) {
    if (gen !== probeGen) return undefined;
    if (rejectedByServer(e, names)) endpoint.set({ probe: { phase: 'idle' } });
    else endpoint.set({ probe: { phase: 'fail', error: reachText(e) } });
  }
  return undefined;
}

/* ---------- 应用 ---------- */

/** 一项密钥存下的是替换还是清除 */
type SecretChange = 'replaced' | 'cleared';

export type ApplyOutcome =
  /** 存下了：key、headers 是 API key、附加请求头替换了还是清除了（界面另给一句提示） */
  | { ok: true; key?: SecretChange; headers?: SecretChange }
  /** 没存：focus 是自己先查没过的第一项 */
  | { ok: false; focus?: EndpointName };

/** 应用：有草稿的几项一次送出，一起成败。没有草稿、正在应用、连不上核心服务时什么都不做（undefined） */
export async function applyEndpoint(): Promise<ApplyOutcome | undefined> {
  const s = endpoint.get();
  const items = settings.get().items;
  const names = endpointDrafted(s.drafts, items);
  if (!names.length || s.applying || link.get().phase === 'down') return undefined;
  const bad = firstEndpointProblem(s.drafts, items);
  if (bad) {
    endpoint.set({ errors: { ...s.errors, [bad.name]: bad.problem } });
    return { ok: false, focus: bad.name };
  }
  const values = endpointValues(s.drafts, items);
  const change = (name: EndpointSecret): SecretChange | undefined =>
    names.includes(name) ? (s.drafts[name] === null ? 'cleared' : 'replaced') : undefined;
  const key = change(API_KEY);
  const headers = change(HEADERS);
  endpoint.set({ applying: true, errors: {}, footError: null, probe: resetProbe() });
  try {
    const saved = await getSource().saveSettings(values);
    mergeSaved(saved, names);
    endpoint.set((cur) => {
      let drafts = cur.drafts;
      let errors = cur.errors;
      for (const name of names) {
        drafts = without(drafts, name) as EndpointDrafts;
        errors = without(errors, name);
      }
      return { applying: false, drafts, errors, footError: null };
    });
    return { ok: true, ...(key ? { key } : {}), ...(headers ? { headers } : {}) };
  } catch (e) {
    endpoint.set({ applying: false });
    if (!rejectedByServer(e, names)) endpoint.set({ footError: { code: 'failed' } });
    return { ok: false };
  }
}
