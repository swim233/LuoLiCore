import { createStore, useStore } from '@luoli/ui/store';
import type {
  GroupMemory,
  MemoriesResponse,
  Memory,
  MemoryBackup,
  MemoryMergeEndEvent,
  MemoryMergeResult,
  MemoryMergeStartEvent,
} from '../../server/types';
import { ApiError } from './api';
import { isDown } from './link';
import {
  DEFAULT_LIMITS,
  checkMemory,
  checkText,
  failedText,
  maxCharsOf,
  problemText,
  sameContent,
  untouched,
} from './memory-rules';
import type { EditDraft, MemoryLimits, MemoryOp } from './memory-rules';
import { bus } from './bus';
import { messageOf, without } from './store-util';
import { applyMemoryCount, boundApi } from './sync';
import { db } from './db';

/* 记忆的数据层（ADR-0019）：每个会话的记忆列表、最近的留底、三个上限，和面板上的操作与草稿。
   - 条数来自会话行（sync.ts 的 applyMemoryCount：SSE 的 memory 事件只改条数）；列表只在弹出框开着时取：
     打开时取一次（watchMemories），开着的时候这个会话来了 memory 事件就重新取，重连以后开着的重新取；关着时来的事件只标「过期」，下次打开重新取；
   - 往事（合并成的较早事件的概要，每个会话至多一条）单独放在列表的 digest 里，不混进 memories（条数、上限、新增都不含它）；
     修改、删除它和普通的一样，用它的编号，只是字数上限另算；清空连它一起清，撤销、恢复时放回它；
   - 操作（新增、更新、删除、清空、撤销、恢复）各调一个接口，等接口回来再改列表（不先改再回滚）；进行中的那一条有「处理中」的样子（busy），同一条不重复发；
   - 合并（手动的、每天定时的）：「正在合并」以核心服务说的为准，按会话记在 merging 里：列出记忆时带的、merge_start、merge_end；
     合并往事的接口马上回「已开始」，结果由 merge_end 告知，列表靠 memory 事件刷新、不自己再取。提示条只给本页点的那一次出：回了「已开始」的会话记在 mine 里
     （换会话、关全屏再回来结果到了照样出；刷新页面就没了，之前点的那次结束时不出），结果到了发 bus 的 memory:merged，提示条在 widgets 里接；
     出错时接口给的是代号加一句话，换成面板自己的字（memory-rules.ts 的 problemText）；
   - 草稿：新增框里打了一半的字、正在修改的那一条和它的草稿，按会话留在这个 store 里：弹出框关了再开还在，刷新就没了，不进浏览器的存储。
     修改的草稿连改起时的内容一起记：没改过字的切走时丢掉，列表里那一条变了跟着换成新的（settleDrafts）；改过字的留着，框下面提醒（memory-rules.ts 的 editorOf）；
   - 合并后的那份（ADR-0042）是几个会话共用的：列表、「正在合并」、「是我点的」存在同一个键（SHARED_KEY）下，换一个会话直接有，
     不重新读一遍才出来；忙、出错、草稿仍按会话。哪个会话用那一份记在 shared 里：会话行的 sharedMemory，以及列表接口回的 shared；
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
  /** 群聊记忆里和所有者有关的几条，只有合并后的那份会带；只能看 */
  groups: GroupMemory[];
  /** 关着时来了 memory 事件：下次打开不显示手上的旧内容，重新取 */
  stale: boolean;
}

interface MemoryState {
  /** 用合并后那份的会话 */
  shared: Record<string, true>;
  lists: Record<string, MemoryList>;
  /** 进行中的操作，键见 opKey */
  busy: Record<string, true>;
  /** 没成功的原因（面板的字），键见 opKey */
  errors: Record<string, string>;
  /** 正在合并的会话（核心服务说的，定时的合并也算） */
  merging: Record<string, true>;
  /** 本页点的合并往事，接口回了「已开始」、结果（merge_end）还没到的会话：结果到了给提示条 */
  mine: Record<string, true>;
  /** 新增框里的草稿，按会话 */
  addDrafts: Record<string, string>;
  /** 正在修改哪一条（编号，不带 #），按会话 */
  editing: Record<string, string>;
  /** 修改的草稿：会话 → 编号 → 草稿。点别的条的「修改」时这一条改过字的草稿留着 */
  editDrafts: Record<string, Record<string, EditDraft>>;
}

