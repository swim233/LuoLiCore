import { createStore, useStore } from '@luoli/ui/store';
import type {
  MemoriesResponse,
  Memory,
  MemoryBackup,
  MemoryMergeEndEvent,
  MemoryMergeResult,
  MemoryMergeStartEvent,
} from '../../server/types';
import { ApiError } from './api';
import { link } from './link';
import {
  DEFAULT_LIMITS,
  checkMemory,
  checkText,
  failedText,
  maxCharsOf,
  problemText,
  sameContent,
} from './memory-rules';
import type { MemoryLimits, MemoryOp } from './memory-rules';
import { bus } from './bus';
import { applyMemoryCount, boundApi } from './sync';

/* 记忆的数据层（ADR-0019）：每个会话的记忆列表、最近的留底、三个上限，和面板上的操作与草稿。
   - 条数来自会话行（sync.ts 的 applyMemoryCount：SSE 的 memory 事件只改条数）；列表只在弹出框开着时取：
     打开时取一次（watchMemories），开着的时候这个会话来了 memory 事件就重新取，重连以后开着的重新取；关着时来的事件只标「过期」，下次打开重新取；
   - 往事（合并成的较早事件的概要，每个会话至多一条）单独放在列表的 digest 里，不混进 memories（条数、上限、新增都不含它）；
     修改、删除它和普通的一样，用它的编号，只是字数上限另算；清空连它一起清，撤销、恢复时放回它；
   - 操作（新增、更新、删除、清空、撤销、恢复）各调一个接口，等接口回来再改列表（不先改再回滚）；进行中的那一条有「处理中」的样子（busy），同一条不重复发；
   - 合并（立即合并的、每天定时的）：「正在合并」以核心服务说的为准，按会话记在 merging 里：列出记忆时带的、merge_start、merge_end；
     立即合并的接口马上回「已开始」，结果由 merge_end 告知，列表靠 memory 事件刷新、不自己再取。提示条只给本页点的那一次出：回了「已开始」的会话记在 mine 里
     （换会话、关全屏再回来结果到了照样出；刷新页面就没了，之前点的那次结束时不出），结果到了发 bus 的 memory:merged，提示条在 widgets 里接；
     出错时接口给的是代号加一句话，换成面板自己的字（memory-rules.ts 的 problemText）；
   - 草稿：新增框里打了一半的字、正在修改的那一条和它的草稿，按会话留在这个 store 里：弹出框关了再开还在，刷新就没了，不进浏览器的存储；
   - 这里不碰界面（提示条在 widgets/sessions/memory-actions.ts）。接口来自 boundApi()：正式构建连真的接口，开发模式是模拟的服务。 */

export interface MemoryList {
  /** loading：第一次的还没回来（或过期了要重新取）；ready；error：没取到（还没有取到过） */
  load: 'loading' | 'ready' | 'error';
  error: string;
  /** 全部普通记忆，按新增的先后（不含往事） */
  memories: Memory[];
  /** 往事；没有时是 undefined */
  digest: Memory | undefined;
  /** 最近的留底，由新到旧 */
  backups: MemoryBackup[];
  limits: MemoryLimits;
  /** 关着时来了 memory 事件：下次打开不显示手上的旧内容，重新取 */
  stale: boolean;
}

interface MemoryState {
  lists: Record<string, MemoryList>;
  /** 进行中的操作，键见 opKey */
  busy: Record<string, true>;
  /** 没成功的原因（面板的字），键见 opKey */
  errors: Record<string, string>;
  /** 正在合并的会话（核心服务说的，定时的合并也算） */
  merging: Record<string, true>;
  /** 本页点的立即合并，接口回了「已开始」、结果（merge_end）还没到的会话：结果到了给提示条 */
  mine: Record<string, true>;
  /** 新增框里的草稿，按会话 */
  addDrafts: Record<string, string>;
  /** 正在修改哪一条（编号，不带 #），按会话 */
  editing: Record<string, string>;
  /** 修改的草稿：会话 → 编号 → 全文。点别的条的「修改」时这一条的草稿留着 */
  editDrafts: Record<string, Record<string, string>>;
}

export const memory = createStore<MemoryState>({
  lists: {},
  busy: {},
  errors: {},
  merging: {},
  mine: {},
  addDrafts: {},
  editing: {},
  editDrafts: {},
});
export function useMemory<R>(selector: (s: MemoryState) => R): R {
  return useStore(memory, selector);
}

