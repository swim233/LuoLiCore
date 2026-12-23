import { formatRef, type EventInput, type Logger, type Task } from '../../core/index.js';
import {
  sourceIdentity,
  type FeedsDb,
  type FeedSource,
  type MatchState,
  type Watcher,
} from '../feeds-db.js';
import { stringifyJson, type JsonObject } from '../services/json.js';
import type { ServiceLayer } from '../services/layer.js';
import type { Clock, DueTask } from '../tasks/service.js';
import { isMatchSource, sourceSpec, triggerOf, type MonitorDescription } from './describe.js';
import { dataOf } from './feed.js';
import { monitorEventText, monitorFailedText } from './format.js';
import type { MonitorItem } from './items.js';
import { advanceMatch, initialMatch } from './match.js';
import { failureReportHours } from './rules.js';
import { fetchItems, type FetchResult } from './trial.js';
import { matches } from './where.js';

// 监听的引擎（ADR-0014）：照每个监听任务的描述定时去查，这一段不请求模型。
// - 来源：服务、接口、参数、条目在哪、认新旧都相同的一处（feeds.db 的 sources），只查一次，按盯着它的
//   任务里最短的间隔；没有任务盯着时不查。服务没在运行时不查，也不补；重启后到了时间的尽快查一次。
// - 查一次：经服务层调接口 → 取条目 → 没见过的编号存进动态 → 对每个盯着它的任务，取游标之后的新条目，
//   按 where 过滤，有符合的就到点一次 → 推进游标（不符合的也算看过）。
// - 到点：先问会话所在平台的前端还收不收，不收的取消任务；收的写一条 monitor 事件，记上次到点、到点次数，
//   reply、decide 的交给前端当作一次触发（同一个会话的几个合在一次；decide 的带上标志，由前端和会话管理
//   决定这一轮是不是「自行决定」的回复），record 的只写事件。
// - 条件成立（trigger 为 match，ADR-0015）：来源的「认新旧」是空的，不存动态。每次查通，每个盯着它的任务
//   照自己的 where 算成立没有，照 match.ts 的规矩走状态（存在「谁在盯」那一行上），由不成立变为成立、
//   待命着的到点一次；查不到时状态不动。先写事件、再存状态；状态写不进去时这次运行里以内存里的为准。
// - 查不到：记下原因，拉长间隔再试；连续满 6 小时在会话里说一次（monitor-failed，触发回复）。6 小时只算
//   一直在查的时候：比排好的时间晚了超过 lateMs 才开始的检查（中间服务停过、电脑睡过）又失败时，这一轮
//   从这一次重新算（说过没有不变）。
// - 动态和任务不在一个库里：先写事件，再推进游标（不会丢，最多重一次）。重启时照游标补。游标写不进去时
//   这次运行里以内存里记着的为准，不再为同一批条目写事件。
// - 引擎自己出错（feeds.db 读写不了、改任务出错……）只记日志（monitor.check_failed），不让进程退出；
//   这一次按查不到（internal）处理、照常拉长间隔，连这个也记不了时在内存里拦着，不马上再查。
// - 截止日期（ADR-0015）：现在晚于任务的 until 就结束（已完成），不写事件、不触发、不问前端，不再盯它。
//   定时器把每个任务的截止时刻也算进去（过了截止马上醒，平时最多等 waitMs），醒来先结束过了截止的，
//   再看哪些来源该查；启动时在对账之前结束。过了截止的任务（结束还没做、或没写进去）一律不算在盯：
//   不为它查、不为它到点，过了截止才回来的检查结果也不为它到点；没写进去的隔 waitMs 再试着结束
// - 会话的平台要晚一点才能叫到她的（host.waiting，Telegram 还没连上）：照常查，查到的先留着，不写事件、不问前端。
//   新条目不推进游标；条件成立的状态照「事件没写进去」存（留着待命），另在内存里留着最近一次查到的；连续失败的记着还没
//   说。能叫到了由 resume 一起说：条件变回不成立的、恢复了的不说。截止前查到、还没说的，说完再结束。留着的只在内存里：
//   重启以后照停机的规矩走
// 请求在外面发，处理结果、建、改、取消、结束、对账都排进任务服务的那一串（host.run），不互相踩

/** 连续查不到这么久，在会话里说一次 */
const failureReportMs = failureReportHours * 3_600_000;
/** 查不到时最长隔多久再试；认证、额度的问题直接等这么久 */
const longestRetryMs = 3_600_000;
/** 引擎自己出错、连失败都记不下时，这个来源最少隔多久再查 */
const shortestHoldMs = 60_000;
/** 引擎自己出错时记的那一次失败 */
const internalFailure = { ok: false, kind: 'internal', text: '监听引擎发生错误' } as const;

/** 引擎要任务服务做的几件事；除了 run，都只在那一串里调用 */
export type EngineHost = {
  /** 排进任务服务的那一串 */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** 写一条事件，返回序号；失败时只记日志，返回 false */
  writeEvent(task: Task, input: EventInput): Promise<{ seq: number | undefined } | false>;
  /** 会话的平台会有到点的入口、还没登记：查到的先留着，登记以后调 resume */
  waiting(conversationId: string): Promise<boolean>;
  /** 会话所在平台的前端还收不收这个会话的到点 */
  accepts(conversationId: string): Promise<boolean>;
  /** 交给会话所在平台的前端当作一次触发；seqs 是写进去的各条事件的序号，照先后 */
  deliver(
    conversationId: string,
    tasks: DueTask[],
    seqs: ReadonlyArray<number | undefined>,
  ): Promise<void>;
  /** 会话不收了：取消这个任务（会调回 unwatch） */
  cancel(task: Task): Promise<void>;
  /** 改任务（记上次到点、到点次数），返回改过的 */
  update(task: Task, changes: { lastDueAt: string; dueCount: number }): Promise<Task>;
  /** 过了截止日期：任务改成已完成、记下结束的时间，返回改过的（引擎自己不再盯它） */
  finish(task: Task): Promise<Task>;
};