const initialMemory = (): MemoryState => ({
  shared: {},
  lists: {},
  busy: {},
  errors: {},
  merging: {},
  mine: {},
  addDrafts: {},
  editing: {},
  editDrafts: {},
});
export const memory = createStore<MemoryState>(initialMemory());
export function useMemory<R>(selector: (s: MemoryState) => R): R {
  return useStore(memory, selector);
}

/** 一个操作的键：会话、哪种操作、对象（编号、留底的 id；新增、清空没有对象） */
export const opKey = (convId: string, op: MemoryOp, target: string | number = ''): string =>
  `${convId}|${op}|${target}`;

/** 合并后的那份在 lists、merging、mine 里的键 */
export const SHARED_KEY = '*shared';
/** 这个会话的记忆列表、「正在合并」记在哪个键下 */
export const listKey = (s: Pick<MemoryState, 'shared'>, convId: string): string =>
  s.shared[convId] ? SHARED_KEY : convId;
const keyOf = (convId: string): string => listKey(memory.get(), convId);

const emptyList = (): MemoryList => ({
  load: 'loading',
  error: '',
  memories: [],
  digest: undefined,
  backups: [],
  limits: DEFAULT_LIMITS,
  groups: [],
  stale: false,
});

function patchList(key: string, patch: Partial<MemoryList>) {
  memory.set((s) => ({
    lists: { ...s.lists, [key]: { ...(s.lists[key] ?? emptyList()), ...patch } },
  }));
}

const limitsOf = (convId: string): MemoryLimits =>
  memory.get().lists[keyOf(convId)]?.limits ?? DEFAULT_LIMITS;

/* ---------- 读 ---------- */

/** 每一份里最近一次本地操作落地的序号：取列表期间有操作落地了，这一份取回来是旧的，丢掉再取一次 */
const gens = new Map<string, number>();
const bump = (key: string) => gens.set(key, (gens.get(key) ?? 0) + 1);
/** 正在取的（按键）；取的时候又来了要求就记下 again，这一次取完用最后要求的那个会话再取一次（合并） */
const fetching = new Map<string, { convId: string; again: boolean }>();
/** 弹出框开着的会话（数：窗口里和全屏里可能各开一个） */
const watching = new Map<string, number>();

/** 用这一份、又开着的一个会话；没有开着的时为 undefined */
const watcherOf = (key: string): string | undefined =>
  [...watching.keys()].find((id) => keyOf(id) === key);
/** 要取这一份时用哪个会话去取 */
const convFor = (key: string): string | undefined =>
  watcherOf(key) ?? (key === SHARED_KEY ? Object.keys(memory.get().shared)[0] : key);

/** 每一份里合并的事件（merge_start、merge_end）来过的次数：取列表期间来过，列表里的「正在合并」就是旧的，不采用 */
const mergeGens = new Map<string, number>();
const bumpMerge = (key: string) => mergeGens.set(key, (mergeGens.get(key) ?? 0) + 1);
/** 合并往事的请求在路上的：回应到之前就来了的 merge_start、merge_end 记在这里（见 mergeMemories） */
const asking = new Map<string, { started: boolean; result?: MemoryMergeResult }>();

/** 会话换了用哪一份：开着的换过去取；手上那一份是换之前存的，不拿来显示 */
function setShared(convId: string, on: boolean): boolean {
  if (!!memory.get().shared[convId] === on) return false;
  memory.set((s) => ({
    shared: on ? { ...s.shared, [convId]: true } : without(s.shared, convId),
  }));
  return true;
}

/** 按会话行的 sharedMemory 记 */
function syncShared(convId: string) {
  const row = db.conv(convId);
  if (!row || !setShared(convId, !!row.sharedMemory)) return;
  // 换回自己那一份时，手上存着的是合并之前的，丢掉
  if (!row.sharedMemory) memory.set((s) => ({ lists: without(s.lists, convId) }));
  if (!watching.has(convId)) return;
  const key = keyOf(convId);
  const cur = memory.get().lists[key];
  if (!cur || cur.stale) patchList(key, { load: 'loading', stale: false });
  void refresh(convId);
}