/** 一个操作的键：会话、哪种操作、对象（编号、留底的 id；新增、清空没有对象） */
export const opKey = (convId: string, op: MemoryOp, target: string | number = ''): string =>
  `${convId}|${op}|${target}`;

const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const emptyList = (): MemoryList => ({
  load: 'loading',
  error: '',
  memories: [],
  digest: undefined,
  backups: [],
  limits: DEFAULT_LIMITS,
  stale: false,
});

function patchList(convId: string, patch: Partial<MemoryList>) {
  memory.set((s) => ({
    lists: { ...s.lists, [convId]: { ...(s.lists[convId] ?? emptyList()), ...patch } },
  }));
}

const limitsOf = (convId: string): MemoryLimits =>
  memory.get().lists[convId]?.limits ?? DEFAULT_LIMITS;

/* ---------- 读 ---------- */

/** 每个会话里最近一次本地操作落地的序号：取列表期间有操作落地了，这一份取回来是旧的，丢掉再取一次 */
const gens = new Map<string, number>();
const bump = (convId: string) => gens.set(convId, (gens.get(convId) ?? 0) + 1);
/** 正在取的；取的时候又来了要求就记下 again，这一次取完再取一次（合并） */
const fetching = new Map<string, { again: boolean }>();
/** 弹出框开着的会话（数：窗口里和全屏里可能各开一个） */
const watching = new Map<string, number>();

/** 每个会话里合并的事件（merge_start、merge_end）来过的次数：取列表期间来过，列表里的「正在合并」就是旧的，不采用 */
const mergeGens = new Map<string, number>();
/** 立即合并的请求在路上的会话：回应到之前就来了的 merge_start、merge_end 记在这里（见 mergeMemories） */
const asking = new Map<string, { started: boolean; result?: MemoryMergeResult }>();

/** 取回来的列表放进去；正在修改的那一条（含往事）已经不在了（洛璃删了、合并了）时，修改和它的草稿一起去掉 */
function applyList(convId: string, res: MemoriesResponse) {
  memory.set((s) => {
    const refs = new Set([...res.memories, ...(res.digest ? [res.digest] : [])].map((m) => m.ref));
    const next: Partial<MemoryState> = {
      lists: {
        ...s.lists,
        [convId]: {
          load: 'ready',
          error: '',
          memories: res.memories,
          digest: res.digest,
          backups: res.backups,
          // 旧的核心服务没给的上限（往事的字数）按默认的算
          limits: { ...DEFAULT_LIMITS, ...res.limits },
          stale: false,
        },
      },
    };
    const editing = s.editing[convId];
    if (editing && !refs.has(editing)) next.editing = without(s.editing, convId);
    const drafts = s.editDrafts[convId];
    if (drafts && Object.keys(drafts).some((ref) => !refs.has(ref))) {
      next.editDrafts = {
        ...s.editDrafts,
        [convId]: Object.fromEntries(Object.entries(drafts).filter(([ref]) => refs.has(ref))),
      };
    }
    return next;
  });
}

async function refresh(convId: string): Promise<void> {
  const running = fetching.get(convId);
  if (running) {
    running.again = true;
    return;
  }
  const job = { again: false };
  fetching.set(convId, job);
  try {
    do {
      job.again = false;
      const gen = gens.get(convId) ?? 0;
      const mergeGen = mergeGens.get(convId) ?? 0;
      try {
        const res = await boundApi().memories(convId);
        if ((gens.get(convId) ?? 0) !== gen) {
          job.again = true;
          continue;
        }
        applyList(convId, res);
        // 取的期间来过合并的事件（含本页的「已开始」回应）时，那些比这份列表新，「正在合并」以它们为准
        if ((mergeGens.get(convId) ?? 0) === mergeGen) syncMerging(convId, !!res.merging);
      } catch (e) {
        // 已经取到过的，再取失败就照旧（连接状态由 link 管）；还没有的写读取失败，能重试
        const cur = memory.get().lists[convId];
        if (!cur || cur.load !== 'ready') patchList(convId, { load: 'error', error: messageOf(e) });
      }
    } while (job.again);
  } finally {
    fetching.delete(convId);
  }
}

/**
 * 弹出框打开时调：取一次，返回取消的函数（关掉时调）。手上有旧列表并且没过期的先显示着，悄悄更新；
 * 过期的（关着时来过 memory 事件）、还没有的显示「加载中」
 */