/** 一个监听任务的检查状态（给 list_tasks、面板） */
export type MonitorStatus = {
  lastCheckedAt?: string;
  lastSuccessAt?: string;
  /** 正在查不到时有：从什么时候起、最近一次的原因 */
  failing?: { since: string; reason: string };
  /** 最近一次查通时 items 的路径在返回数据中不存在（或为 null），按 0 条处理 */
  itemsMissing?: true;
  /** 条件成立的任务的状态（ADR-0015）；新条目的任务、还没定下来时没有 */
  match?: MatchState;
};

/** 任务里的描述（建、改时检查过；核心只当它是数据） */
export function monitorOf(task: Task): MonitorDescription | undefined {
  return task.schedule.kind === 'monitor'
    ? (task.schedule.monitor as unknown as MonitorDescription)
    : undefined;
}

/** 监听任务的截止时刻（ISO，截止那天本地的 23:59:59.999）；没有截止日期、不是监听任务时没有 */
export function monitorUntil(task: Task): string | undefined {
  return task.schedule.kind === 'monitor' ? task.schedule.until : undefined;
}

/** 过了截止日期：现在晚于截止的时刻 */
function expired(task: Task, now: number): boolean {
  const until = monitorUntil(task);
  return until !== undefined && now > Date.parse(until);
}

/** 一个任务，连同它盯着哪个来源、看到了哪里 */
type Watching = { watcher: Watcher; task: Task };

/** 条件成立的来源查通一次取到的条目，和是不是单个对象 */
type MatchResult = { items: MonitorItem[]; single: boolean };

/**
 * 一次检查的结果：取到的条目（和 items 的路径是不是不存在、是不是单个对象），或者失败的类别、状态码、说明
 */
type CheckOutcome =
  | { ok: true; items: MonitorItem[]; itemsMissing: boolean; single: boolean }
  | { ok: false; kind: string; status?: number; text: string };

