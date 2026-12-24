import { createStore, useStore } from '@luoli/ui/store';
import type { HistoryStatusResponse } from '../../server/types';
import { rejectionOf } from './draft-rules';
import {
  EMB_KEY,
  checkHistoryValue,
  firstHistoryProblem,
  historyDrafted,
  historyRejection,
  historyTestProblem,
  historyTestValues,
  historyValues,
  pruneHistoryDrafts,
} from './history-rules';
import type { HistoryDrafts, HistoryName, HistoryProbe } from './history-rules';
import { isDown } from './link';
import { mergeSaved, settings } from './settings';
import type { Problem } from './settings-rules';
import { reachText, without } from './store-util';
import { boundApi } from './sync';

/* 「历史消息」一组的语义检索五项（向量服务）的草稿、测试连接、应用，和索引的状态（检索历史消息，docs/behavior/history.md）。
   做法同模型来源接口的草稿（sources.ts）：改了的先是草稿，点「应用」才一起存、一起生效（一次 PATCH，五项一起成败）；
   「测试连接」把有草稿的地址、模型、API key 送去试一次（POST /api/settings/history/test），不保存，前缀不送。
   草稿只留在页面的状态里（这个 store），不进浏览器的存储，刷新就没了；API key 的草稿不写日志，输入框是密码框。
   应用成功后草稿清掉；没成功时草稿留着，原因写在对应的行下面（核心服务说了是哪一项）或底下一条里。
   和核心服务断开时不能应用、不能测试，草稿留着，重连后接着用。
   状态（GET /api/settings/history）：打开这一组、应用成功、测试连接成功以后取一次，正在计算时界面另定时重取（widgets/settings/History.tsx），不推实时事件；取不到时沿用上一次的。
   保存、状态、测试连接都走绑定的接口（boundApi）。 */

interface HistoryState {
  drafts: HistoryDrafts;
  /** 正在输入的那一项：它的草稿不被「和存着的一样」去掉 */
  focused: HistoryName | null;
  /** 这一行下面的红字：校验没过、核心服务没收 */
  errors: Partial<Record<HistoryName, Problem>>;
  /** 不挂在某一行的失败（核心服务没响应、没收但原因里没有这五项）：写在底下一条里 */
  footError: Problem | null;
  applying: boolean;
  probe: HistoryProbe;
  /** 索引的状态：还没取到过是 null */
  status: HistoryStatusResponse | null;
}

export const history = createStore<HistoryState>({
  drafts: {},
  focused: null,
  errors: {},
  footError: null,
  applying: false,
  probe: { phase: 'idle' },
  status: null,
});
export const useHistory = () => useStore(history, (s) => s);

/** 测试连接的第几次：草稿变了、取消了，上一次还没回来的结果作废 */
let probeGen = 0;
function resetProbe(): HistoryProbe {
  probeGen++;
  return { phase: 'idle' };
}

/** 草稿变了：这一行的红字、底下的失败、上一次测试连接的结果都清掉 */
function touched(name: HistoryName) {
  return {
    errors: without(history.get().errors, name),
    footError: null,
    probe: resetProbe(),
  };
}

/* ---------- 草稿 ---------- */

/** 输入框里改了一项。API key 的 null 是「应用后清除」，字符串是粘贴的新值（空字符串是输入框开着、还没粘贴） */
export function setHistoryDraft(name: HistoryName, v: string | null) {
  history.set((s) => ({
    drafts: { ...s.drafts, [name]: v } as HistoryDrafts,
    ...touched(name),
  }));
}

/** 替换 API key：打开输入框 */
export function startHistoryKeyEdit() {
  setHistoryDraft(EMB_KEY, '');
}

/** 去掉 API key 的草稿（取消替换、撤销清除） */
export function dropHistoryKeyDraft() {
  history.set((s) => ({
    drafts: without(s.drafts, EMB_KEY),
    ...touched(EMB_KEY),
  }));
}

export function focusHistory(name: HistoryName) {
  history.set({ focused: name });
}

/**
 * 输入框失去焦点：查这一项，草稿不过就在行下面写原因。已有的红字不在这里去掉（改这一项时才去，见 touched）：测试连接
 * 查出「请填写接口地址」以后点别的钮，输入框失焦，红字一消失，底下的钮上移，那一下点击就落空了。
 * 和存着的一样了就把键去掉
 */
export function blurHistory(name: HistoryName) {
  history.set({ focused: null });
  const s = history.get();
  const v = s.drafts[name];
  if (typeof v === 'string' && historyDrafted(s.drafts, settings.get().items).includes(name)) {
    const problem = checkHistoryValue(name, v);
    if (problem) history.set({ errors: { ...s.errors, [name]: problem } });
  }
  prune();
}

/** 丢掉五项的全部草稿（「放弃」） */
export function dropHistoryDrafts() {
  history.set({ drafts: {}, errors: {}, footError: null, probe: resetProbe() });
}