/** 这个会话手上的列表里这个编号的那一条（含往事） */
function findMemory(s: MemoryState, convId: string, ref: string): Memory | undefined {
  const list = s.lists[listKey(s, convId)];
  return list?.digest?.ref === ref ? list.digest : list?.memories.find((m) => m.ref === ref);
}

/**
 * 一份列表的内容变了以后整理用它的各会话的修改草稿：那一条不在了的去掉；没改过字的换成现在的内容（不然框里还是旧的，
 * 按回车或点「保存」会把旧内容发回去盖掉新的）；改过字的照旧
 */
function settleDrafts(s: MemoryState, key: string): MemoryState['editDrafts'] {
  return Object.fromEntries(
    Object.entries(s.editDrafts).map(([id, drafts]) => {
      if (listKey(s, id) !== key) return [id, drafts];
      const settled = Object.entries(drafts).flatMap(([ref, draft]) => {
        const content = findMemory(s, id, ref)?.content;
        if (content === undefined) return [];
        const follow = content !== draft.base && untouched(draft);
        return [[ref, follow ? { text: content, base: content } : draft] as const];
      });
      return [id, Object.fromEntries(settled)];
    }),
  );
}

/** 取回来的列表放进去；正在修改的那一条（含往事）已经不在了（洛璃删了、合并了）时，修改和它的草稿一起去掉 */
function applyList(convId: string, res: MemoriesResponse) {
  setShared(convId, !!res.shared);
  memory.set((s) => {
    const key = listKey(s, convId);
    const refs = new Set([...res.memories, ...(res.digest ? [res.digest] : [])].map((m) => m.ref));
    const next: Partial<MemoryState> = {
      lists: {
        ...s.lists,
        [key]: {
          load: 'ready',
          error: '',
          memories: res.memories,
          digest: res.digest,
          backups: res.backups,
          groups: res.groups ?? [],
          // 旧的核心服务没给的上限（往事的字数）按默认的算
          limits: {
            ...DEFAULT_LIMITS,
            ...res.limits,
            ...(res.shared ? { shared: true as const } : {}),
          },
          stale: false,
        },
      },
    };
    let editing = s.editing;
    for (const [id, ref] of Object.entries(s.editing)) {
      if (listKey(s, id) === key && !refs.has(ref)) editing = without(editing, id);
    }
    if (editing !== s.editing) next.editing = editing;
    next.editDrafts = settleDrafts({ ...s, ...next }, key);
    return next;
  });
}

async function refresh(convId: string): Promise<void> {
  const key = keyOf(convId);
  const running = fetching.get(key);
  if (running) {
    running.convId = convId;
    running.again = true;
    return;
  }
  const job = { convId, again: false };
  fetching.set(key, job);
  try {
    do {
      job.again = false;
      const id = job.convId;
      const gen = gens.get(key) ?? 0;
      const mergeGen = mergeGens.get(key) ?? 0;
      try {
        const res = await boundApi().memories(id);
        if ((gens.get(key) ?? 0) !== gen) {
          // 这个会话已经换了用哪一份的：它另有一次在取，这里不用再取
          job.again = keyOf(job.convId) === key;
          continue;
        }
        applyList(id, res);
        // 取的期间来过合并的事件（含本页的「已开始」回应）时，那些比这份列表新，「正在合并」以它们为准
        if ((mergeGens.get(key) ?? 0) === mergeGen) syncMerging(keyOf(id), !!res.merging);
      } catch (e) {
        // 已经取到过的，再取失败就照旧（连接状态由 link 管）；还没有的写读取失败，能重试
        const cur = memory.get().lists[keyOf(id)];
        if (!cur || cur.load !== 'ready') {
          patchList(keyOf(id), { load: 'error', error: messageOf(e) });
        }
      }
    } while (job.again);
  } finally {
    fetching.delete(key);
  }
}