export function watchMemories(convId: string): () => void {
  watching.set(convId, (watching.get(convId) ?? 0) + 1);
  const cur = memory.get().lists[convId];
  if (!cur || cur.stale || cur.load === 'error') patchList(convId, { load: 'loading', error: '' });
  void refresh(convId);
  let off = false;
  return () => {
    if (off) return;
    off = true;
    const n = (watching.get(convId) ?? 1) - 1;
    if (n > 0) watching.set(convId, n);
    else watching.delete(convId);
  };
}

/** 「记忆读取失败」的「重试」 */
export function retryMemories(convId: string) {
  patchList(convId, { load: 'loading', error: '' });
  void refresh(convId);
}

/** SSE 的 memory 事件：条数照事件改；开着的会话重新取，关着的标过期 */
export function applyMemoryEvent(convId: string, count: number) {
  applyMemoryCount(convId, count);
  if (watching.has(convId)) void refresh(convId);
  else markStale(convId);
}

function markStale(convId: string) {
  const cur = memory.get().lists[convId];
  if (cur && !cur.stale) patchList(convId, { stale: true });
}

/** 全部清掉（测试用；开发模式整批换数据时列表也跟着换，走 resyncMemories） */
export function resetMemory() {
  gens.clear();
  fetching.clear();
  watching.clear();
  mergeGens.clear();
  asking.clear();
  memory.set({
    lists: {},
    busy: {},
    errors: {},
    merging: {},
    mine: {},
    addDrafts: {},
    editing: {},
    editDrafts: {},
  });
}

/**
 * 整个重新来过（开发模式的演示面板用：切换读取成败、模拟刷新页面）：列表都丢掉，开着的重新取（先显示加载中）；
 * page 为真时像刷新了页面：连「正在合并」「是我点的」也忘掉，要等列表取回来才知道
 */
export function reloadMemories(page = false) {
  const open = new Set(watching.keys());
  memory.set({ lists: {}, ...(page ? { merging: {}, mine: {} } : {}) });
  for (const convId of open) retryMemories(convId);
}

/**
 * 重新连上核心服务（收到 hello）、整批换了数据：开着的重新取，别的有列表的标过期；断开期间可能错过了 merge_end，
 * 记着在合并的会话不论开没开着都重新取一次，「正在合并」按列表里的改过来
 */
export function resyncMemories() {
  const s = memory.get();
  const ids = new Set([...Object.keys(s.lists), ...Object.keys(s.merging), ...Object.keys(s.mine)]);
  for (const convId of ids) {
    if (watching.has(convId) || s.merging[convId] || s.mine[convId]) void refresh(convId);
    else markStale(convId);
  }
}

/* ---------- 合并 ---------- */

function setMerging(convId: string, on: boolean) {
  if (!!memory.get().merging[convId] === on) return;
  memory.set((s) => ({
    merging: on ? { ...s.merging, [convId]: true } : without(s.merging, convId),
  }));
}

/**
 * 按取回来的列表定「正在合并」。列表说没在合并时，这个会话的「是我点的」一并清掉：那次合并已经做完了
 * （断线期间错过了 merge_end），留着的话以后别的标签页点的合并做完，本页会多出一条提示条
 */
function syncMerging(convId: string, on: boolean) {
  setMerging(convId, on);
  if (!on && memory.get().mine[convId]) memory.set((s) => ({ mine: without(s.mine, convId) }));
}

/**
 * SSE 的 merge_start：这个会话开始合并（立即合并的、定时的）。定时的合并不是本页点的，之前留下的「是我点的」不再作数；
 * 本页的请求还在路上时记下「开始了」（merge_end 比回应先到时靠它认出是这一次的）
 */
export function applyMergeStart(ev: MemoryMergeStartEvent) {
  const convId = ev.conversationId;
  mergeGens.set(convId, (mergeGens.get(convId) ?? 0) + 1);
  const ask = asking.get(convId);
  if (ask) {
    ask.started = true;
    delete ask.result;
  }
  memory.set((s) => ({
    merging: { ...s.merging, [convId]: true },
    ...(ev.by === 'schedule' && s.mine[convId] ? { mine: without(s.mine, convId) } : {}),
  }));
}

/** merge_end 事件里的结果（去掉会话和谁发起的） */
function resultOf(ev: MemoryMergeEndEvent): MemoryMergeResult {
  switch (ev.result) {
    case 'merged':
      return { result: 'merged', digest: ev.digest, updated: ev.updated, deleted: ev.deleted };
    case 'nothing':
      return { result: 'nothing', reason: ev.reason };
    case 'failed':
      return { result: 'failed', reason: ev.reason };
  }
}

