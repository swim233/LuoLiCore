import { SOFT } from '@luoli/ui/easing';
import { useEffect } from 'react';
import { createStore, useStore } from '@luoli/ui/store';
import { toast } from '@luoli/ui/overlay';
import type { WorkerDetail, WorkerRow } from '../../server/types';
import { ApiError } from './api';
import { messageOf, without } from './store-util';
import { boundApi } from './sync';

/* 她派出的 worker：每个的最新一行、取过的详情、详情窗开着哪个，和中止。
   - 行以核心服务推来的为准（SSE 的 worker 事件整行替换，连上时的 hello.workers）。历史消息里带的那一行只是打底，两份对不上时
     看哪份走得远（newerOf），旧的历史后到不会盖掉新的。
   - 断线期间结束的不在 hello.workers 里：取一次详情补上最后的样子，取不到就去掉（confirmWorker）。
   - 不再执行的那一刻起，「此刻」还留它一会儿（leaving）：先写出最后的状态，再收走；同一个状态推两次只走一次。 */

/** 收走之前：hold 写着最后的状态，gone 正在收起 */
type Leaving = 'hold' | 'gone';
type Flags = Record<string, true>;
const empty = () => ({
  rows: {} as Record<string, WorkerRow>,
  leaving: {} as Record<string, Leaving>,
  /** 中止发出去了、还没回来的 */
  stopping: {} as Flags,
  /** 点中止时已经结束了的 */
  missed: {} as Flags,
  /** 核心服务说没有这个编号的（清理掉了） */
  cleared: {} as Flags,
  /** 该补上最后的样子、没取到的：历史里写着还在执行也不信 */
  unknown: {} as Flags,
  details: {} as Record<string, WorkerDetail>,
  /** 详情没取到的原因（手上有上一份时照旧显示上一份） */
  errors: {} as Record<string, string>,
  /** 详情窗看的是哪个；关着时留着编号（收起的过渡还要画内容） */
  detail: { ref: null as string | null, open: false },
});
export const workers = createStore(empty());

export const useWorkers = <R>(sel: (s: ReturnType<typeof empty>) => R) => useStore(workers, sel);

export const isActive = (r: Pick<WorkerRow, 'status'>) =>
  r.status === 'running' || r.status === 'background';

/* 走到哪了：执行中 < 后台执行中 < 结束了；同一档看步数。一个 worker 只会往后走 */
const rank = (r: WorkerRow) => (r.status === 'running' ? 0 : r.status === 'background' ? 1 : 2);
const isNewer = (a: WorkerRow, b: WorkerRow) =>
  rank(a) > rank(b) || (rank(a) === rank(b) && (a.step ?? 0) > (b.step ?? 0));

/** 推来的行和历史里带的行，取走得远的那一份；一样远时取推来的。
    标题、摘要是后来补上的（断线时错过了推送，手上那一行没有、重新取的历史里有）：取的那一份缺时用另一份的 */
export function newerOf(live: WorkerRow | undefined, base: WorkerRow | undefined) {
  if (!live || !base) return live ?? base;
  const [row, other] = isNewer(base, live) ? [base, live] : [live, base];
  const title = row.title ?? other.title;
  const summary = row.summary ?? other.summary;
  return title === row.title && summary === row.summary ? row : { ...row, title, summary };
}

type Keyed =
  'rows' | 'leaving' | 'stopping' | 'missed' | 'cleared' | 'unknown' | 'details' | 'errors';
function put<K extends Keyed>(key: K, ref: string, value: ReturnType<typeof empty>[K][string]) {
  workers.set({ [key]: { ...workers.get()[key], [ref]: value } });
}
function drop(key: Keyed, ref: string) {
  if (ref in workers.get()[key]) workers.set({ [key]: without(workers.get()[key], ref) });
}

const HOLD_MS = 1600;
/* 收走的动画走完再拿掉：比 styles/now-worker.css 用的那条弹簧多一两帧 */
const GONE_MS = SOFT.ms + 30;
/** 「此 worker 已结束」写多久 */
const MISSED_MS = 4000;

export function putWorker(row: WorkerRow) {
  const prev = workers.get().rows[row.ref];
  // 结束了的不会再回到执行中
  if (prev && !isActive(prev) && isActive(row)) return;
  drop('unknown', row.ref);
  drop('cleared', row.ref);
  put('rows', row.ref, row);
  if (prev && isActive(prev) && !isActive(row)) {
    put('leaving', row.ref, 'hold');
    setTimeout(() => {
      if (workers.get().leaving[row.ref] !== 'hold') return;
      put('leaving', row.ref, 'gone');
      setTimeout(() => drop('leaving', row.ref), GONE_MS);
    }, HOLD_MS);
  }
}