/**
 * 弹出框打开时调：取一次，返回取消的函数（关掉时调）。手上有旧列表并且没过期的先显示着，悄悄更新；
 * 过期的（关着时来过 memory 事件）、还没有的显示「加载中」
 */
export function watchMemories(convId: string): () => void {
  syncShared(convId);
  watching.set(convId, (watching.get(convId) ?? 0) + 1);
  const key = keyOf(convId);
  const cur = memory.get().lists[key];
  if (!cur || cur.stale || cur.load === 'error') patchList(key, { load: 'loading', error: '' });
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
  patchList(keyOf(convId), { load: 'loading', error: '' });
  void refresh(convId);
}

/**
 * SSE 的 memory 事件：条数照事件改；开着的会话重新取，关着的标过期。
 * shared 时变的是合并后的那份，只推这一个：用它的每个会话都算
 */
export function applyMemoryEvent(convId: string, count: number, shared?: boolean) {
  const key = shared ? SHARED_KEY : keyOf(convId);
  if (shared) {
    for (const c of db.conversations) if (c.sharedMemory) applyMemoryCount(c.id, count);
  }
  applyMemoryCount(convId, count);
  const watcher = watcherOf(key);
  if (watcher !== undefined) void refresh(watcher);
  else markStale(key);
  // 合并后的那份后面附着群里的几条，它们变了没有另外的事件
  if (!shared && db.conv(convId)?.kind === 'group') groupMemoriesChanged();
}

/**
 * 合并后那份里「来自群聊」的几条可能变了（群里的记忆改了、群改了名、「允许的群」或所有者改了）：
 * 有人开着就重新取，没有开着只标过期
 */
export function groupMemoriesChanged() {
  // 关掉以后还在路上的那一次，取回来的可能是旧的：让它再取一遍
  const convId = watcherOf(SHARED_KEY) ?? fetching.get(SHARED_KEY)?.convId;
  if (convId !== undefined) void refresh(convId);
  else markStale(SHARED_KEY);
}

function markStale(key: string) {
  const cur = memory.get().lists[key];
  if (cur && !cur.stale) patchList(key, { stale: true });
}

/** 全部清掉（测试用；开发模式整批换数据时列表也跟着换，走 resyncMemories） */
export function resetMemory() {
  gens.clear();
  fetching.clear();
  watching.clear();
  mergeGens.clear();
  asking.clear();
  memory.set(initialMemory());
}

/**
 * 重新连上核心服务（收到 hello）、整批换了数据：开着的重新取，别的有列表的标过期；断开期间可能错过了 merge_end，
 * 记着在合并的不论开没开着都重新取一次，「正在合并」按列表里的改过来
 */
export function resyncMemories() {
  for (const c of db.conversations) syncShared(c.id);
  const s = memory.get();
  const keys = new Set([
    ...Object.keys(s.lists),
    ...Object.keys(s.merging),
    ...Object.keys(s.mine),
  ]);
  for (const key of keys) {
    const convId = convFor(key);
    if (convId !== undefined && (watcherOf(key) !== undefined || s.merging[key] || s.mine[key])) {
      void refresh(convId);
    } else markStale(key);
  }
}

/** 哪些会话用合并后的那份变了（合并、撤销、所有者换了人）：内容整批换了，手上的都不算数 */
export function memorySharingChanged() {
  for (const key of new Set([...Object.keys(memory.get().lists), ...fetching.keys()])) bump(key);
  resyncMemories();
}

/* ---------- 合并 ---------- */

function setMerging(key: string, on: boolean) {
  if (!!memory.get().merging[key] === on) return;
  memory.set((s) => ({
    merging: on ? { ...s.merging, [key]: true } : without(s.merging, key),
  }));
}

/**
 * 按取回来的列表定「正在合并」。列表说没在合并时，这个会话的「是我点的」一并清掉：那次合并已经做完了
 * （断线期间错过了 merge_end），留着的话以后别的标签页点的合并做完，本页会多出一条提示条
 */
function syncMerging(key: string, on: boolean) {
  setMerging(key, on);
  if (!on && memory.get().mine[key]) memory.set((s) => ({ mine: without(s.mine, key) }));
}

