import { createStore, useStore } from '@luoli/ui/store';
import type { LogLine, LogsResponse } from '../../server/types';
import { NO_FILTERS, queryOf } from './log-rules';
import type { LogEntry, LogFilters } from './log-rules';
import { boundApi } from './sync';

/* 日志页的数据：筛选、取到的各行、往上翻和取新的。筛选只留在页面里（切分组、关掉设置再开还在，刷新就没了）。
   换了条件就重新取（reload）：晚到的旧响应按 gen 丢掉；新的回来之前手上的行照旧显示，但不接着翻页、取新的。
   展开着哪些合并行也记在这里 */

interface LogsState {
  filters: LogFilters;
  /** 只看这次回复；null 是没开 */
  replyId: string | null;
  lines: LogLine[];
  before: number | null;
  end: number;
  first?: string;
  load: 'loading' | 'ready' | 'error';
  older: 'idle' | 'loading' | 'error';
  /** 手上的行是第几次取的：长列表换了它就回到最底下 */
  shown: number;
  expanded: ReadonlySet<number>;
}

const EMPTY = { lines: [] as LogLine[], before: null, end: 0 };

export const logs = createStore<LogsState>({
  filters: NO_FILTERS,
  replyId: null,
  ...EMPTY,
  load: 'loading',
  older: 'idle',
  shown: 0,
  expanded: new Set(),
});
export const useLogs = () => useStore(logs, (s) => s);

/** 进只看这次回复之前的筛选，去掉时恢复 */
let saved: LogFilters | null = null;
let gen = 0;
/** 手上的行是按什么条件取的 */
let shownQuery = '';
let polling = false;

const current = () => logs.get().shown === gen;
const queryNow = () => queryOf(logs.get().filters, logs.get().replyId);

/** 找过的范围里没有、但还有更早的：接着往前找，直到有行或到头 */
async function fetchSome(before: number | undefined, mine: number): Promise<LogsResponse | null> {
  const query = queryNow();
  let res = await boundApi().logs({ ...query, ...(before === undefined ? {} : { before }) });
  const { end, first } = res;
  while (mine === gen && !res.lines.length && res.before !== null) {
    res = await boundApi().logs({ ...query, before: res.before });
  }
  return mine === gen ? { ...res, end, ...(first === undefined ? {} : { first }) } : null;
}

export async function reloadLogs(): Promise<void> {
  const mine = ++gen;
  const key = JSON.stringify(queryNow());
  logs.set((s) => ({
    older: 'idle',
    load: s.lines.length ? s.load : 'loading',
    ...(key === shownQuery ? {} : { expanded: new Set<number>() }),
  }));
  try {
    const res = await fetchSome(undefined, mine);
    if (!res) return;
    shownQuery = key;
    logs.set({
      lines: res.lines,
      before: res.before,
      end: res.end,
      first: res.first,
      load: 'ready',
      shown: mine,
    });
  } catch {
    if (mine !== gen) return;
    // 条件没变（重新打开、重连）：手上的留着。换了条件：旧的行对不上新的条件，写读取失败
    if (key === shownQuery && logs.get().load === 'ready') logs.set({ shown: mine });
    else {
      shownQuery = '';
      logs.set({ ...EMPTY, load: 'error', shown: mine });
    }
  }
}

/** 往上翻取更早的。出错以后只有点「重试」（manual）才再取 */
export async function loadOlderLogs(manual = false): Promise<void> {
  const s = logs.get();
  if (!current() || s.load !== 'ready' || s.before === null || s.older === 'loading') return;
  if (s.older === 'error' && !manual) return;
  const mine = gen;
  logs.set({ older: 'loading' });
  try {
    const res = await fetchSome(s.before, mine);
    if (!res) return;
    logs.set((c) => ({ lines: [...res.lines, ...c.lines], before: res.before, older: 'idle' }));
  } catch {
    if (mine === gen) logs.set({ older: 'error' });
  }
}

/** 取新的。选了某一天时不取；没取成不说，下一次再取 */
export async function pollLogs(): Promise<void> {
  const s = logs.get();
  if (polling || !current() || s.load !== 'ready' || s.filters.date) return;
  const mine = gen;
  polling = true;
  try {
    const res = await boundApi().logs({ ...queryNow(), after: s.end });
    if (mine !== gen) return;
    if (res.reset) {
      shownQuery = '';
      logs.set(EMPTY);
      void reloadLogs();
    } else if (res.lines.length || res.end !== s.end) {
      logs.set((c) => ({
        lines: res.lines.length ? [...c.lines, ...res.lines] : c.lines,
        end: res.end,
        first: res.first,
      }));
    }
  } catch {
    /* 下一次再取 */
  } finally {
    polling = false;
  }
}

export function setLogFilters(patch: Partial<LogFilters>) {
  const cur = logs.get().filters;
  const filters = { ...cur, ...patch };
  if (JSON.stringify(filters) === JSON.stringify(cur)) return;
  logs.set({ filters });
  void reloadLogs();
}

/** 只看这次回复：别的筛选清掉。取数由日志页挂上时做，这里只在条件变了时重新取 */
export function showReplyLogs(replyId: string) {
  const s = logs.get();
  if (s.replyId === null) saved = s.filters;
  logs.set({ replyId, filters: NO_FILTERS });
  void reloadLogs();
}

export function clearReplyLogs() {
  if (logs.get().replyId === null) return;
  logs.set({ replyId: null, filters: saved ?? NO_FILTERS });
  saved = null;
  void reloadLogs();
}

/** 点合并的那一行：展开、收起里面的各条 */
export function toggleLogGroup(entries: readonly LogEntry[], open: boolean) {
  const next = new Set(logs.get().expanded);
  for (const e of entries) {
    if (open) next.delete(e.at);
    else next.add(e.at);
  }
  logs.set({ expanded: next });
}

/** 回到刚打开面板的样子（开发模式切换模拟数据、测试用） */
export function resetLogs() {
  gen++;
  saved = null;
  shownQuery = '';
  polling = false;
  logs.set({
    filters: NO_FILTERS,
    replyId: null,
    ...EMPTY,
    first: undefined,
    load: 'loading',
    older: 'idle',
    shown: 0,
    expanded: new Set(),
  });
}