/**
 * SSE 的 merge_end：这个会话的合并做完了，按钮恢复；本页点的那一次发 memory:merged（提示条在 widgets 里接）。
 * 列表靠合并另推的 memory 事件刷新
 */
export function applyMergeEnd(ev: MemoryMergeEndEvent) {
  const convId = ev.conversationId;
  const result = resultOf(ev);
  mergeGens.set(convId, (mergeGens.get(convId) ?? 0) + 1);
  const ask = asking.get(convId);
  // 本页的请求还在路上、它的开始已经到了：结果先记下，回应到了再说（mergeMemories）
  if (ask?.started) ask.result = result;
  const mine = !!memory.get().mine[convId];
  memory.set((s) => ({ merging: without(s.merging, convId), mine: without(s.mine, convId) }));
  if (mine) bus.emit('memory:merged', { convId, result });
}

/* ---------- 操作 ---------- */

/** 一个操作的结果：成功带接口的返回，没成功带面板的字 */
type OpResult<T> = { ok: true; value: T } | { ok: false; message: string };

/** 没成功的原因换成面板的字：有代号按代号；没有代号的 4xx（参数不对、请求体太大）写服务说的那一句；连不上、5xx 是「核心服务未响应」 */
export function failureText(op: MemoryOp, e: unknown, limits: MemoryLimits): string {
  if (!(e instanceof ApiError)) return failedText(op);
  if (e.extra?.code) return problemText(op, { error: e.message, ...e.extra }, limits);
  if (e.status >= 400 && e.status < 500) return e.message;
  return failedText(op);
}

/**
 * 一个操作：已经在做时什么都不做（undefined）；连不上核心服务时不发，按「没响应」报错（failedText）；做的时候这一项是 busy；
 * 没成功时原因按 record 记在 errors 里（要显示在行里、输入框下面的）
 */
async function run<T>(
  convId: string,
  op: MemoryOp,
  target: string | number,
  call: () => Promise<T>,
  record = true,
  limits: MemoryLimits = limitsOf(convId),
): Promise<OpResult<T> | undefined> {
  const key = opKey(convId, op, target);
  const s = memory.get();
  if (s.busy[key]) return undefined;
  // 连不上核心服务：不发，也不悄悄什么都不做（提示条里的「撤销」点下去没反应用户会以为撤销了），照没响应的写法报一句
  if (link.get().phase === 'down') {
    const message = failedText(op);
    if (record) memory.set((cur) => ({ errors: { ...cur.errors, [key]: message } }));
    return { ok: false, message };
  }
  memory.set((cur) => ({ busy: { ...cur.busy, [key]: true }, errors: without(cur.errors, key) }));
  try {
    const value = await call();
    memory.set((cur) => ({ busy: without(cur.busy, key) }));
    return { ok: true, value };
  } catch (e) {
    const message = failureText(op, e, limits);
    memory.set((cur) => ({
      busy: without(cur.busy, key),
      ...(record ? { errors: { ...cur.errors, [key]: message } } : {}),
    }));
    return { ok: false, message };
  }
}

/** 面板自己先查没过：不送，原因记在这一项上 */
function refuse(convId: string, op: MemoryOp, target: string, message: string): OpResult<never> {
  memory.set((cur) => ({ errors: { ...cur.errors, [opKey(convId, op, target)]: message } }));
  return { ok: false, message };
}

/** 本地操作落了地：列表照结果改，再让它悄悄和服务对一次（事件也会让它取，合并成一次） */
function landed(convId: string, change: (list: MemoryList) => Partial<MemoryList>) {
  bump(convId);
  const cur = memory.get().lists[convId];
  if (cur && cur.load === 'ready') patchList(convId, change(cur));
  void refresh(convId);
}

const byCreated = (a: Memory, b: Memory) => Date.parse(a.createdAt) - Date.parse(b.createdAt);
/** 放进去或替换同编号的那一条；放回来的几条按新增的时间排（同一时间的保持原来的先后） */
const upsertAll = (list: readonly Memory[], put: readonly Memory[]): Memory[] => {
  const refs = new Set(put.map((m) => m.ref));
  const kept = list.filter((m) => !refs.has(m.ref));
  const merged = [...kept, ...put];
  return merged.every((m, i) => i === 0 || byCreated(merged[i - 1]!, m) <= 0)
    ? merged
    : [...merged].sort(byCreated);
};