/**
 * SSE 的 merge_start：这个会话开始合并（手动的、定时的）。定时的合并不是本页点的，之前留下的「是我点的」不再作数；
 * 本页的请求还在路上时记下「开始了」（merge_end 比回应先到时靠它认出是这一次的）
 */
export function applyMergeStart(ev: MemoryMergeStartEvent) {
  const key = ev.shared ? SHARED_KEY : ev.conversationId;
  bumpMerge(key);
  const ask = asking.get(key);
  if (ask) {
    ask.started = true;
    delete ask.result;
  }
  memory.set((s) => ({
    merging: { ...s.merging, [key]: true },
    ...(ev.by === 'schedule' && s.mine[key] ? { mine: without(s.mine, key) } : {}),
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
  const key = ev.shared ? SHARED_KEY : convId;
  const result = resultOf(ev);
  bumpMerge(key);
  const ask = asking.get(key);
  // 本页的请求还在路上、它的开始已经到了：结果先记下，回应到了再说（mergeMemories）
  if (ask?.started) ask.result = result;
  const mine = !!memory.get().mine[key];
  memory.set((s) => ({ merging: without(s.merging, key), mine: without(s.mine, key) }));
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
  if (isDown()) {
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
  const key = keyOf(convId);
  bump(key);
  const cur = memory.get().lists[key];
  if (cur && cur.load === 'ready') {
    patchList(key, change(cur));
    memory.set((s) => ({ editDrafts: settleDrafts(s, key) }));
  }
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
  const current = findMemory(memory.get(), convId, ref);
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
 * 合并往事：接口马上回「已开始」，这个会话记为在合并、记为是本页点的，结果由 merge_end 告知（applyMergeEnd）；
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
      const key = keyOf(convId);
      const ask: { started: boolean; result?: MemoryMergeResult } = { started: false };
      asking.set(key, ask);
      try {
        const res = await boundApi().mergeMemories(convId);
        if (ask.result) bus.emit('memory:merged', { convId, result: ask.result });
        else {
          // 回应到之前就发出去的列表请求，取回来的「正在合并」是旧的：算一次合并的事件，让它不采用
          bumpMerge(key);
          memory.set((s) => ({
            merging: { ...s.merging, [key]: true },
            mine: { ...s.mine, [key]: true },
          }));
        }
        return res;
      } catch (e) {
        if (e instanceof ApiError && e.extra?.code === 'merging') setMerging(key, true);
        throw e;
      } finally {
        asking.delete(key);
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

/**
 * 开始修改一条：同时只改一条，别的条改过字的草稿留着、没改过的丢掉；这一条有留着的草稿接着用，没有就从现在的内容起
 */
export function startEdit(convId: string, ref: string, content: string) {
  memory.set((s) => {
    const kept = Object.entries(s.editDrafts[convId] ?? {}).filter(([, d]) => !untouched(d));
    return {
      editing: { ...s.editing, [convId]: ref },
      editDrafts: {
        ...s.editDrafts,
        [convId]: { [ref]: { text: content, base: content }, ...Object.fromEntries(kept) },
      },
      errors: without(s.errors, opKey(convId, 'update', ref)),
    };
  });
}

export function setEditDraft(convId: string, ref: string, text: string) {
  memory.set((s) => {
    const drafts = s.editDrafts[convId] ?? {};
    const base = drafts[ref]?.base ?? findMemory(s, convId, ref)?.content ?? '';
    return {
      editDrafts: { ...s.editDrafts, [convId]: { ...drafts, [ref]: { text, base } } },
      errors: without(s.errors, opKey(convId, 'update', ref)),
    };
  });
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

/* 会话行变了：用哪一份跟着记 */
bus.on('memory:update', ({ convId }) => syncShared(convId));
bus.on('conv:add', ({ conv }) => syncShared(conv.id));
bus.on('conv:update', ({ id }) => syncShared(id));
bus.on('conv:rename', ({ id }) => {
  if (db.conv(id)?.kind === 'group') groupMemoriesChanged();
});

/* 整批换了数据（开发模式切换数据档位）：开着的重新取，别的标过期 */
bus.on('data:reset', resyncMemories);