export function createMonitorEngine({
  feeds,
  layer,
  host,
  logger,
  clock,
  waitMs,
  lateMs,
  notify = () => {},
  dispatching = () => false,
}: {
  feeds: FeedsDb;
  layer: Pick<ServiceLayer, 'services' | 'call'>;
  host: EngineHost;
  logger: Logger;
  clock: Clock;
  /** 定时器一次最多等多久，到时重新看一眼 */
  waitMs: number;
  /** 检查比排好的时间晚了超过这么久才开始，说明中间服务停过或电脑睡过（同任务的「超时」） */
  lateMs: number;
  /** 一个监听任务的检查状态变了（面板要知道） */
  notify?: (task: Task) => void;
  /** 此刻她能不能分派 worker（事件里叫她怎么看当前的数据，见 monitorEventText） */
  dispatching?: () => boolean;
}) {
  /** 进行中的监听任务（对账时从任务表读一遍，之后由建、改、取消保持） */
  const known = new Map<number, Task>();
  /** 正在查的来源 */
  const inFlight = new Set<number>();
  /** 正在查的那几次（测试、退出时等它们做完） */
  const checks = new Set<Promise<void>>();
  /** 引擎自己出错、连失败都记不下的来源：最早什么时候能再查（毫秒） */
  const held = new Map<number, number>();
  /**
   * 每个任务的事件写到了哪一条动态（这次运行里）：游标写不进 feeds.db 时以它为准，同一批条目不再写一遍
   * 事件。重启以后没了，照游标补（最多重一次）
   */
  const written = new Map<number, number>();
  /**
   * 条件成立的任务的状态（这次运行里算出来的）：写不进 feeds.db 时以它为准，同一轮不再写一遍事件。
   * 重启以后没了，照 feeds.db 里的接着走（最多重一次）
   */
  const states = new Map<number, MatchState>();
  // 留着没说的（见文件开头），都是任务的 id：查到过新条目的；条件成立着的，连同最近一次查到的；连续失败的
  const waitingNew = new Set<number>();
  const waitingMatch = new Map<number, MatchResult>();
  const waitingFailure = new Set<number>();
  const controller = new AbortController();
  let timer: unknown;
  let started = false;
  let stopped = false;

  /**
   * 还在盯的任务：进行中，没过截止日期（过了的照理已经结束；结束没写进去时也不再为它查、为它到点）
   */
  function live(taskId: number): Task | undefined {
    const task = known.get(taskId);
    return task && !expired(task, clock.now().getTime()) ? task : undefined;
  }

  /** 盯着这个来源的进行中的任务，连同它们的游标 */
  function watchersOf(sourceId: number): Watching[] {
    return feeds.watchers().flatMap((watcher) => {
      const task = live(watcher.taskId);
      return watcher.sourceId === sourceId && task ? [{ watcher, task }] : [];
    });
  }

  /** 有任务盯着的来源 */
  function watchedSources(): number[] {
    return [
      ...new Set(
        feeds
          .watchers()
          .filter(({ taskId }) => live(taskId))
          .map(({ sourceId }) => sourceId),
      ),
    ];
  }

  /**
   * 结束过了截止日期的任务（在那一串里）：改成已完成，不再盯它（来源没有别的任务盯着时不再查），记一行
   * monitor.expired。不写事件、不触发、不问前端。改任务出错只记日志，返回 false（下一次醒来再试）
   */
  async function expire(task: Task): Promise<boolean> {
    try {
      await host.finish(task);
    } catch (error) {
      logger.error(
        { taskId: task.id, conversationId: task.conversationId, error: describeError(error) },
        'monitor.expire_failed',
      );
      return false;
    }
    logger.info({ taskId: task.id, conversationId: task.conversationId }, 'monitor.expired');
    release(task.id);
    return true;
  }

  /** 结束全部过了截止日期的任务（在那一串里）；有留着没说的先不结束 */
  async function expireDue(): Promise<void> {
    const now = clock.now().getTime();
    for (const task of [...known.values()]) {
      if (expired(task, now) && !hasWaiting(task)) await expire(task);
    }
  }

  /** 有查到了、留着没说的。读不了 feeds.db 时当作有，下一次醒来再看 */
  function hasWaiting(task: Task): boolean {
    if (waitingMatch.has(task.id)) return true;
    if (!waitingNew.has(task.id)) return false;
    try {
      return watching([task.id]).some((entry) => newItems(entry, new Map()).items.length > 0);
    } catch (error) {
      failed(undefined, 'expire', error);
      return true;
    }
  }

  /** 这几个任务（过了截止、还没结束的也在内），连同各自盯着的来源 */
  function watching(taskIds: Iterable<number>): Watching[] {
    return [...taskIds].flatMap((taskId) => {
      const task = known.get(taskId);
      const watcher = feeds.watcher(taskId);
      return task && watcher ? [{ watcher, task }] : [];
    });
  }

  /** 不再盯这个任务：没有任务盯着的来源不再查。出错只记日志 */
  function release(taskId: number): void {
    known.delete(taskId);
    written.delete(taskId);
    states.delete(taskId);
    waitingNew.delete(taskId);
    waitingMatch.delete(taskId);
    waitingFailure.delete(taskId);
    try {
      const watcher = feeds.watcher(taskId);
      if (!watcher) return;
      feeds.unwatch(taskId);
      reschedule(watcher.sourceId, clock.now().getTime());
    } catch (error) {
      failed(undefined, 'unwatch', error);
    }
  }

  /** 下一次隔多久：平时是间隔；查不到时拉长，认证、额度的问题直接等最长的 */
  function delayOf(source: FeedSource, intervalMs: number): number {
    const failure = source.failure;
    if (!failure) return intervalMs;
    const status = failure.status;
    if (
      failure.kind === 'quota' ||
      failure.kind === 'unavailable' ||
      status === 401 ||
      status === 403 ||
      status === 429
    ) {
      return Math.max(intervalMs, longestRetryMs);
    }
    return Math.max(intervalMs, Math.min(longestRetryMs, intervalMs * 2 ** failure.count));
  }

  /**
   * 重算一个来源下次什么时候查：按盯着它的任务里最短的间隔，从上次检查起算；没检查过就是现在。
   * 任务增删、改间隔时（notBefore 是现在）不排到过去：晚了的检查只该是服务停过、电脑睡过造成的
   */
  function reschedule(sourceId: number, notBefore?: number): void {
    const source = feeds.source(sourceId);
    if (!source) return;
    const intervals = watchersOf(sourceId).flatMap(({ task }) => {
      const minutes = monitorOf(task)?.interval_minutes;
      return typeof minutes === 'number' && minutes > 0 ? [minutes] : [];
    });
    if (intervals.length === 0) {
      feeds.setNextCheck(sourceId, undefined);
      return;
    }
    const intervalMs = Math.min(...intervals) * 60_000;
    const base = source.lastCheckedAt ? Date.parse(source.lastCheckedAt) : clock.now().getTime();
    const next = source.lastCheckedAt ? base + delayOf(source, intervalMs) : base;
    feeds.setNextCheck(sourceId, new Date(Math.max(next, notBefore ?? next)).toISOString());
  }

  /** 什么时候该查（毫秒）：排好的下次检查，和内存里拦着的时间，取晚的；都没有时是现在 */
  function dueAt(source: FeedSource, now: number): number {
    const next = source.nextCheckAt ? Date.parse(source.nextCheckAt) : now;
    return Math.max(next, held.get(source.id) ?? next);
  }

  /** 盯着这个来源的任务里最短的间隔（毫秒），只看内存里的任务（feeds.db 坏了也算得出） */
  function intervalOf(source: FeedSource): number {
    const identity = sourceIdentity(source);
    const minutes = [...known.values()].flatMap((task) => {
      const monitor = monitorOf(task);
      const interval = monitor?.interval_minutes;
      return monitor &&
        typeof interval === 'number' &&
        interval > 0 &&
        sourceIdentity(sourceSpec(monitor)) === identity
        ? [interval]
        : [];
    });
    return minutes.length > 0 ? Math.min(...minutes) * 60_000 : 0;
  }

  /** 引擎自己出错：只记日志（来源知道时带上，step 是哪一步） */
  function failed(sourceId: number | undefined, step: string, error: unknown): void {
    logger.error(
      {
        ...(sourceId === undefined ? {} : { source: sourceId }),
        step,
        error: describeError(error),
      },
      'monitor.check_failed',
    );
  }

  function clearTimer(): void {
    if (timer === undefined) return;
    clock.clearTimeout(timer);
    timer = undefined;
  }

  /** 重排定时器：等到最近的下次检查或截止的时刻（最多 waitMs）；两样都没有时不等 */
  function rearm(): void {
    clearTimer();
    if (!started || stopped) return;
    const now = clock.now().getTime();
    const times = watchedSources()
      .filter((id) => !inFlight.has(id))
      .flatMap((id) => {
        try {
          const source = feeds.source(id);
          return source ? [dueAt(source, now)] : [];
        } catch (error) {
          // 读不出来的来源只记日志，过 waitMs 再看一眼；别的照常
          failed(id, 'rearm', error);
          return [now + waitMs];
        }
      });
    // 截止的时刻：过了就醒来结束它；已经过了、还没结束的（结束没写进去），隔 waitMs 再试
    for (const task of known.values()) {
      const until = monitorUntil(task);
      if (until === undefined) continue;
      const end = Date.parse(until) + 1;
      times.push(end > now ? end : now + waitMs);
    }
    if (times.length === 0) return;
    const wait = Math.min(Math.max(0, Math.min(...times) - now), waitMs);
    timer = clock.setTimeout(fire, wait);
  }

  /** 重排定时器；出错（读不了 feeds.db）时记日志，按 waitMs 再看一眼 */
  function rearmSafely(): void {
    try {
      rearm();
    } catch (error) {
      failed(undefined, 'rearm', error);
      clearTimer();
      if (started && !stopped) timer = clock.setTimeout(fire, waitMs);
    }
  }

  /** 看一眼，出错只记日志 */
  function tickSafely(): void {
    try {
      tick();
    } catch (error) {
      failed(undefined, 'tick', error);
    }
  }

  function fire(): void {
    timer = undefined;
    void host
      .run(async () => {
        if (stopped) return;
        // 先结束过了截止的，再看哪些来源该查
        await expireDue();
        tickSafely();
        rearmSafely();
      })
      .catch((error: unknown) => failed(undefined, 'timer', error));
  }

  /** 看一眼：到了时间、没在查的来源开始查（请求在这一串外面发） */
  function tick(): void {
    if (stopped) return;
    const now = clock.now().getTime();
    for (const id of watchedSources()) {
      if (inFlight.has(id)) continue;
      // 一个来源读不出来只记日志、跳过，别的照常查
      try {
        let source = feeds.source(id);
        if (!source) continue;
        if (!source.nextCheckAt) {
          reschedule(id);
          source = feeds.source(id)!;
        }
        const due = dueAt(source, now);
        if (due <= now) check(source, now - due > lateMs);
      } catch (error) {
        failed(id, 'tick', error);
      }
    }
  }

  /**
   * 查一个来源：请求在外面发，结果排进那一串里处理。late：比排好的时间晚了超过 lateMs 才开始。
   * 处理结果时出错：只记日志，这一次按查不到处理（见 recover），不会马上再查
   */
  function check(source: FeedSource, late: boolean): void {
    inFlight.add(source.id);
    held.delete(source.id);
    const begun = performance.now();
    const job = (async () => {
      let result: CheckOutcome;
      try {
        result = await request(source);
      } catch (error) {
        failed(source.id, 'request', error);
        result = internalFailure;
      }
      if (stopped) return;
      const durationMs = Math.round(performance.now() - begun);
      try {
        await host.run(() => apply(source.id, result, durationMs, late));
      } catch (error) {
        failed(source.id, 'apply', error);
        if (!stopped) await host.run(() => recover(source, late));
      }
    })()
      .catch((error: unknown) => failed(source.id, 'check', error))
      .finally(() => {
        inFlight.delete(source.id);
        checks.delete(job);
        if (!stopped) {
          void host
            .run(async () => rearmSafely())
            .catch((error: unknown) => failed(source.id, 'rearm', error));
        }
      });
    checks.add(job);
  }

  /**
   * 处理结果时出错（在那一串里）：这一次按查不到（internal）记下、照常拉长间隔，满 6 小时照样说。
   * 连这个也做不了（feeds.db 写不了）时，在内存里拦着：至少隔一个间隔（不少于 shortestHoldMs）再查
   */
  async function recover(source: FeedSource, late: boolean): Promise<void> {
    const now = clock.now();
    try {
      feeds.recordFailure(source.id, now.toISOString(), {
        kind: internalFailure.kind,
        text: internalFailure.text,
        restart: late,
      });
      reschedule(source.id);
    } catch (error) {
      failed(source.id, 'recover', error);
      held.set(source.id, now.getTime() + Math.max(intervalOf(source), shortestHoldMs));
      return;
    }
    try {
      await reportFailure(source.id, now);
    } catch (error) {
      failed(source.id, 'report', error);
    }
    for (const task of watchingTasks(source.id)) notifySafely(task);
  }

  /**
   * 盯着这个来源的任务。读不了时没有、不记日志：只少通知面板一次，而且走到这里（recover）之前处理结果那一步已经
   * 记过 monitor.check_failed
   */
  function watchingTasks(sourceId: number): Task[] {
    try {
      return watchersOf(sourceId).map(({ task }) => task);
    } catch {
      return [];
    }
  }

  /** 告诉面板检查的状态变了；出错只记日志 */
  function notifySafely(task: Task): void {
    try {
      notify(task);
    } catch (error) {
      failed(undefined, 'notify', error);
    }
  }

  /** 这个服务此刻装着 */
  function installed(service: string): boolean {
    return layer.services.some(({ name }) => name === service);
  }

  /**
   * 上次因为服务未安装查不到（或者是 recheck 里的服务、因为上次失败正在等重试）、此刻服务装着的来源：排好的下次
   * 检查还没到的，挪到现在马上查（别的失败照旧等）。已经过了时间的不挪：它本来就马上查，而且算晚了（再失败时这一轮
   * 从这一次重新算）
   */
  function pullForward(
    source: FeedSource | undefined,
    now: Date,
    recheck: readonly string[] = [],
  ): void {
    if (
      source?.failure &&
      (source.failure.kind === 'unavailable' || recheck.includes(source.service)) &&
      installed(source.service) &&
      (!source.nextCheckAt || Date.parse(source.nextCheckAt) > now.getTime())
    ) {
      feeds.setNextCheck(source.id, now.toISOString());
    }
  }

  /** 发请求、取条目。服务没装上时不发请求 */
  async function request(source: FeedSource): Promise<CheckOutcome> {
    if (!installed(source.service)) {
      return { ok: false, kind: 'unavailable', text: `服务 ${source.service} 未安装` };
    }
    const fetched: FetchResult = await fetchItems(layer, source, { signal: controller.signal });
    if (fetched.ok) {
      const { items, itemsMissing, single } = fetched;
      return { ok: true, items, itemsMissing, single };
    }
    // 正文不是 JSON、样子和描述对不上：都算 shape
    if (fetched.step !== 'call') return { ok: false, kind: 'shape', text: fetched.error };
    return {
      ok: false,
      kind: fetched.kind,
      ...(fetched.status === undefined ? {} : { status: fetched.status }),
      text: fetched.error,
    };
  }

  /** 处理一次检查的结果（在那一串里）；late 的检查失败时，这一轮故障从这一次重新算 */
  async function apply(
    sourceId: number,
    result: CheckOutcome,
    durationMs: number,
    late: boolean,
  ): Promise<void> {
    if (stopped) return;
    const now = clock.now();
    const at = now.toISOString();
    const source = feeds.source(sourceId);
    if (!source) return;
    let fresh = 0;
    if (result.ok && isMatchSource(source)) {
      // 条件成立的来源：不存动态，每个任务各自算成立没有
      await deliverMatch(watchersOf(sourceId), result, now);
      feeds.recordSuccess(sourceId, at, { itemsMissing: result.itemsMissing });
    } else if (result.ok) {
      fresh = feeds.storeItems(
        sourceId,
        result.items.map(({ key, data }) => ({ key, data: stringifyJson(data) })),
        at,
      );
      const latest = new Map(result.items.map(({ key, data }) => [key, data]));
      // 刚补上的（对账时）：这一次查到的只存不到点
      const ready = watchersOf(sourceId).filter(({ watcher, task }) => {
        if (watcher.cursor !== undefined) return true;
        feeds.setCursor(task.id, feeds.lastItemId(sourceId));
        return false;
      });
      await deliverNew(ready, latest, now);
      // 到点做完才算成功：中间出错时按查不到记，失败的次数接着上一次的往上加
      feeds.recordSuccess(sourceId, at, { itemsMissing: result.itemsMissing });
    } else {
      feeds.recordFailure(sourceId, at, {
        kind: result.kind,
        ...(result.status === undefined ? {} : { status: result.status }),
        text: result.text,
        restart: late,
      });
      await reportFailure(sourceId, now);
    }
    reschedule(sourceId);
    logger[result.ok || result.kind === 'aborted' ? 'info' : 'warn'](
      {
        source: sourceId,
        service: source.service,
        endpoint: source.endpoint,
        outcome: result.ok ? 'ok' : result.kind,
        ...(!result.ok && result.status !== undefined ? { status: result.status } : {}),
        items: result.ok ? result.items.length : 0,
        new: fresh,
        durationMs,
      },
      'monitor.check',
    );
    for (const { task } of watchersOf(sourceId)) notifySafely(task);
  }

  /**
   * 一个任务的游标之后的新条目：符合 where 的几条，和最后一条的 id（一条都没有时没有）。过了截止才查到的不算
   */
  function newItems(
    { watcher, task }: Watching,
    latest: Map<string, JsonObject>,
  ): { items: JsonObject[]; last: number | undefined } {
    const until = monitorUntil(task);
    const pending = feeds
      .itemsAfter(watcher.sourceId, Math.max(watcher.cursor ?? 0, written.get(task.id) ?? 0))
      .filter(
        ({ firstSeenAt }) => until === undefined || Date.parse(firstSeenAt) <= Date.parse(until),
      );
    const items = pending.flatMap((stored) => {
      const value = latest.get(stored.key) ?? dataOf(stored);
      return value && matches(value, monitorOf(task)?.where) ? [value] : [];
    });
    return { items, last: pending.at(-1)?.id };
  }

  /**
   * 对盯着这个来源的任务：游标之后的新条目按 where 过滤，有符合的到点（同一个会话的合在一起问、
   * 合在一次触发里），推进游标。latest 是这一次查到的数据（没有的从动态里读）。先留着的不动游标，
   * 之后照动态里第一次查到时的数据判断。
   * 游标写不进去时：内存里记着写到了哪一条（不再为同一批条目写事件），这一批照常做完（交给前端），
   * 最后抛出，这一次按查不到记；之后每次再试着把游标写进去
   */
  async function deliverNew(
    entries: readonly Watching[],
    latest: Map<string, JsonObject>,
    now: Date,
  ): Promise<void> {
    let cursorError: unknown;
    /** 推进游标：先记在内存里，再写进 feeds.db；写不进去的记下错误，接着做 */
    const advance = (taskId: number, last: number) => {
      written.set(taskId, Math.max(last, written.get(taskId) ?? 0));
      try {
        feeds.setCursor(taskId, last);
      } catch (error) {
        cursorError ??= error;
      }
    };
    const due: Array<{
      task: Task;
      monitor: MonitorDescription;
      items: JsonObject[];
      last: number;
    }> = [];
    for (const entry of entries) {
      const { watcher, task } = entry;
      const monitor = monitorOf(task);
      if (!monitor) continue;
      if (await host.waiting(task.conversationId)) {
        waitingNew.add(task.id);
        continue;
      }
      const cursor = written.get(task.id) ?? 0;
      // 上次没写进去的游标，这次再试着写
      if (cursor > (watcher.cursor ?? 0)) advance(task.id, cursor);
      const { items, last } = newItems(entry, latest);
      if (last === undefined) continue;
      if (items.length === 0) {
        advance(task.id, last);
        continue;
      }
      due.push({ task, monitor, items, last });
    }

    // 事件没写进去：游标不动，下一次查完再试
    await deliverDue(due, 'monitor', {
      textOf: ({ task, monitor, items }) =>
        monitorEventText(task.action, formatRef(task.ref), items, monitor),
      onWritten: ({ task, monitor, items, last }) => {
        advance(task.id, last);
        return monitorDue(task, monitor, items.length, now);
      },
    });
    if (cursorError !== undefined) throw cursorError;
  }

  /**
   * 条件成立的来源查通了（ADR-0015）：盯着它的每个任务照自己的 where 算成立没有，照 match.ts 走状态；
   * 由不成立变为成立、待命着的到点（同一个会话的合在一起问前端收不收、合在一次触发里）：不收的取消任务；
   * 收的先写事件、再存状态。事件没写进去时状态照存，但留着待命：下一次查通仍成立就再到点。
   * 状态先记在内存里，再写进 feeds.db；写不进去时接着做完（交给前端），最后抛出，这一次按查不到记。
   * 先留着的同事件没写进去，另把这次的结果记在 waitingMatch 里，能叫到她时拿它再走一遍这里
   */
  async function deliverMatch(
    entries: readonly Watching[],
    result: MatchResult,
    now: Date,
  ): Promise<void> {
    const { items, single } = result;
    const at = now.toISOString();
    let stateError: unknown;
    const save = (taskId: number, state: MatchState) => {
      states.set(taskId, state);
      try {
        feeds.setMatch(taskId, state);
      } catch (error) {
        stateError ??= error;
      }
    };
    /** 状态变了（定下来、成立没有变了、待命变了、到点了）时记一行，不记条目的内容 */
    const logChange = (
      task: Task,
      previous: MatchState | undefined,
      state: MatchState,
      triggered: boolean,
    ) => {
      if (
        previous &&
        !triggered &&
        previous.matching === state.matching &&
        previous.armed === state.armed
      ) {
        return;
      }
      logger.info(
        {
          taskId: task.id,
          conversationId: task.conversationId,
          matching: state.matching,
          triggered,
        },
        'monitor.match',
      );
    };
    const due: Array<{
      task: Task;
      monitor: MonitorDescription;
      matched: JsonObject[];
      previous: MatchState | undefined;
      state: MatchState;
    }> = [];
    // 没说成：留着待命，下一次查通仍成立就再到点
    const postpone = ({ task, previous, state }: (typeof due)[number]) => {
      const pending = { ...state, armed: true };
      save(task.id, pending);
      logChange(task, previous, pending, false);
    };
    for (const { watcher, task } of entries) {
      const monitor = monitorOf(task);
      if (!monitor || triggerOf(monitor) !== 'match') continue;
      waitingMatch.delete(task.id);
      const matched = items.flatMap(({ data }) => (matches(data, monitor.where) ? [data] : []));
      const previous = states.get(task.id) ?? watcher.match;
      const { state, triggered } = advanceMatch(
        previous,
        { matching: matched.length > 0, total: items.length, matched: matched.length, at },
        monitor.rearm_minutes,
      );
      if (!triggered) {
        save(task.id, state);
        logChange(task, previous, state, false);
        continue;
      }
      const entry = { task, monitor, matched, previous, state };
      if (await host.waiting(task.conversationId)) {
        postpone(entry);
        waitingMatch.set(task.id, result);
        continue;
      }
      due.push(entry);
    }

    await deliverDue(due, 'monitor', {
      textOf: ({ task, monitor, matched }) =>
        monitorEventText(task.action, formatRef(task.ref), matched, monitor, {
          total: items.length,
          single,
          dispatching: dispatching(),
        }),
      onWritten: ({ task, monitor, matched, previous, state }) => {
        save(task.id, state);
        logChange(task, previous, state, true);
        return monitorDue(task, monitor, matched.length, now);
      },
      onUnwritten: postpone,
    });
    if (stateError !== undefined) throw stateError;
  }

  /**
   * 到点（新条目、条件成立、连续失败三处共用）：同一个会话的合在一起，先问前端还收不收这个会话，不收的
   * 取消任务；收的逐个写一条 type 的事件（正文由 textOf 写），写进去的由 onWritten 接着做、返回要交给前端的
   * 那一项（不交时没有），没写进去的由 onUnwritten 处理；最后合在一次触发里交给前端
   */
  async function deliverDue<T extends { task: Task }>(
    entries: readonly T[],
    type: 'monitor' | 'monitor-failed',
    {
      textOf,
      onWritten,
      onUnwritten = () => {},
    }: {
      textOf: (entry: T) => string;
      onWritten: (entry: T) => Promise<DueTask | undefined> | DueTask | undefined;
      onUnwritten?: (entry: T) => void;
    },
  ): Promise<void> {
    const byConversation = new Map<string, T[]>();
    for (const entry of entries) {
      const list = byConversation.get(entry.task.conversationId) ?? [];
      list.push(entry);
      byConversation.set(entry.task.conversationId, list);
    }
    for (const [conversationId, group] of byConversation) {
      if (!(await host.accepts(conversationId))) {
        for (const { task } of group) await host.cancel(task);
        continue;
      }
      const seqs: Array<number | undefined> = [];
      const replies: DueTask[] = [];
      for (const entry of group) {
        const { task } = entry;
        const event = await host.writeEvent(task, {
          event: { type, taskId: task.id, ref: task.ref },
          text: textOf(entry),
        });
        if (!event) {
          onUnwritten(entry);
          continue;
        }
        seqs.push(event.seq);
        const reply = await onWritten(entry);
        if (reply) replies.push(reply);
      }
      if (replies.length > 0) await host.deliver(conversationId, replies, seqs);
    }
  }

  /**
   * 监听触发的事件写进去以后（新条目、条件成立共用）：记一行 monitor.due，记上次到点、到点次数（改任务出错
   * 只记日志）；返回要交给前端的那一项：reply、decide 的当作一次触发（decide 的带上标志），record 的没有
   */
  async function monitorDue(
    task: Task,
    monitor: MonitorDescription,
    count: number,
    now: Date,
  ): Promise<DueTask | undefined> {
    const { conversationId } = task;
    logger.info({ taskId: task.id, conversationId, items: count }, 'monitor.due');
    try {
      const updated = await host.update(task, {
        lastDueAt: now.toISOString(),
        dueCount: task.dueCount + 1,
      });
      if (known.has(task.id)) known.set(task.id, updated);
    } catch (error) {
      logger.error(
        { taskId: task.id, conversationId, error: describeError(error) },
        'task.update_failed',
      );
    }
    return monitor.mode === 'record'
      ? undefined
      : dueTask(task, 'monitor', monitor.mode === 'decide');
  }

  /**
   * 交给前端的一个任务：标出是监听任务的哪种事件（查到了新的、查不到）；decide：处理方式是自行决定、
   * 查到了新的
   */
  function dueTask(task: Task, event: 'monitor' | 'monitor-failed', decide = false): DueTask {
    const { platformMessageId } = task.source;
    return {
      id: task.id,
      ref: formatRef(task.ref),
      action: task.action,
      ...(platformMessageId === undefined ? {} : { platformMessageId }),
      event,
      ...(decide ? { decide: true as const } : {}),
    };
  }

  /**
   * 连续查不到满 6 小时：盯着这个来源的每个任务，在它的会话里说一次（触发回复，不管 mode）。先留着的能叫到她时
   * 再说；全都留着时不算说过
   */
  async function reportFailure(sourceId: number, now: Date): Promise<void> {
    const failure = feeds.source(sourceId)?.failure;
    if (!failure) return;
    if (!failure.reported && now.getTime() - Date.parse(failure.since) < failureReportMs) return;
    const telling: Watching[] = [];
    for (const entry of watchersOf(sourceId)) {
      const { id, conversationId } = entry.task;
      if (failure.reported && !waitingFailure.has(id)) continue;
      if (await host.waiting(conversationId)) waitingFailure.add(id);
      else telling.push(entry);
    }
    if (telling.length === 0) return;
    await deliverDue(telling, 'monitor-failed', {
      textOf: ({ task }) =>
        monitorFailedText(task.action, { since: new Date(failure.since), text: failure.text }),
      onWritten: ({ task }) => {
        logger.info(
          { taskId: task.id, conversationId: task.conversationId, source: sourceId },
          'monitor.failed_reported',
        );
        return dueTask(task, 'monitor-failed');
      },
    });
    feeds.markReported(sourceId);
  }

  /**
   * 对账（启动时，在那一串里）：进行中的监听任务都要有「谁在盯」的记录，没有的补上（游标空着：
   * 下一次查到的只存不到点；条件成立的任务没有状态：下一次查通时照起点定下来，不到点）；盯的来源和描述
   * 对不上的换过去；任务已经不在进行中的去掉记录。
   * 然后照游标补：游标后面还有符合条件的条目，照常到点一次。条件成立的来源不存动态，没有要补的；
   * 有状态的照状态接着走（停着时变成成立了的，重启后第一次查通就到点）
   */
  async function reconcile(tasks: readonly Task[]): Promise<void> {
    const at = clock.now().toISOString();
    known.clear();
    for (const task of tasks) if (monitorOf(task)) known.set(task.id, task);
    for (const watcher of feeds.watchers()) {
      if (known.has(watcher.taskId)) continue;
      feeds.unwatch(watcher.taskId);
      logger.info({ taskId: watcher.taskId, source: watcher.sourceId }, 'monitor.unwatched');
    }
    for (const task of known.values()) {
      const source = feeds.ensureSource(sourceSpec(monitorOf(task)!), at);
      const watcher = feeds.watcher(task.id);
      if (watcher?.sourceId === source.id) continue;
      feeds.watch(task.id, source.id, undefined, at);
      logger.info({ taskId: task.id, source: source.id }, 'monitor.rewatched');
    }
    const now = clock.now();
    for (const sourceId of watchedSources()) {
      try {
        reschedule(sourceId);
        // 上次因为服务没装上查不到、这次装上了：马上查
        const source = feeds.source(sourceId);
        pullForward(source, now);
        if (source && isMatchSource(source)) continue;
        const ready = watchersOf(sourceId).filter(({ watcher }) => watcher.cursor !== undefined);
        await deliverNew(ready, new Map(), now);
      } catch (error) {
        // 补不了的下一次查完再补（游标没动）
        failed(sourceId, 'start', error);
      }
    }
  }

  async function settle(): Promise<void> {
    while (checks.size > 0) await Promise.allSettled([...checks]);
  }

  return {
    /**
     * 开始：对账，然后照常查（tasks 是任务表里进行中的任务）。在那一串里调用
     */
    async start(tasks: readonly Task[]): Promise<void> {
      if (started || stopped) return;
      started = true;
      // 服务停着时过了截止的，在对账、开始查之前直接结束（不写事件、不发请求）；结束没写进去的
      // 照常对账（不为它查、不为它到点），醒来时再试
      const now = clock.now().getTime();
      const remaining: Task[] = [];
      for (const task of tasks) {
        if (monitorOf(task) && expired(task, now) && (await expire(task))) continue;
        remaining.push(task);
      }
      try {
        await reconcile(remaining);
      } catch (error) {
        failed(undefined, 'start', error);
      }
      tickSafely();
      rearmSafely();
    },

    /**
     * 一个平台的到点入口登记了：留着的现在说（见文件开头），说完再结束过了截止的。在那一串里调用，和入口登记（host.waiting
     * 变了）之间不能隔着别的；出错只记日志，没说成的下一次查完再说
     */
    async resume(): Promise<void> {
      if (!started || stopped) return;
      const now = clock.now();
      const attempt = async (work: () => Promise<void>) => {
        try {
          await work();
        } catch (error) {
          failed(undefined, 'resume', error);
        }
      };
      for (const [result, entries] of Map.groupBy(waitingMatch, ([, result]) => result)) {
        await attempt(() => deliverMatch(watching(entries.map(([taskId]) => taskId)), result, now));
      }
      const bySource = (taskIds: Iterable<number>) =>
        Map.groupBy(watching(taskIds), ({ watcher }) => watcher.sourceId);
      await attempt(async () => {
        for (const entries of bySource(waitingNew).values()) {
          await attempt(() => deliverNew(entries, new Map(), now));
        }
      });
      await attempt(async () => {
        for (const sourceId of bySource(waitingFailure).keys()) await reportFailure(sourceId, now);
      });
      waitingMatch.clear();
      waitingNew.clear();
      waitingFailure.clear();
      await expireDue();
      rearmSafely();
    },

    /**
     * 开始盯一个任务（建监听任务；改了来源、触发规则时也是它，条件成立的任务改了条件时也是）：也算这个来源
     * 查过一次（成功，连同 items 的路径是不是不存在）。新条目的任务：这次查到的条目存进动态、算已有的
     * （不到点），游标指到最后一条。条件成立的任务：不存动态，照这次的结果定下状态的起点（不到点）。
     * 在那一串里调用
     */
    watch(
      task: Task,
      { items, itemsMissing }: { items: readonly MonitorItem[]; itemsMissing: boolean },
    ): void {
      const monitor = monitorOf(task);
      if (!monitor) return;
      known.set(task.id, task);
      written.delete(task.id);
      states.delete(task.id);
      waitingMatch.delete(task.id);
      // 任务已经存好了：这里出错只记日志（重启时对账补上「谁在盯」）
      try {
        const now = clock.now();
        const at = now.toISOString();
        const before = feeds.watcher(task.id);
        const source = feeds.ensureSource(sourceSpec(monitor), at);
        if (triggerOf(monitor) === 'match') {
          const matched = items.filter(({ data }) => matches(data, monitor.where)).length;
          feeds.recordSuccess(source.id, at, { itemsMissing });
          feeds.watch(
            task.id,
            source.id,
            undefined,
            at,
            initialMatch({ matching: matched > 0, total: items.length, matched, at }),
          );
        } else {
          feeds.storeItems(
            source.id,
            items.map(({ key, data }) => ({ key, data: stringifyJson(data) })),
            at,
          );
          feeds.recordSuccess(source.id, at, { itemsMissing });
          feeds.watch(task.id, source.id, feeds.lastItemId(source.id), at);
        }
        reschedule(source.id, now.getTime());
        if (before && before.sourceId !== source.id) reschedule(before.sourceId, now.getTime());
      } catch (error) {
        failed(undefined, 'watch', error);
      }
      rearmSafely();
    },

    /** 任务改了（间隔、条件、做什么……，来源没变）：马上生效。在那一串里调用；出错只记日志 */
    changed(task: Task): void {
      if (!known.has(task.id) || !monitorOf(task)) return;
      known.set(task.id, task);
      try {
        const watcher = feeds.watcher(task.id);
        if (watcher) reschedule(watcher.sourceId, clock.now().getTime());
      } catch (error) {
        failed(undefined, 'changed', error);
      }
      rearmSafely();
    },

    /**
     * 安装着的服务变了（ADR-0023：运行中安装、卸下、停用，或者换了凭据）：此刻安装着的服务里，上次因为服务未安装
     * 查不到的来源，和 recheck 里的服务（这次换了凭据）因为上次失败正在等重试的来源，排好的下次检查还没到的挪到
     * 现在马上查（同启动时的对账）；失败的记录不动（连续满 6 小时告知的那一轮照旧算，查通了照旧清掉）。卸下的
     * 不用管，下一次检查照「服务未安装」处理。在那一串里调用；出错只记日志
     */
    servicesChanged(recheck: readonly string[] = []): void {
      if (!started || stopped) return;
      const now = clock.now();
      for (const sourceId of watchedSources()) {
        try {
          pullForward(feeds.source(sourceId), now, recheck);
        } catch (error) {
          failed(sourceId, 'services', error);
        }
      }
      rearmSafely();
    },

    /** 不再盯（取消了）：没有任务盯着的来源不再查。在那一串里调用；出错只记日志 */
    unwatch(taskId: number): void {
      release(taskId);
      rearmSafely();
    },

    /** 一个监听任务的检查状态；没在盯、读不了时没有 */
    status(taskId: number): MonitorStatus | undefined {
      try {
        const watcher = feeds.watcher(taskId);
        const source = watcher && feeds.source(watcher.sourceId);
        if (!source) return undefined;
        const match = states.get(taskId) ?? watcher.match;
        return {
          ...(source.lastCheckedAt ? { lastCheckedAt: source.lastCheckedAt } : {}),
          ...(source.lastSuccessAt ? { lastSuccessAt: source.lastSuccessAt } : {}),
          ...(source.failure
            ? { failing: { since: source.failure.since, reason: source.failure.text } }
            : {}),
          ...(source.itemsMissing ? { itemsMissing: true as const } : {}),
          ...(match ? { match } : {}),
        };
      } catch (error) {
        failed(undefined, 'status', error);
        return undefined;
      }
    },

    /** 退出：停掉定时器，中止进行中的请求，等它们收尾 */
    async stop(): Promise<void> {
      stopped = true;
      clearTimer();
      controller.abort();
      await settle();
    },

    /** 正在查的都做完（测试用） */
    settled: settle,

    /** 有正在查的 */
    busy: () => checks.size > 0,
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