/** 把放回来、换回来的几条放进列表：往事（digest）放回往事的位置，别的照 upsertAll 并进普通记忆 */
function putInto(l: MemoryList, put: readonly Memory[]): Partial<MemoryList> {
  const back = put.find((m) => m.digest);
  const rest = put.filter((m) => !m.digest);
  return {
    ...(rest.length ? { memories: upsertAll(l.memories, rest) } : {}),
    ...(back ? { digest: back } : {}),
  };
}

/** 新增：自己先查（空的、太长），不过不送；成功后列表加上这一条、输入框的草稿清掉 */
export async function addMemory(
  convId: string,
  text: string,
): Promise<OpResult<Memory> | undefined> {
  const limits = limitsOf(convId);
  const bad = checkMemory(text, limits.maxChars);
  if (bad) return refuse(convId, 'add', '', checkText(bad, limits.maxChars));
  const res = await run(convId, 'add', '', () => boundApi().addMemory(convId, text));
  if (!res) return undefined;
  if (!res.ok) return res;
  const added = res.value.memory;
  landed(convId, (l) => ({ memories: upsertAll(l.memories, [added]) }));
  memory.set((s) => ({ addDrafts: without(s.addDrafts, convId) }));
  return { ok: true, value: added };
}

/**
 * 更新：内容没变（整理以后）等于放弃，不送；自己先查（往事的上限另算）；成功后这一条换成新的，修改和它的草稿去掉
 */
export async function updateMemory(
  convId: string,
  ref: string,
  text: string,
): Promise<OpResult<Memory | null> | undefined> {
  const list = memory.get().lists[convId];
  const current =
    list?.digest?.ref === ref ? list.digest : list?.memories.find((m) => m.ref === ref);
  if (!current) return undefined;
  if (sameContent(text, current)) {
    stopEdit(convId, ref, true);
    return { ok: true, value: null };
  }
  const limits = limitsOf(convId);
  const max = maxCharsOf(current, limits);
  const bad = checkMemory(text, max);
  if (bad) return refuse(convId, 'update', ref, checkText(bad, max));
  // 报错里的「超过 N 字」也按这一条的上限写
  const res = await run(
    convId,
    'update',
    ref,
    () => boundApi().updateMemory(convId, ref, text),
    true,
    { ...limits, maxChars: max },
  );
  if (!res) return undefined;
  if (!res.ok) return res;
  const updated = res.value.memory;
  landed(convId, (l) =>
    current.digest
      ? { digest: updated }
      : { memories: l.memories.map((m) => (m.ref === ref ? updated : m)) },
  );
  stopEdit(convId, ref, true);
  return { ok: true, value: updated };
}

/** 删除：成功后这一条（含往事）从列表里去掉，返回撤销的凭据（提示条的「撤销」用） */
export async function deleteMemory(
  convId: string,
  ref: string,
): Promise<OpResult<{ undo: string }> | undefined> {
  const res = await run(convId, 'delete', ref, () => boundApi().deleteMemory(convId, ref));
  if (!res) return undefined;
  if (!res.ok) return res;
  landed(convId, (l) =>
    l.digest?.ref === ref
      ? { digest: undefined }
      : { memories: l.memories.filter((m) => m.ref !== ref) },
  );
  stopEdit(convId, ref, true);
  return { ok: true, value: { undo: res.value.undo } };
}

/**
 * 清空（连往事一起）：成功后列表清空，返回删了几条普通记忆、往事有没有一起清、撤销的凭据（什么都没删时没有）
 */
export async function clearMemories(
  convId: string,
): Promise<OpResult<{ count: number; digest: boolean; undo?: string }> | undefined> {
  const res = await run(convId, 'clear', '', () => boundApi().clearMemories(convId), false);
  if (!res) return undefined;
  if (!res.ok) return res;
  landed(convId, () => ({ memories: [], digest: undefined }));
  memory.set((s) => ({
    editing: without(s.editing, convId),
    editDrafts: without(s.editDrafts, convId),
  }));
  const { deleted, undo } = res.value;
  return {
    ok: true,
    value: {
      count: deleted.filter((m) => !m.digest).length,
      digest: deleted.some((m) => m.digest),
      ...(undo ? { undo } : {}),
    },
  };
}

/** 撤销删除、清空：成功后放回来的几条并进列表（往事放回往事） */
export async function undoMemories(
  convId: string,
  undo: string,
): Promise<OpResult<Memory[]> | undefined> {
  const res = await run(convId, 'undo', undo, () => boundApi().undoMemories(convId, undo), false);
  if (!res) return undefined;
  if (!res.ok) return res;
  const put = res.value.memories;
  landed(convId, (l) => putInto(l, put));
  return { ok: true, value: put };
}