/** 草稿和存着的值一样了（改回去了、别的标签页改成了这个值）就去掉键；正在输入的不去 */
function prune() {
  const s = history.get();
  const next = pruneHistoryDrafts(s.drafts, settings.get().items, s.focused);
  if (next !== s.drafts) history.set({ drafts: next });
}
settings.subscribe(prune);

/** 有几项草稿（分组名后面的数字、关页面前问不问用） */
export const historyDraftCount = (): number =>
  historyDrafted(history.get().drafts, settings.get().items).length;

/* ---------- 状态 ---------- */

let statusGen = 0;
/** 取一次索引的状态（打开这一组、应用成功、测试连接成功以后）。取不到（接口没有、核心服务没响应）就沿用上一次的，不报错 */
export async function refreshHistoryStatus(): Promise<void> {
  const gen = ++statusGen;
  try {
    const res = await boundApi().historyStatus();
    if (gen === statusGen) history.set({ status: res });
  } catch {
    /* 用原来的 */
  }
}

/* ---------- 测试连接 ---------- */

/** 核心服务回 400 时，各行下面写原因（返回 true）；认不出是哪一项的，写在底下一条里 */
function rejectedByServer(e: unknown, names: readonly HistoryName[]): boolean {
  const r = rejectionOf(e, (problems) => {
    const rows: Partial<Record<HistoryName, Problem>> = {};
    for (const name of names) {
      const p = historyRejection(name, problems);
      if (p) rows[name] = p;
    }
    return rows;
  });
  if (!r) return false;
  history.set((s) => ({
    errors: { ...s.errors, ...r.rows },
    footError: r.footText === null ? null : { code: 'rejected', detail: r.footText },
  }));
  return true;
}

/** 测试连接：有草稿的地址、模型、API key 送去（没改的用当前的）。返回自己先查没过的第一项（给界面把焦点放过去），都过了是 undefined */
export async function probeHistory(): Promise<HistoryName | undefined> {
  const s = history.get();
  if (s.probe.phase === 'busy' || s.applying || isDown()) return undefined;
  const items = settings.get().items;
  const bad = historyTestProblem(s.drafts, items);
  if (bad) {
    history.set({ errors: { ...s.errors, [bad.name]: bad.problem } });
    return bad.name;
  }
  const names = historyDrafted(s.drafts, items);
  const gen = ++probeGen;
  history.set({ probe: { phase: 'busy' }, errors: {}, footError: null });
  try {
    const res = await boundApi().testHistory(historyTestValues(s.drafts, items));
    if (gen !== probeGen) return undefined;
    history.set({
      probe: res.ok
        ? { phase: 'ok', dimensions: res.dimensions, durationMs: res.durationMs }
        : { phase: 'fail', error: res.error },
    });
    // 通了以后核心服务那边后台等着再试的计算立刻重来：状态多半是「正在计算」
    if (res.ok) void refreshHistoryStatus();
  } catch (e) {
    if (gen !== probeGen) return undefined;
    if (rejectedByServer(e, names)) history.set({ probe: { phase: 'idle' } });
    else history.set({ probe: { phase: 'fail', error: reachText(e) } });
  }
  return undefined;
}

/* ---------- 应用 ---------- */

export type HistoryApplyOutcome =
  /** 存下了：key 是 API key 替换了还是清除了（界面另给一句提示） */
  | { ok: true; key?: 'replaced' | 'cleared' }
  /** 没存：focus 是自己先查没过的第一项 */
  | { ok: false; focus?: HistoryName };

/** 应用：有草稿的几项一次送出，一起成败。没有草稿、正在应用、连不上核心服务时什么都不做（undefined） */
export async function applyHistory(): Promise<HistoryApplyOutcome | undefined> {
  const s = history.get();
  const items = settings.get().items;
  const names = historyDrafted(s.drafts, items);
  if (!names.length || s.applying || isDown()) return undefined;
  const bad = firstHistoryProblem(s.drafts, items);
  if (bad) {
    history.set({ errors: { ...s.errors, [bad.name]: bad.problem } });
    return { ok: false, focus: bad.name };
  }
  const values = historyValues(s.drafts, items);
  const key = names.includes(EMB_KEY)
    ? s.drafts[EMB_KEY] === null
      ? ('cleared' as const)
      : ('replaced' as const)
    : undefined;
  history.set({ applying: true, errors: {}, footError: null, probe: resetProbe() });
  try {
    const saved = (await boundApi().patchSettings(values)).items;
    mergeSaved(saved, names);
    history.set((cur) => {
      let drafts = cur.drafts;
      let errors = cur.errors;
      for (const name of names) {
        drafts = without(drafts, name);
        errors = without(errors, name);
      }
      return { applying: false, drafts, errors, footError: null };
    });
    void refreshHistoryStatus();
    return { ok: true, ...(key ? { key } : {}) };
  } catch (e) {
    history.set({ applying: false });
    if (!rejectedByServer(e, names)) history.set({ footError: { code: 'failed' } });
    return { ok: false };
  }
}