function forget(ref: string, why: 'cleared' | 'unknown') {
  put(why, ref, true);
  drop('rows', ref);
  drop('leaving', ref);
  if (why === 'cleared') drop('details', ref);
}

const isMissing = (e: unknown) => e instanceof ApiError && e.status === 404;

function rowOf(d: WorkerDetail): WorkerRow {
  const { instructions, conclusion, error, steps, files, ...row } = d;
  void [instructions, conclusion, error, steps, files];
  return row;
}

const confirming = new Set<string>();
/** 手上说它还在执行、但核心服务没有把它列进正在做的：取一次详情定下最后的样子 */
export async function confirmWorker(ref: string) {
  if (confirming.has(ref)) return;
  confirming.add(ref);
  const before = workers.get().rows[ref];
  try {
    const d = await boundApi().worker(ref);
    put('details', ref, d);
    // 取的时候又推来了新的：以推来的为准
    if (workers.get().rows[ref] === before) putWorker(rowOf(d));
  } catch (e) {
    if (workers.get().rows[ref] === before) forget(ref, isMissing(e) ? 'cleared' : 'unknown');
  } finally {
    confirming.delete(ref);
  }
}

/** 连上核心服务时：running 是正在做的全部 */
export function applyWorkers(running: WorkerRow[]) {
  workers.set({ unknown: {} });
  for (const row of running) putWorker(row);
  const listed = new Set(running.map((r) => r.ref));
  for (const r of Object.values(workers.get().rows))
    if (isActive(r) && !listed.has(r.ref)) void confirmWorker(r.ref);
  /* 上一次没取到、或还在取的详情（详情窗开着的、时间线里展开的）：连上了再取。清理掉了的不取 */
  const { errors, cleared } = workers.get();
  for (const ref of new Set([...Object.keys(errors), ...flights.keys()]))
    if (!cleared[ref]) void fetchDetail(ref);
}

/* 详情：同一个 worker 同时只取一次；上一次还没回来时又要取，回来以后再取一次 */
const flights = new Map<string, { again: boolean }>();
export async function fetchDetail(ref: string) {
  const running = flights.get(ref);
  if (running) {
    running.again = true;
    return;
  }
  const flight = { again: false };
  flights.set(ref, flight);
  try {
    do {
      flight.again = false;
      try {
        const d = await boundApi().worker(ref);
        put('details', ref, d);
        drop('errors', ref);
        const row = workers.get().rows[ref];
        if (row && isNewer(rowOf(d), row)) putWorker(rowOf(d));
      } catch (e) {
        if (isMissing(e)) forget(ref, 'cleared');
        else put('errors', ref, messageOf(e));
      }
    } while (flight.again && !workers.get().cleared[ref]);
  } finally {
    flights.delete(ref);
  }
}

/** 开着详情时取它，这个 worker 的行一变就重新取（取到之前留着上一份）。detail 为 null 是清理掉了 */
export function useWorkerDetail(ref: string | null, want: boolean) {
  const row = useWorkers((s) => (ref ? s.rows[ref] : undefined));
  useEffect(() => {
    if (ref && want && !workers.get().cleared[ref]) void fetchDetail(ref);
  }, [ref, want, row]);
  const detail = useWorkers((s) => (ref ? (s.cleared[ref] ? null : s.details[ref]) : undefined));
  const error = useWorkers((s) => (ref ? s.errors[ref] : undefined));
  return { detail, error };
}

export async function stopWorker(ref: string) {
  if (workers.get().stopping[ref]) return;
  put('stopping', ref, true);
  try {
    putWorker(await boundApi().stopWorker(ref));
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      put('missed', ref, true);
      setTimeout(() => drop('missed', ref), MISSED_MS);
      void confirmWorker(ref);
    } else if (isMissing(e)) forget(ref, 'cleared');
    else toast(`中止失败：${messageOf(e)}`, { tone: 'danger' });
  } finally {
    drop('stopping', ref);
  }
}

export const openWorker = (ref: string) => workers.set({ detail: { ref, open: true } });
export const closeWorker = () => workers.set({ detail: { ...workers.get().detail, open: false } });