/** 恢复一条留底：成功后这一条留底消失，那条记忆放回（删除的）或换回更新前的内容（更新的）；往事的留底恢复的是往事 */
export async function restoreMemory(
  convId: string,
  backupId: number,
): Promise<OpResult<Memory> | undefined> {
  const res = await run(convId, 'restore', backupId, () =>
    boundApi().restoreMemory(convId, backupId),
  );
  if (!res) return undefined;
  if (!res.ok) return res;
  const back = res.value.memory;
  landed(convId, (l) => ({
    ...putInto(l, [back]),
    backups: l.backups.filter((b) => b.id !== backupId),
  }));
  return { ok: true, value: back };
}

/**
 * 立即合并：接口马上回「已开始」，这个会话记为在合并、记为是本页点的，结果由 merge_end 告知（applyMergeEnd）；
 * 请求在路上时（merge 这一项 busy）再点不重复发。这个会话已经在合并（定时的、别处点的）时接口回 409，同样记为在合并
 * （没收到 merge_start 也认），原因是「正在合并，请稍后」；连不上核心服务时不发、别的出错同别的操作（「核心服务未响应」）。
 * 回应比 merge_end 晚到（合并秒完，如没有够格的记忆）时，结果已经记在 asking 里，这里补发
 */
export async function mergeMemories(
  convId: string,
): Promise<OpResult<{ result: 'started' }> | undefined> {
  return run(
    convId,
    'merge',
    '',
    async () => {
      const ask: { started: boolean; result?: MemoryMergeResult } = { started: false };
      asking.set(convId, ask);
      try {
        const res = await boundApi().mergeMemories(convId);
        if (ask.result) bus.emit('memory:merged', { convId, result: ask.result });
        else {
          // 回应到之前就发出去的列表请求，取回来的「正在合并」是旧的：算一次合并的事件，让它不采用
          mergeGens.set(convId, (mergeGens.get(convId) ?? 0) + 1);
          memory.set((s) => ({
            merging: { ...s.merging, [convId]: true },
            mine: { ...s.mine, [convId]: true },
          }));
        }
        return res;
      } catch (e) {
        if (e instanceof ApiError && e.extra?.code === 'merging') setMerging(convId, true);
        throw e;
      } finally {
        asking.delete(convId);
      }
    },
    false,
  );
}

/* ---------- 草稿 ---------- */

export function setAddDraft(convId: string, text: string) {
  memory.set((s) => ({
    addDrafts: { ...s.addDrafts, [convId]: text },
    errors: without(s.errors, opKey(convId, 'add')),
  }));
}

/** 开始修改一条：同时只改一条，上一条的草稿留着；这一条以前留过草稿的接着用，没有就从现在的内容起 */
export function startEdit(convId: string, ref: string, content: string) {
  memory.set((s) => {
    const drafts = s.editDrafts[convId] ?? {};
    return {
      editing: { ...s.editing, [convId]: ref },
      editDrafts: {
        ...s.editDrafts,
        [convId]: ref in drafts ? drafts : { ...drafts, [ref]: content },
      },
      errors: without(s.errors, opKey(convId, 'update', ref)),
    };
  });
}

export function setEditDraft(convId: string, ref: string, text: string) {
  memory.set((s) => ({
    editDrafts: { ...s.editDrafts, [convId]: { ...(s.editDrafts[convId] ?? {}), [ref]: text } },
    errors: without(s.errors, opKey(convId, 'update', ref)),
  }));
}

/** 结束这一条的修改：discard 为真连草稿一起丢（放弃、保存成功），否则草稿留着 */
export function stopEdit(convId: string, ref: string, discard: boolean) {
  memory.set((s) => {
    const next: Partial<MemoryState> = {
      errors: without(s.errors, opKey(convId, 'update', ref)),
    };
    if (s.editing[convId] === ref) next.editing = without(s.editing, convId);
    if (discard && s.editDrafts[convId]?.[ref] !== undefined) {
      next.editDrafts = { ...s.editDrafts, [convId]: without(s.editDrafts[convId]!, ref) };
    }
    return next;
  });
}

/** 清掉某个操作的错误（离开「最近的改动」、重新点的时候） */
export function clearOpError(key: string) {
  if (memory.get().errors[key] !== undefined)
    memory.set((s) => ({ errors: without(s.errors, key) }));
}

/* 整批换了数据（开发模式切换数据档位）：开着的重新取，别的标过期 */
bus.on('data:reset', resyncMemories);
