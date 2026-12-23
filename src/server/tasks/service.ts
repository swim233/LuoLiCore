import {
  formatRef,
  parseRef,
  type Conversation,
  type ConversationEvent,
  type EventInput,
  type Logger,
  type Message,
  type Storage,
  type Task,
  type TaskChanges,
  type Trigger,
} from '../../core/index.js';
import type { FeedsDb } from '../feeds-db.js';
import {
  checkMonitor,
  problemList,
  sourceSpec,
  triggerOf,
  type MonitorDescription,
} from '../monitors/describe.js';
import {
  createMonitorEngine,
  monitorOf,
  monitorUntil,
  type MonitorStatus,
} from '../monitors/engine.js';
import { feedText, type FeedLimits } from '../monitors/feed.js';
import {
  matchStateText,
  monitorFactList,
  monitorLine,
  serviceTitles,
  type MatchSnapshot,
} from '../monitors/format.js';
import { decideEventLine } from '../monitors/rules.js';
import { matches } from '../monitors/where.js';
import type { TaskMonitor } from '../types.js';
import { fetchFailureText, fetchItems, type Fetched } from '../monitors/trial.js';
import { sourceIdentity } from '../feeds-db.js';
import type { ServiceLayer } from '../services/layer.js';
import {
  describeSchedule,
  formatDue,
  formatShort,
  modeOf,
  nextDue,
  scheduleFrom,
  untilFrom,
  withMode,
  type ScheduleInput,
  type ScheduleKind,
  type TaskMode,
} from './schedule.js';

/** 晚了不超过这么久算到点，再晚算错过（服务停着、电脑睡着的那段时间） */
const lateLimitMs = 5 * 60_000;
/** 定时器一次最多等这么久，到时候重新看一眼：电脑睡眠、系统改时间之后也能及时发现到点了 */
export const maxWaitMs = 60_000;
/** 每个会话最多几个进行中的任务 */
export const maxActiveTasks = 20;
/** 「做什么」最多几个字 */
export const maxActionChars = 200;
/** 周期任务错过的次数最多数到这么多（服务停了很久时不一直数下去） */
const maxMissedCount = 10_000;

/** 定时器用的时钟；测试里换成假的 */
export type Clock = {
  now(): Date;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const systemClock: Clock = {
  now: () => new Date(),
  // 不拖住进程退出
  setTimeout: (run, ms) => setTimeout(run, ms).unref(),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/**
 * 到点的一个任务：前端据此在「此刻」标出。platformMessageId 是任务来源消息在平台上的 id
 * （Telegram 的回复引用它）；来源没有时没有。event：监听任务写的是哪种事件（monitor 查到了新的东西，
 * monitor-failed 连续查不到）；定时任务没有。decide：处理方式是自行决定的任务触发了：监听任务查到了新的
 * 东西（event 为 monitor），或者定时任务到点（没有 event），或者派出这批 worker 的回复本来就是自行决定的；监听失败、
 * 插件写的事件不会有。一轮回复的触发全是这样的任务时，这一轮是「自行决定」的回复
 */
export type DueTask = {
  id: number;
  /** 任务的编号，给模型、给人看的写法（`#a3f9c2`） */
  ref: string;
  action: string;
  platformMessageId?: string;
  /**
   * plugin：不是任务，是插件写了一条事件、要她回一次（ADR-0030，见 pluginEvent）：id 是负数（这次运行里每条不同，
   * 不会和任务的 id 撞），ref 是空的，action 是正文的开头（不带「来自插件 …：」）。
   * worker、worker-voided：不是任务，是她派出的一批 worker 在后台做完了、核心服务重启而作废了，要她说一声（见
   * workerEvents）：id 同样是负数，ref 是其中第一个 worker 的编号，action 是它的工作说明的开头
   */
  event?: 'monitor' | 'monitor-failed' | 'plugin' | 'worker' | 'worker-voided';
  /** event 为 plugin 时：是哪个插件写的 */
  plugin?: string;
  decide?: true;
};

/**
 * worker 的一条事件（见 workerEvents）：id 是要写的那条消息的 id，由调用方先定好、记下；ref、action、platformMessageId、
 * decide 同 DueTask
 */
export type WorkerEvent = {
  id: string;
  /** worker-stopped 只写进会话，不叫她说 */
  type: 'worker' | 'worker-stopped' | 'worker-voided';
  text: string;
} & Pick<DueTask, 'ref' | 'action' | 'platformMessageId' | 'decide'>;

/** 插件写的事件正文最多多少个字（按码点数） */
export const maxPluginEventChars = 4000;

/**
 * 交给前端的一次到点：这个会话有任务到点了，事件已经写进去，前端当作一次触发。同一个会话同时到点的
 * 几个任务合在一次里（各写各的事件，前端照合并的规矩只回复一次）
 */
export type TaskDue = {
  conversationId: string;
  /** 按先后 */
  tasks: DueTask[];
  /** 这次写进去的第一条事件的序号；读不到时没有 */
  fromSeq?: number;
  /** 写了不止一条时，最后一条的序号；读不到时没有（见 lastSeqOf） */
  toSeq?: number;
};

/** 这次写进去的最后一条事件的序号：比它大的回复读历史时，这几条都读到了。拿不准时没有 */
export const lastSeqOf = ({ tasks, fromSeq, toSeq }: TaskDue): number | undefined =>
  toSeq ?? (tasks.length === 1 ? fromSeq : undefined);

/**
 * 前端的到点入口：按会话所在的平台登记。出错只记日志
 * - deliver：交给前端当作一次触发；
 * - accepts：这个会话现在还收不收到点（如 Telegram 的群已经被移出白名单就不收）。到点时（准时的、
 *   超时的都算）在写事件之前先问；不收时这次到点的任务取消，不写事件、不触发。前端正在退出不算不收。
 *   任务服务不认识白名单，由前端回答
 */
export type TaskEntrance = {
  deliver(due: TaskDue): void | Promise<void>;
  accepts(conversationId: string): boolean | Promise<boolean>;
};

/**
 * 建任务的参数：工具给的，加上会话与触发者。kind 是 monitor 时是监听任务，描述在 monitor 里
 * （ADR-0014），时间的几项不写
 */
export type CreateTaskInput = Omit<ScheduleInput, 'kind'> & {
  kind: ScheduleKind | 'monitor';
  monitor?: unknown;
  /** 定时任务的处理方式，不给时是触发回复；监听任务给了是错误（处理方式写在描述里） */
  mode?: TaskMode;
  conversationId: string | undefined;
  triggers: readonly Trigger[];
  action: string;
  /** 几个人一起触发时，写明是谁让建的：uid，没有 uid 时写名字 */
  requestedBy?: string;
  /** 建监听任务时要真的查一次：工具的中止信号 */
  signal?: AbortSignal;
};

/**
 * 建好、改好的任务。监听任务建的时候、换来源（条件成立的任务还有改条件）重新查过时还有这一次的结果：
 * 新条目的任务查到了几条（existing，算已有的）；条件成立的任务取到几条、符合的条目（condition）；
 * 取条目时的警告
 */
export type Created = {
  ok: true;
  task: Task;
  existing?: number;
  condition?: MatchSnapshot;
  warnings?: string[];
};

/**
 * 改任务的参数：工具给的，加上会话。ref 是洛璃填的编号（认法见 findTaskByRef）；action 是新的「做什么」；
 * 时间的几项（kind、at、time、weekday、day、until）给了任何一项就是整个时间换成新的。空的字符串当作没给。
 * 监听任务只认 until（ADR-0015）：日期是设上或换掉，null 是去掉；定时任务的 until 是 null 时当作没给
 */
export type UpdateTaskInput = Partial<Omit<ScheduleInput, 'kind' | 'until'>> & {
  until?: string | null;
  kind?: ScheduleKind | 'monitor';
  conversationId: string | undefined;
  ref: string;
  action?: string;
  /**
   * 定时任务新的处理方式：不给时不变（换时间时也照旧保留）。监听任务给了是错误（处理方式在描述里改）
   */
  mode?: TaskMode;
  /** 监听任务：只写要改的字段，和原来的描述合起来再检查；null 是去掉这个字段 */
  monitor?: Readonly<Record<string, unknown>>;
  /** 改监听任务的来源时要真的查一次：工具的中止信号 */
  signal?: AbortSignal;
};

/** 时间的几项：改任务时给了其中任何一项，就是要换时间 */
const scheduleKeys = ['kind', 'at', 'time', 'weekday', 'day', 'until'] as const;

/** 建、改监听任务时填了 mode */
const modeOnMonitor = 'mode 仅用于定时任务；监听任务的处理方式写在 monitor 里。';

/** 建任务时这个会话进行中的任务已经满了（建定时任务、监听任务，插件建都是这一句） */
const tooManyTasks = '此会话的任务已达上限，请先取消几个';

type Failure = { ok: false; error: string };
const fail = (error: string): Failure => ({ ok: false, error });

/**
 * 任务服务（ADR-0010）：任务工具与面板经它建、列出、改、取消任务；定时器在这里。
 * - 定时器盯着最近的「下次到点」，等待封顶 maxWaitMs；任务增删、改时间时重排。到点时先问会话所在
 *   平台的前端（setEntrance 登记）还收不收这个会话，不收的取消（ADR-0014）。收的：晚了不超过 lateMs
 *   的算到点，写一条 task 事件，交给前端当作一次触发；再晚的算错过：写一条 task-missed 事件，不触发，
 *   周期任务错过几次也只写一条，然后从现在起算下一次。
 * - 建任务、改任务、取消、到点的处理、改了时区以后的重算排成一串（一次只做一件），免得同时改同一个任务、超过限额，
 *   也不会刚改好的下次到点被到点的处理拿旧的算出来的盖掉。
 * - 钟点、日子都按进程的时区（核心服务的时区，ADR-0034）现算。
 * - 存储用包过一层的那份：任务的写入经它推给面板。
 * 日志只记任务 id、会话 id、晚了多久，不记「做什么」
 */
export function createTaskService({
  storage,
  open,
  logger,
  clock = systemClock,
  lateMs = lateLimitMs,
  waitMs = maxWaitMs,
  maxActive = maxActiveTasks,
  monitors,
  openReady,
  onEvent,
}: {
  storage: Storage;
  /** 打开会话（会话管理的 open），写事件、看事件还在不在当前段用 */
  open: (conversationId: string) => Promise<Pick<Conversation, 'append' | 'inContext'>>;
  /**
   * open 能用了时兑现（核心服务里会话管理在插件装好以后才建，ADR-0030）。插件写事件先在那一串外面等它，不让排在
   * 后面的建任务、取消任务跟着等。不给时当作已经能用
   */
  openReady?: Promise<unknown>;
  /**
   * 任务、监听的事件（task、task-missed、monitor、monitor-failed）写进会话以后调（核心服务拿它通知插件，ADR-0030）。
   * 不等它，它抛错只记日志
   */
  onEvent?: (task: Task, event: ConversationEvent) => void;
  logger: Logger;
  clock?: Clock;
  lateMs?: number;
  waitMs?: number;
  maxActive?: number;
  /**
   * 监听（ADR-0014）：给了就建引擎（洛璃服务总是给，一个服务都没装上时 layer 里没有服务：留着的
   * 监听任务照查不到处理）。layer 是服务层，feeds 存来源、动态、谁在盯；notify 在监听任务的检查状态
   * 变了时调（面板要知道）；dispatching 是此刻她能不能分派 worker（见 createMonitorEngine）
   */
  monitors?: {
    layer: Pick<ServiceLayer, 'services' | 'check' | 'call'>;
    feeds: FeedsDb;
    notify?: (task: Task) => void;
    dispatching?: () => boolean;
  };
}) {
  const entrances = new Map<string, TaskEntrance>();
  // 会有入口、还没登记的平台（见 expectEntrance），从什么时候起等；登记了的，等的是哪一段
  const expected = new Map<string, Date>();
  const absences = new Map<string, { from: Date; to: Date }>();
  // 查过的会话是哪个平台的（不会变）
  const platforms = new Map<string, string>();
  let chain: Promise<unknown> = Promise.resolve();
  // 插件写的、worker 的事件（要她回一次的）交给前端时的 id：从 -1 往下数，这次运行里不重复（任务的 id 都是正的）
  let otherEventId = 0;
  let timer: unknown;
  let started = false;
  let stopped = false;
  // 每个任务已经处理过的那一次到点（处理时的下次到点）：同一次不处理第二遍。更新任务失败时它还停在
  // 过去的下次到点，靠这个不再写事件、不再交给前端（不重试）。更新成功、下次到点变了就去掉
  const handled = new Map<number, string>();
  // 这一次看一眼时有任务出错、或者跳过了处理过的到点：下一次按 waitMs 等，不因为下次到点在过去
  // 就马上再看（否则会原地空转）
  let backOff = false;

  /** 排在前面的都做完再做；出错不影响后面的 */
  function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = chain.then(run);
    chain = result.catch(() => {});
    return result;
  }

  function clearTimer(): void {
    if (timer === undefined) return;
    clock.clearTimeout(timer);
    timer = undefined;
  }

  // 监听的引擎：处理查的结果、建、改、取消都排进这一串
  const engine =
    monitors &&
    createMonitorEngine({
      feeds: monitors.feeds,
      layer: monitors.layer,
      logger,
      clock,
      waitMs,
      lateMs,
      notify: monitors.notify,
      dispatching: monitors.dispatching,
      host: {
        run: exclusive,
        writeEvent,
        waiting,
        accepts,
        deliver,
        cancel: async (task) => {
          await end(task, 'timer', 'not_accepted');
        },
        update: (task, changes) => storage.updateTask(task.id, changes),
        // 过了截止日期（ADR-0015）：同周期任务过了截止，算已完成
        finish: (task) =>
          storage.updateTask(task.id, {
            status: 'done',
            nextDueAt: null,
            endedAt: clock.now().toISOString(),
          }),
      },
    });

  async function platformOf(conversationId: string): Promise<string | undefined> {
    const known = platforms.get(conversationId);
    if (known !== undefined) return known;
    const platform = (await storage.overview(conversationId, { textChars: 0 }))?.platform;
    if (platform !== undefined) platforms.set(conversationId, platform);
    return platform;
  }

  /** 会话的平台会有入口、还没登记：到点的先放着。读不到会话时抛错 */
  async function waiting(conversationId: string): Promise<boolean> {
    if (expected.size === 0) return false;
    const platform = await platformOf(conversationId);
    return platform !== undefined && expected.has(platform);
  }

  /** 这一刻核心服务在运行，只是会话的平台还没有入口 */
  async function absentAt(conversationId: string, at: Date): Promise<boolean> {
    if (absences.size === 0) return false;
    const absence = absences.get((await platformOf(conversationId)) ?? '');
    return absence !== undefined && at >= absence.from && at <= absence.to;
  }

  /** 最近的下次到点。放着的不算：它们等的是入口，不是时间（算进去会原地空转） */
  async function soonest(): Promise<string | undefined> {
    if (expected.size === 0) return storage.nextDueAt();
    let next: string | undefined;
    for (const { nextDueAt, conversationId } of await storage.listTasks({ status: 'active' })) {
      if (nextDueAt === undefined || (next !== undefined && next <= nextDueAt)) continue;
      if (!(await waiting(conversationId))) next = nextDueAt;
    }
    return next;
  }

  /** 重排定时器：等到最近的下次到点（最多 waitMs）。没有要到点的任务时不等 */
  function rearm(): void {
    if (!started || stopped) return;
    void exclusive(async () => {
      if (!started || stopped) return;
      clearTimer();
      let wait: number | undefined;
      try {
        const next = await soonest();
        if (next !== undefined) {
          wait = backOff
            ? waitMs
            : Math.min(Math.max(0, Date.parse(next) - clock.now().getTime()), waitMs);
        }
      } catch (error) {
        logger.error({ error: describeError(error) }, 'task.timer_failed');
        wait = waitMs;
      }
      backOff = false;
      if (wait !== undefined) timer = clock.setTimeout(fire, wait);
    });
  }

  function fire(): void {
    timer = undefined;
    void exclusive(tick);
    rearm();
  }

  /** 写一条事件；返回它的序号（读不到时 undefined）。失败只记日志，返回 false */
  async function writeEvent(
    task: Task,
    input: EventInput,
  ): Promise<{ seq: number | undefined } | false> {
    try {
      const message: Message = await (await open(task.conversationId)).append(input);
      const entry = await (await storage.openConversation(task.conversationId)).entry(message.id);
      try {
        onEvent?.(task, input.event);
      } catch (error) {
        logger.error(
          { taskId: task.id, conversationId: task.conversationId, error: describeError(error) },
          'task.notify_failed',
        );
      }
      return { seq: entry?.seq };
    } catch (error) {
      logger.error(
        {
          taskId: task.id,
          conversationId: task.conversationId,
          type: input.event.type,
          error: describeError(error),
        },
        'task.event_failed',
      );
      return false;
    }
  }

  /**
   * 错过了：写一条 task-missed 事件（不触发）。一次性的改为已完成；周期的数一数错过了几次，
   * 下次到点改成第一个晚得不超过 lateMs 的，过了截止就完成。返回改过的任务
   */
  async function miss(task: Task, now: Date): Promise<Task> {
    const firstDue = new Date(task.nextDueAt!);
    let count = 0;
    let last = firstDue;
    let next: Date | undefined = firstDue;
    while (next && now.getTime() - next.getTime() > lateMs && count < maxMissedCount) {
      count++;
      last = next;
      next = task.schedule.kind === 'once' ? undefined : nextDue(task.schedule, next);
    }
    // 数到上限还没数完：直接从现在起算
    if (next && now.getTime() - next.getTime() > lateMs) {
      next = nextDue(task.schedule, new Date(now.getTime() - lateMs));
    }
    logger.info(
      {
        taskId: task.id,
        conversationId: task.conversationId,
        lateMs: now.getTime() - firstDue.getTime(),
        missed: count,
      },
      'task.missed',
    );
    await writeEvent(task, {
      event: { type: 'task-missed', taskId: task.id, ref: task.ref },
      text: missedText(
        task,
        { count, last, next, absent: await absentAt(task.conversationId, last) },
        now,
      ),
    });
    // 更新失败时抛出，由 tick 记日志；这一次到点已经记在 handled 里，不会再写一遍
    const updated = await storage.updateTask(
      task.id,
      next
        ? { nextDueAt: next.toISOString() }
        : { status: 'done', nextDueAt: null, endedAt: now.toISOString() },
    );
    handled.delete(task.id);
    return updated;
  }

  /**
   * 一个会话里同时到点的几个任务：各写一条 task 事件，各自往下走（到点次数加一、记上次到点；
   * 一次性的完成，周期的算出下一次，过了截止就完成），再交给前端一次
   */
  async function due(conversationId: string, tasks: Task[], now: Date): Promise<void> {
    const seqs: Array<number | undefined> = [];
    const written: DueTask[] = [];
    for (const task of tasks) {
      // 错过之后接着到点的那一次，在这里才记上
      handled.set(task.id, task.nextDueAt!);
      logger.info(
        { taskId: task.id, conversationId, lateMs: now.getTime() - Date.parse(task.nextDueAt!) },
        'task.due',
      );
      const event = await writeEvent(task, {
        event: { type: 'task', taskId: task.id, ref: task.ref },
        text: dueText(task, now),
      });
      if (event) {
        seqs.push(event.seq);
        const { platformMessageId } = task.source;
        written.push({
          id: task.id,
          ref: formatRef(task.ref),
          action: task.action,
          ...(platformMessageId === undefined ? {} : { platformMessageId }),
          ...(modeOf(task.schedule) === 'decide' ? { decide: true as const } : {}),
        });
      }
      const next = task.schedule.kind === 'once' ? undefined : nextDue(task.schedule, now);
      try {
        await storage.updateTask(task.id, {
          dueCount: task.dueCount + 1,
          lastDueAt: task.nextDueAt!,
          ...(next
            ? { nextDueAt: next.toISOString() }
            : { status: 'done', nextDueAt: null, endedAt: now.toISOString() }),
        });
        handled.delete(task.id);
      } catch (error) {
        // 不重试：任务停在这次到点，handled 记着它，之后看一眼时跳过
        backOff = true;
        logger.error(
          { taskId: task.id, conversationId, error: describeError(error) },
          'task.update_failed',
        );
      }
    }
    // 只记日志、不用 backOff：事件写了，任务也已经往下走了（改任务失败的上面已经记了），
    // 下一次看一眼时不会再拿出这一次到点
    await deliver(conversationId, written, seqs);
  }

  /** 交给会话所在平台的前端当作一次触发；没登记入口的平台只记日志，入口出错只记日志 */
  async function deliver(
    conversationId: string,
    tasks: DueTask[],
    seqs: ReadonlyArray<number | undefined>,
  ): Promise<void> {
    if (tasks.length === 0) return;
    const fromSeq = seqs.find((seq) => seq !== undefined);
    const toSeq = seqs.length > 1 ? seqs.at(-1) : undefined;
    const platform = (await storage.overview(conversationId))?.platform;
    const entrance = platform === undefined ? undefined : entrances.get(platform);
    if (!entrance) {
      logger.info({ conversationId, platform, tasks: tasks.length }, 'task.no_entrance');
      return;
    }
    try {
      await entrance.deliver({
        conversationId,
        tasks,
        ...(fromSeq === undefined ? {} : { fromSeq }),
        ...(toSeq === undefined ? {} : { toSeq }),
      });
    } catch (error) {
      logger.error(
        { conversationId, platform, error: describeError(error) },
        'task.deliver_failed',
      );
    }
  }

  /**
   * 看一眼到点了没有：先问前端收不收、不收的取消，再处理错过的，再把到点的按会话合在一起处理。
   * 每个任务的同一次到点只处理一次（见 handled）；出错只记日志，下一次按 waitMs 再看（见 backOff）
   */
  async function tick(): Promise<void> {
    if (stopped) return;
    const now = clock.now();
    const found: Task[] = [];
    try {
      for (const task of await storage.dueTasks(now.toISOString())) {
        // 入口还没登记的先放着，不算处理过
        if (!(await waiting(task.conversationId))) found.push(task);
      }
    } catch (error) {
      backOff = true;
      logger.error({ error: describeError(error) }, 'task.timer_failed');
      return;
    }
    const fresh = found.filter((task) => {
      if (handled.get(task.id) !== task.nextDueAt) return true;
      backOff = true;
      return false;
    });
    // 先问前端这些会话还收不收（ADR-0014）：不收的，这次到点的任务取消，不写事件、不触发
    const refused = new Set<string>();
    for (const conversationId of new Set(fresh.map((task) => task.conversationId))) {
      if (!(await accepts(conversationId))) refused.add(conversationId);
    }
    const byConversation = new Map<string, Task[]>();
    for (let task of fresh) {
      handled.set(task.id, task.nextDueAt!);
      try {
        if (refused.has(task.conversationId)) {
          await end(task, 'timer', 'not_accepted');
          handled.delete(task.id);
          continue;
        }
        if (now.getTime() - Date.parse(task.nextDueAt!) > lateMs) {
          task = await miss(task, now);
          // 错过之后的下一次正好就在这几分钟里：照常到点
          if (task.status !== 'active' || Date.parse(task.nextDueAt!) > now.getTime()) continue;
        }
        byConversation.set(task.conversationId, [
          ...(byConversation.get(task.conversationId) ?? []),
          task,
        ]);
      } catch (error) {
        backOff = true;
        // 取消失败的下一次再试：没写事件，再来一遍也不会多写
        if (refused.has(task.conversationId)) handled.delete(task.id);
        logger.error(
          { taskId: task.id, conversationId: task.conversationId, error: describeError(error) },
          'task.timer_failed',
        );
      }
    }
    for (const [conversationId, tasks] of byConversation) {
      try {
        await due(conversationId, tasks, now);
      } catch (error) {
        backOff = true;
        logger.error({ conversationId, error: describeError(error) }, 'task.timer_failed');
      }
    }
  }

  /**
   * 会话所在平台的前端还收不收这个会话的到点。没登记入口的平台照旧（算收）；问不了（读不到会话、
   * 前端出错）时也算收，照原来的做法写事件、交给前端，只记一行日志
   */
  async function accepts(conversationId: string): Promise<boolean> {
    try {
      const platform = (await storage.overview(conversationId))?.platform;
      const entrance = platform === undefined ? undefined : entrances.get(platform);
      return entrance === undefined || (await entrance.accepts(conversationId));
    } catch (error) {
      logger.error({ conversationId, error: describeError(error) }, 'task.accepts_failed');
      return true;
    }
  }

  /** 会话所在的平台有没有到点的入口（登记过 setEntrance）：没有的事后叫不到她。读不到会话时当作没有，记一行日志 */
  async function reachable(conversationId: string): Promise<boolean> {
    try {
      const overview = await storage.overview(conversationId, { textChars: 0 });
      return overview !== undefined && entrances.has(overview.platform);
    } catch (error) {
      logger.error({ conversationId, error: describeError(error) }, 'task.reachable_failed');
      return false;
    }
  }

  /** 会话要在，不能是 CLI 会话 */
  async function checkConversation(
    conversationId: string | undefined,
  ): Promise<Failure | undefined> {
    if (conversationId === undefined) return fail('当前不在任何会话中，无法使用任务');
    const overview = await storage.overview(conversationId);
    if (!overview) return fail('会话不存在');
    if (overview.platform === 'cli') return fail('CLI 会话不能创建任务');
    return undefined;
  }

  return {
    /**
     * 这个平台会有入口，只是要晚一点才登记（Telegram 连上以后）。在那之前它的会话里到点的先放着：不写事件、不问收不收、
     * 不算处理过；worker 的事件也先不写（见 workerEvents）
     */
    expectEntrance(platform: string): void {
      expected.set(platform, clock.now());
    },

    /**
     * 登记一个平台的到点入口（网页会话的在服务里登记，Telegram 的在它连上时登记）。入口的两个函数
     * 都在这一串里被 await：要马上返回，不等合并、不等回复。放着的马上处理，次序和规矩同 start 时处理停机期间错过的
     */
    setEntrance(platform: string, entrance: TaskEntrance): void {
      entrances.set(platform, entrance);
      const from = expected.get(platform);
      if (from === undefined) return;
      const ready = () => {
        expected.delete(platform);
        absences.set(platform, { from, to: clock.now() });
      };
      if (!started) return ready();
      // 到这里才算登记好了：排在前面的（如监听正要处理的结果）照旧放着，不和下面的各说一遍
      void exclusive(async () => {
        ready();
        await tick();
        await engine?.resume();
      });
      rearm();
    },

    /** 现在（定时器的时钟）：工具判断时刻、写结果时用 */
    now: () => clock.now(),

    /**
     * 建任务：检查会话、触发者、做什么、时间、限额，都过了才建，定时器重排。监听任务（kind 为 monitor）
     * 另走 createMonitor
     */
    create(input: CreateTaskInput): Promise<Created | Failure> {
      if (input.kind === 'monitor') return createMonitor(input);
      return exclusive(async () => {
        const rejected = await checkConversation(input.conversationId);
        if (rejected) return rejected;
        const conversationId = input.conversationId!;
        const source = sourceOf(input.triggers, input.requestedBy);
        if (!source.ok) return source;
        const action = checkAction(input.action);
        if (!action.ok) return action;
        if (input.monitor !== undefined) {
          return fail('monitor 仅在 kind 为 monitor 时填写：定时任务无需描述');
        }
        const timing = scheduleFrom({ ...input, kind: input.kind as ScheduleKind }, clock.now());
        if (!timing.ok) return timing;
        const active = await storage.listTasks({ conversationId, status: 'active' });
        if (active.length >= maxActive) return fail(tooManyTasks);
        const task = await storage.createTask({
          conversationId,
          action: action.text,
          schedule: withMode(timing.schedule, input.mode ?? 'reply'),
          source: source.trigger,
          nextDueAt: timing.next.toISOString(),
          createdAt: clock.now().toISOString(),
        });
        logger.info(
          {
            taskId: task.id,
            conversationId,
            kind: task.schedule.kind,
            mode: modeOf(task.schedule),
          },
          'task.created',
        );
        rearm();
        return { ok: true, task };
      });
    },

    /**
     * 插件建定时任务（ADR-0030，ctx.tasks）：会话、做什么、时间、限额的检查同 create（CLI 会话不能建），只是没有
     * 触发的人：记作由这个插件创建（plugin；source 的发言人写插件名，消息 id 为空）。不建监听任务；处理方式只有
     * 触发回复（不存 mode，插件给了别的字段也不看）。
     * 另照到点的规矩先问前端收不收（移出白名单的群不收）；开始盯着到点以后，这个平台没有到点的入口
     * （没启动的 Telegram、没开网页服务时的网页会话）也不建：建了也触发不了。启动过程中（插件的 apply 里）前端还没
     * 起来，之后入口还没登记的平台也一样（见 expectEntrance），到点入口和白名单都不查：问收不收的那一步本身就回「收」
     * （没登记入口的平台算收）。这样建下的任务到点时照到点的规矩再问一次，不收的那时取消
     */
    createByPlugin(
      input: ScheduleInput & { conversationId: string; plugin: string; action: string },
    ): Promise<Created | Failure> {
      return exclusive(async () => {
        const rejected = await checkConversation(input.conversationId);
        if (rejected) return rejected;
        const { conversationId, plugin } = input;
        const platform = (await storage.overview(conversationId))?.platform;
        const reached =
          platform !== undefined && (entrances.has(platform) || expected.has(platform));
        if (started && !reached) return fail('此会话不接收任务');
        if (!(await accepts(conversationId))) return fail('此会话不接收任务');
        const action = checkAction(input.action);
        if (!action.ok) return action;
        const timing = scheduleFrom(input, clock.now());
        if (!timing.ok) return timing;
        const active = await storage.listTasks({ conversationId, status: 'active' });
        if (active.length >= maxActive) return fail(tooManyTasks);
        const task = await storage.createTask({
          conversationId,
          action: action.text,
          schedule: timing.schedule,
          source: { author: { name: plugin }, messageId: '' },
          plugin,
          nextDueAt: timing.next.toISOString(),
          createdAt: clock.now().toISOString(),
        });
        logger.info(
          { taskId: task.id, conversationId, kind: task.schedule.kind, plugin },
          'task.created',
        );
        rearm();
        return { ok: true, task };
      });
    },

    /** 插件取消任务（ADR-0030）：找的规矩同 cancelIn，日志记是哪个插件 */
    cancelByPlugin(
      conversationId: string,
      ref: string,
      plugin: string,
    ): Promise<{ ok: true; task: Task } | Failure> {
      return exclusive(async () => {
        const found = await findIn(conversationId, ref);
        if (!found.ok) return found;
        return { ok: true, task: await end(found.task, `plugin:${plugin}`) };
      });
    },

    /**
     * 插件往会话里写一条事件（ADR-0030，ctx.sessions）：正文开头写明来自哪个插件。照到点的规矩先问会话所在平台的
     * 前端收不收（不收的不写）；reply 时写完交给前端当作一次触发（和任务到点走同一条路），这个平台没有入口（CLI
     * 会话、没启动的 Telegram）时不写。text 已经去掉首尾空白、不为空
     */
    async pluginEvent({
      conversationId,
      plugin,
      text,
      reply,
    }: {
      conversationId: string;
      plugin: string;
      text: string;
      reply: boolean;
    }): Promise<{ ok: true } | Failure> {
      // 会话管理还没建好时在串外等：串里等会把后面的建任务、取消任务一起拖住
      await openReady;
      return exclusive(async () => {
        const overview = await storage.overview(conversationId);
        if (!overview) return fail('会话不存在');
        if (reply && !entrances.has(overview.platform)) return fail('此会话无法触发回复');
        if (!(await accepts(conversationId))) return fail('此会话不接收事件');
        let seq: number | undefined;
        try {
          const message = await (
            await open(conversationId)
          ).append({ event: { type: 'plugin', plugin }, text: `来自插件 ${plugin}：${text}` });
          seq = (await (await storage.openConversation(conversationId)).entry(message.id))?.seq;
        } catch (error) {
          logger.error(
            { conversationId, plugin, error: describeError(error) },
            'task.plugin_event_failed',
          );
          return fail('事件写入失败');
        }
        logger.info({ conversationId, plugin, reply }, 'task.plugin_event');
        if (reply) {
          const head = [...text.split('\n', 1)[0]!].slice(0, maxActionChars).join('');
          await deliver(
            conversationId,
            [{ id: --otherEventId, ref: '', action: head, event: 'plugin', plugin }],
            [seq],
          );
        }
        return { ok: true };
      });
    },

    /**
     * worker 的事件写进会话，合成一次触发交给前端（和任务到点走同一条路）。写之前先问前端收不收，不收的什么都不做
     * （refused）；这次运行里这个平台没有入口的也不写（unreachable，如没启动的 Telegram），入口还没登记的是 waiting，
     * 写不进去时是 failed。
     * 已经写过的（上次写了、她还没开始回复就退出了）不再写第二遍，只补一次触发；写过、她已经看不到的由调用方先换
     * 一个 id（见 eventLost）。worker-stopped 的只写，不触发。写好了的（handed）带着最后一条的序号，读不到时没有
     */
    async workerEvents(
      conversationId: string,
      events: readonly WorkerEvent[],
    ): Promise<{
      outcome: 'handed' | 'refused' | 'unreachable' | 'waiting' | 'failed';
      seq?: number;
    }> {
      await openReady;
      return exclusive(async () => {
        if (await waiting(conversationId)) return { outcome: 'waiting' };
        const overview = await storage.overview(conversationId, { textChars: 0 });
        if (!overview || !(await accepts(conversationId))) return { outcome: 'refused' };
        if (!entrances.has(overview.platform)) return { outcome: 'unreachable' };
        const store = await storage.openConversation(conversationId);
        const tasks: DueTask[] = [];
        const seqs: Array<number | undefined> = [];
        for (const { id, type, text, ...task } of events) {
          let entry = await store.entry(id);
          if (!entry) {
            try {
              await (await open(conversationId)).append({ id, event: { type }, text });
            } catch (error) {
              logger.error(
                { conversationId, type, error: describeError(error) },
                'task.event_failed',
              );
              return { outcome: 'failed' };
            }
            entry = await store.entry(id);
          }
          seqs.push(entry?.seq);
          if (type !== 'worker-stopped') tasks.push({ id: --otherEventId, event: type, ...task });
        }
        await deliver(conversationId, tasks, seqs);
        const seq = seqs.at(-1);
        return { outcome: 'handed', ...(seq === undefined ? {} : { seq }) };
      });
    },

    /**
     * worker 的这条事件写过，但她下一次回复已经看不到了（停得久，会话一打开就补做切段，把它切进了上一段；或者清空过）。
     * 没写进去过的不算；会话不收了、平台没有入口的也不算（workerEvents 同样不写），不为它们打开会话。可能要等切段的
     * 摘要写完，所以不排进那一串
     */
    async eventLost(conversationId: string, messageId: string): Promise<boolean> {
      await openReady;
      if (!(await reachable(conversationId)) || !(await accepts(conversationId))) return false;
      const store = await storage.openConversation(conversationId);
      if (!(await store.entry(messageId))) return false;
      return !(await (await open(conversationId)).inContext(messageId));
    },

    reachable,

    /** 会话所在平台的前端还收不收这个会话的到点（拿不准时算收，见里面的 accepts） */
    accepts,

    /** 这个会话进行中的任务，按建立先后 */
    async list(conversationId: string | undefined): Promise<{ ok: true; tasks: Task[] } | Failure> {
      const rejected = await checkConversation(conversationId);
      if (rejected) return rejected;
      return { ok: true, tasks: await storage.listTasks({ conversationId, status: 'active' }) };
    },

    /**
     * 工具取消任务：ref 是洛璃填的编号（认法见 findTaskByRef）。只能取消这个会话进行中的任务（找的规矩
     * 同 findIn：这个会话里已经结束的照状态说，别的会话的、不存在的一律「任务不存在」）
     */
    cancelIn(
      conversationId: string | undefined,
      ref: string,
    ): Promise<{ ok: true; task: Task } | Failure> {
      return exclusive(async () => {
        const found = await findIn(conversationId, ref);
        if (!found.ok) return found;
        return { ok: true, task: await end(found.task, 'tool') };
      });
    },

    /**
     * 工具改任务：只能改这个会话进行中的任务（找的规矩同 cancelIn，见 findIn）。只给 action
     * 时只换「做什么」，下次到点不变；给了时间的任何一项时整个时间换成新的，照建任务的规则检查，
     * 下次到点从现在重新算。处理方式（mode）给了就换（reply 是去掉自行决定），只给它也算一次修改；
     * 没给时照旧，换时间（一次性和周期的互相转换也一样）时保留。谁让建的、来源消息、到点次数不变。
     * 改完定时器重排。监听任务另走 updateMonitor；定时任务和监听任务不能互相改
     */
    async update(input: UpdateTaskInput): Promise<Created | Failure> {
      // 先看一眼是哪种任务（改定时任务的检查都在那一串里重做一遍）
      const found = await findIn(input.conversationId, input.ref);
      if (found.ok && monitorOf(found.task)) return updateMonitor(input, found.task);
      return exclusive(async () => {
        const { conversationId } = input;
        const current = await findIn(conversationId, input.ref);
        if (!current.ok) return current;
        const { task } = current;
        if (input.monitor !== undefined || input.kind === 'monitor') {
          return fail(
            '此任务为定时任务，不能改为监听任务：需要监听时，取消此任务后另行创建监听任务',
          );
        }
        const action = input.action?.trim();
        const timed = scheduleKeys.some((key) => given(input[key]));
        const mode = given(input.mode) ? input.mode : undefined;
        if (!action && !timed && !mode) {
          return fail(
            '至少修改一项：填写新的 action、新的时间（kind 及其需要的参数），或者新的 mode',
          );
        }
        const changes: TaskChanges = {};
        if (action) {
          const long = actionTooLong(action);
          if (long) return long;
          changes.action = action;
        }
        if (timed) {
          if (input.kind === undefined) {
            return fail('修改时间须填写 kind：时间整体替换，kind 及其需要的参数都要填写');
          }
          const timing = scheduleFrom(
            { ...input, kind: input.kind, until: input.until ?? undefined },
            clock.now(),
          );
          if (!timing.ok) return timing;
          // 处理方式照旧，除非这次也给了
          changes.schedule = withMode(timing.schedule, mode ?? modeOf(task.schedule));
          changes.nextDueAt = timing.next.toISOString();
        } else if (mode && task.schedule.kind !== 'monitor') {
          // 只换处理方式：时间原样，下次到点不变
          changes.schedule = withMode(task.schedule, mode);
        }
        const updated = await storage.updateTask(task.id, changes);
        logUpdated(updated, changes, mode);
        rearm();
        return { ok: true, task: updated };
      });
    },

    /** 面板取消任务：任何会话的都行。没有这个任务、已经结束时说明是哪一种 */
    cancel(
      id: number,
    ): Promise<{ ok: true; task: Task } | { ok: false; reason: 'missing' | 'ended' }> {
      return exclusive(async () => {
        const task = await storage.getTask(id);
        if (!task) return { ok: false, reason: 'missing' };
        if (task.status !== 'active') return { ok: false, reason: 'ended' };
        return { ok: true, task: await end(task, 'panel') };
      });
    },

    /**
     * 能不能在这个会话里用任务（建、试跑监听）：不能时是给她看的原因（如 CLI 会话），能时 undefined
     */
    async allows(conversationId: string | undefined): Promise<string | undefined> {
      return (await checkConversation(conversationId))?.error;
    },

    /**
     * 查动态（read_feed）：ref 是洛璃填的编号（认法见 findTaskByRef）。这个会话的监听任务，进行中的、
     * 已经结束的都行；别的会话的、不存在的、认不出的一律「任务不存在」（同 cancelIn，不透露别的会话
     * 有什么），定时任务另有一句。结果的文字见 feedText。只读，不排进那一串
     */
    async readFeed(
      conversationId: string | undefined,
      ref: string,
      options: {
        limit?: number;
        before?: number;
        limits?: FeedLimits;
        dispatching?: boolean;
      } = {},
    ): Promise<{ ok: true; text: string } | Failure> {
      const task = conversationId === undefined ? undefined : await findTaskByRef(storage, ref);
      if (!task || task.conversationId !== conversationId) return fail('任务不存在');
      const monitor = monitorOf(task);
      if (!monitor) return fail('此任务为定时任务，没有保存的条目');
      return {
        ok: true,
        text: feedText(monitors?.feeds, { ref: formatRef(task.ref), monitor, ...options }),
      };
    },

    /** 监听任务的检查状态（上次检查、上次成功、是不是查不到）；不是监听任务、没在盯时没有 */
    monitorStatus(taskId: number): MonitorStatus | undefined {
      return engine?.status(taskId);
    },

    /**
     * 监听任务在任务列表里的样子（给面板）：描述、写成人话的一行、检查的状态；不是监听任务时没有。
     * 没在盯（已经结束了）时只有描述和那一行
     */
    monitorView(task: Task): TaskMonitor | undefined {
      const monitor = monitorOf(task);
      if (!monitor || task.schedule.kind !== 'monitor') return undefined;
      const titles = serviceTitles(monitors?.layer.services ?? []);
      const { match, ...status } = engine?.status(task.id) ?? {};
      const trigger = triggerOf(monitor);
      const rearm = monitor.rearm_minutes;
      return {
        description: task.schedule.monitor,
        line: monitorLine(monitor, titles),
        facts: monitorFactList(monitor, titles, monitorUntil(task)),
        trigger,
        ...status,
        ...(match && trigger === 'match'
          ? {
              match: {
                ...match,
                ...(rearm === undefined ? {} : { rearmMinutes: rearm }),
                text: matchStateText(match, rearm),
              },
            }
          : {}),
      };
    },

    /**
     * 开始：先按此刻的时区重算一遍周期任务（见 rezone；时区和上次运行时一样时什么都不改），再看一眼（处理停机期间
     * 错过的、正好到点的），再盯着最近的下次到点；监听的引擎对账、开始查
     */
    start(): void {
      if (started || stopped) return;
      started = true;
      // 停机时改了时区（设置文件、环境变量、系统时区）：周期任务的下次到点先按此刻的时区重算一遍（ADR-0034）
      void exclusive(() => rezone('startup'));
      void exclusive(tick);
      rearm();
      if (engine) {
        void exclusive(async () => {
          try {
            await engine.start(await storage.listTasks({ status: 'active' }));
          } catch (error) {
            logger.error({ error: describeError(error) }, 'monitor.start_failed');
          }
        });
      }
    },

    /**
     * 安装着的服务变了（ADR-0023）：监听的引擎把上次因为服务未安装查不到、现在装上了的来源马上查一次；recheck
     * 里的服务（这次换了凭据）因为上次失败正在等重试的来源也马上查一次。排进那一串；还没开始、已经退出时什么都
     * 不做
     */
    servicesChanged(recheck: readonly string[] = []): Promise<void> {
      if (!engine) return Promise.resolve();
      const running = engine;
      return exclusive(async () => running.servicesChanged(recheck));
    },

    /**
     * 核心服务的时区改了（ADR-0034；进程的时区已经换好）：见 rezone。排进那一串；已经退出时什么都不做
     */
    timeZoneChanged(): Promise<void> {
      return exclusive(() => rezone('changed'));
    },

    /** 退出：停掉定时器和监听的引擎（中止进行中的请求），等正在处理的做完。之后不再到点 */
    async stop(): Promise<void> {
      stopped = true;
      clearTimer();
      await engine?.stop();
      await settle();
    },

    /** 排着的都做完（测试用） */
    settled: settle,
  };

  /**
   * 按进程此刻的时区重算（ADR-0034）：进行中的周期任务（每天、工作日、每周、每月）的下次到点从现在起按此刻时区的钟点
   * 重算，晚于截止（截止是绝对的时刻，不动）时算已完成；改了的重排定时器。一次性任务的时刻、监听任务（按间隔的绝对
   * 时刻）不动。下次到点已经到了、还没处理的也不动：照常到点（下一次由到点的处理按此刻的时区算），所以和到点同时
   * 发生时不重复、不漏。周期任务存着的下次到点总是「某一刻之后的第一个钟点」，时区没变时重算出来的和存着的一样，
   * 什么都不改。reason：changed 是运行中改了时区，startup 是启动时（停机时可能改了时区）。在那一串里调；出错只记日志
   */
  async function rezone(reason: 'changed' | 'startup'): Promise<void> {
    if (stopped) return;
    const now = clock.now();
    let active: Task[];
    try {
      active = await storage.listTasks({ status: 'active' });
    } catch (error) {
      logger.error({ reason, error: describeError(error) }, 'task.rezone_failed');
      return;
    }
    let changed = false;
    for (const task of active) {
      const { kind } = task.schedule;
      if (kind === 'once' || kind === 'monitor' || task.nextDueAt === undefined) continue;
      if (Date.parse(task.nextDueAt) <= now.getTime()) continue;
      const next = nextDue(task.schedule, now);
      if (next?.toISOString() === task.nextDueAt) continue;
      try {
        await storage.updateTask(
          task.id,
          next
            ? { nextDueAt: next.toISOString() }
            : { status: 'done', nextDueAt: null, endedAt: now.toISOString() },
        );
        handled.delete(task.id);
        changed = true;
        logger.info(
          {
            taskId: task.id,
            conversationId: task.conversationId,
            reason,
            done: next === undefined,
          },
          'task.rezoned',
        );
      } catch (error) {
        logger.error(
          {
            taskId: task.id,
            conversationId: task.conversationId,
            reason,
            error: describeError(error),
          },
          'task.rezone_failed',
        );
      }
    }
    if (changed) rearm();
  }

  /**
   * 取消：状态改为已取消，记下结束时间，定时器重排。by 是谁取消的：工具、面板，或者定时器
   * （到点时会话的前端不收了，reason 写原因）
   */
  async function end(
    task: Task,
    by: 'tool' | 'panel' | 'timer' | `plugin:${string}`,
    reason?: 'not_accepted',
  ): Promise<Task> {
    const ended = await storage.updateTask(task.id, {
      status: 'cancelled',
      nextDueAt: null,
      endedAt: clock.now().toISOString(),
    });
    logger.info(
      {
        taskId: task.id,
        conversationId: task.conversationId,
        by,
        ...(reason === undefined ? {} : { reason }),
      },
      'task.cancelled',
    );
    engine?.unwatch(task.id);
    rearm();
    return ended;
  }

  /** 排着的都做完，监听正在查的也做完（查完的结果又会排进来，所以两边轮流等，直到都没有） */
  async function settle(): Promise<void> {
    for (;;) {
      const last = chain;
      await last;
      if (engine?.busy()) {
        await engine.settled();
        continue;
      }
      if (last === chain) return;
    }
  }

  /** 「做什么」：去掉首尾空白，不能是空的，不能太长 */
  function checkAction(raw: string): { ok: true; text: string } | Failure {
    const text = raw.trim();
    if (!text) return fail('action 不能为空：写明触发时要做什么');
    return actionTooLong(text) ?? { ok: true, text };
  }

  /**
   * 这个会话里进行中的这个任务（ref 的认法见 findTaskByRef）；不能用任务的会话、找不到时是说明。
   * 这个会话里已经结束的照状态说（「此任务已完成」「此任务已取消」）；别的会话的、不存在的一律
   * 「任务不存在」，不透露别的会话有什么
   */
  async function findIn(
    conversationId: string | undefined,
    ref: string,
  ): Promise<{ ok: true; task: Task } | Failure> {
    const rejected = await checkConversation(conversationId);
    if (rejected) return rejected;
    const task = await findTaskByRef(storage, ref);
    if (!task || task.conversationId !== conversationId) return fail('任务不存在');
    if (task.status === 'done') return fail('此任务已完成');
    if (task.status === 'cancelled') return fail('此任务已取消');
    return { ok: true, task };
  }

  /**
   * 改任务的日志：只记改了哪几样（和新时间的种类、这次给的处理方式），不记「做什么」、不记描述
   */
  function logUpdated(task: Task, changes: TaskChanges, mode?: TaskMode): void {
    logger.info(
      {
        taskId: task.id,
        conversationId: task.conversationId,
        changed: Object.keys(changes).filter((key) => key !== 'nextDueAt'),
        ...(changes.schedule ? { kind: changes.schedule.kind } : {}),
        ...(mode === undefined ? {} : { mode }),
      },
      'task.updated',
    );
  }

  /** 照描述真的查一次（建、改来源时）；没通过时是说明 */
  async function fetchFor(
    monitor: MonitorDescription,
    signal: AbortSignal | undefined,
    doing: string,
  ): Promise<Fetched | Failure> {
    const fetched = await fetchItems(monitors!.layer, sourceSpec(monitor), { signal });
    if (fetched.ok) return fetched;
    return fail(`${doing}：按描述实际执行了一次请求，未通过。${fetchFailureText(fetched)}`);
  }

  /**
   * 建监听任务（ADR-0014）：静态检查 → 查上限等 → 照描述真的查一次（和试跑同一套，查不通就不建）→
   * 存任务 → 让引擎开始盯。这次查到的条目存进动态，算已有的，不到点。请求在这一串外面发，
   * 进了这一串再查一次上限
   */
  async function createMonitor(input: CreateTaskInput): Promise<Created | Failure> {
    const rejected = await checkConversation(input.conversationId);
    if (rejected) return rejected;
    const conversationId = input.conversationId!;
    const source = sourceOf(input.triggers, input.requestedBy);
    if (!source.ok) return source;
    const action = checkAction(input.action);
    if (!action.ok) return action;
    if (!monitors || monitors.layer.services.length === 0) {
      return fail('当前没有已安装的服务，无法创建监听任务');
    }
    const extra = scheduleKeys.filter(
      (key) => key !== 'kind' && key !== 'until' && given(input[key]),
    );
    if (extra.length > 0) {
      return fail(
        `监听任务无需填写时间相关的参数（${extra.join('、')}）：监听间隔填在 monitor 的 interval_minutes 里`,
      );
    }
    if (given(input.mode)) return fail(modeOnMonitor);
    // 截止日期（ADR-0015）：写法、检查同周期任务的 until
    const until = given(input.until) ? untilFrom(input.until!, clock.now()) : undefined;
    if (until && !until.ok) return until;
    if (input.monitor === undefined) {
      return fail('kind 为 monitor 时须填写 monitor：监听任务的描述，写法见 read_docs 的 monitor');
    }
    const checked = checkMonitor(input.monitor, { services: monitors.layer, purpose: 'task' });
    if (!checked.ok)
      return fail(`描述有问题，请修改后重新创建：\n${problemList(checked.problems)}`);
    const full = async () =>
      (await storage.listTasks({ conversationId, status: 'active' })).length >= maxActive;
    if (await full()) return fail(tooManyTasks);
    const fetched = await fetchFor(checked.monitor, input.signal, '未创建');
    if (!fetched.ok) return fetched;
    return exclusive(async () => {
      if (await full()) return fail(tooManyTasks);
      const task = await storage.createTask({
        conversationId,
        action: action.text,
        schedule: {
          kind: 'monitor',
          monitor: checked.monitor,
          ...(until === undefined ? {} : { until: until.until }),
        },
        source: source.trigger,
        createdAt: clock.now().toISOString(),
      });
      engine!.watch(task, fetched);
      logger.info({ taskId: task.id, conversationId, kind: 'monitor' }, 'task.created');
      return {
        ok: true,
        task,
        ...snapshotOf(fetched, checked.monitor),
        warnings: fetched.warnings,
      };
    });
  }

  /**
   * 改监听任务：monitor 里只写要改的字段（null 是去掉），和原来的描述合起来再检查。换了来源（service、
   * endpoint、params、items，新条目的还有 key）、改了触发规则、条件成立的任务改了 where：照新的描述真的查
   * 一次，通过才生效；新条目的这次查到的只存不到点，条件成立的以这次的结果为起点、不到点（见
   * refetchNeeded）。只改别的、或只改 action：马上生效，不发请求，条件成立的状态不动。不能改成定时任务。
   * 截止日期（until，ADR-0015）：日期是设上或换掉，null 是去掉，不发请求、马上生效；没给时不变
   * （换来源也不变）。
   * 合并、检查都对着那一串里重新读到的任务做（同一步里两个修改不会互相盖掉）。要换来源时请求在外面发，
   * 外面照看到的样子先合一次；进了那一串重新合出来的来源和查过的不一样（期间别人改过来源）时不改
   */
  async function updateMonitor(input: UpdateTaskInput, peeked: Task): Promise<Created | Failure> {
    const timed = scheduleKeys.filter(
      (key) =>
        key !== 'until' && given(input[key]) && !(key === 'kind' && input.kind === 'monitor'),
    );
    if (timed.length > 0) {
      return fail(
        '此任务为监听任务，不能改为定时任务，也无需填写时间相关的参数（监听间隔填在 monitor 的 interval_minutes 里）；需要定时任务时，取消此任务后另行创建',
      );
    }
    if (given(input.mode)) return fail(modeOnMonitor);
    const action = input.action?.trim();
    const patch = input.monitor;
    const patched = patch !== undefined && Object.keys(patch).length > 0;
    // 新的截止时刻：value 为 undefined 是去掉；没给时 until 为 undefined（不改）
    let until: { value: string | undefined } | undefined;
    if (input.until === null) until = { value: undefined };
    else if (given(input.until)) {
      const parsed = untilFrom(input.until!, clock.now());
      if (!parsed.ok) return parsed;
      until = { value: parsed.until };
    }
    if (!action && !patched && !until) {
      return fail('至少修改一项：填写新的 action 或 until，或者在 monitor 里填写要修改的字段');
    }
    const long = action ? actionTooLong(action) : undefined;
    if (long) return long;
    if (patched && (!monitors || monitors.layer.services.length === 0)) {
      return fail('当前没有已安装的服务，无法修改监听任务的描述');
    }
    const check = (base: MonitorDescription) =>
      checkMonitor(mergeMonitor(base, patch!), { services: monitors!.layer, purpose: 'task' });
    // 外面先照看到的样子合一次：要重新查时在这一串外面查
    let fetched: (Fetched & { identity: string }) | undefined;
    if (patched) {
      const old = monitorOf(peeked)!;
      const draft = check(old);
      if (draft.ok && refetchNeeded(old, draft.monitor)) {
        const result = await fetchFor(draft.monitor, input.signal, '未修改');
        if (!result.ok) return result;
        fetched = { ...result, identity: sourceIdentity(sourceSpec(draft.monitor)) };
      }
    }
    return exclusive(async () => {
      const current = await findIn(input.conversationId, input.ref);
      if (!current.ok) return current;
      const old = monitorOf(current.task);
      if (!old) return fail('任务不存在');
      const changes: TaskChanges = {};
      if (action) changes.action = action;
      let refetched = false;
      let monitor = old;
      if (patched) {
        const checked = check(old);
        if (!checked.ok) return fail(`描述有问题，未修改：\n${problemList(checked.problems)}`);
        refetched = refetchNeeded(old, checked.monitor);
        if (refetched && fetched?.identity !== sourceIdentity(sourceSpec(checked.monitor))) {
          return fail('未修改：此任务刚被修改过，请重新修改一次');
        }
        monitor = checked.monitor;
      }
      if (patched || until) {
        // 改描述、换来源时截止日期不变；改了 until 时换成新的（去掉时没有）
        const end = until ? until.value : monitorUntil(current.task);
        changes.schedule = {
          kind: 'monitor',
          monitor,
          ...(end === undefined ? {} : { until: end }),
        };
      }
      const updated = await storage.updateTask(current.task.id, changes);
      if (refetched) engine?.watch(updated, fetched!);
      else engine?.changed(updated);
      logUpdated(updated, changes);
      return refetched
        ? {
            ok: true,
            task: updated,
            ...snapshotOf(fetched!, monitor),
            warnings: fetched!.warnings,
          }
        : { ok: true, task: updated };
    });
  }
}

/**
 * 改了描述以后要不要重新查一次（ADR-0015）：换了来源（service、endpoint、params、items，新条目的还有
 * key）、改了触发规则，或者条件成立的任务改了 where。新条目的任务改 where 马上生效，不用查
 */
function refetchNeeded(before: MonitorDescription, after: MonitorDescription): boolean {
  return (
    sourceIdentity(sourceSpec(after)) !== sourceIdentity(sourceSpec(before)) ||
    triggerOf(after) !== triggerOf(before) ||
    (triggerOf(after) === 'match' && JSON.stringify(after.where) !== JSON.stringify(before.where))
  );
}

/**
 * 重新查的那一次给结果用的：新条目的任务查到了几条（算已有的）；条件成立的任务取到几条、符合的条目
 */
function snapshotOf(
  fetched: Fetched,
  monitor: MonitorDescription,
): Pick<Created, 'existing' | 'condition'> {
  if (triggerOf(monitor) === 'new') return { existing: fetched.items.length };
  return {
    condition: {
      total: fetched.items.length,
      matched: fetched.items.flatMap(({ data }) => (matches(data, monitor.where) ? [data] : [])),
    },
  };
}

/** 原来的描述加上修改：写了的字段换掉，null 的去掉 */
function mergeMonitor(
  base: MonitorDescription,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [name, value] of Object.entries(patch)) {
    if (value === null) delete merged[name];
    else if (value !== undefined) merged[name] = value;
  }
  return merged;
}

/** 「做什么」超过 maxActionChars 个字时的说明（建、改任务都查） */
function actionTooLong(action: string): Failure | undefined {
  return [...action].length > maxActionChars
    ? fail(`action 最多 ${maxActionChars} 个字，请写成一句话`)
    : undefined;
}

/**
 * 给了：不是 undefined、null，也不是空字符串（模型常给可选参数填空字符串）。监听任务的 until 是 null
 * 时是去掉截止日期，另外认
 */
function given(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

export type TaskService = ReturnType<typeof createTaskService>;

/**
 * 洛璃在工具里填的任务编号（取消、修改任务，查看动态共用这一处，ADR-0019）：
 * 1. 先当新编号认（parseRef：带不带 `#`、大写小写、前后空白都认），认出来就按编号取；
 * 2. 认不出、或按编号没取到时，再当旧编号认（t7、7，见 parseOldTaskRef）：按整数 id 取，而且这个任务
 *    要有旧编号（换成随机编号之前就有的）；之后建的任务不认这种写法，当作不存在。
 * 取不到时 undefined。不管是哪个会话的、什么状态，由调用方再判断
 */
async function findTaskByRef(
  storage: Pick<Storage, 'getTask' | 'getTaskByRef'>,
  text: string,
): Promise<Task | undefined> {
  const ref = parseRef(text);
  const byRef = ref === undefined ? undefined : await storage.getTaskByRef(ref);
  if (byRef) return byRef;
  const id = parseOldTaskRef(text);
  const byId = id === undefined ? undefined : await storage.getTask(id);
  return byId?.oldRef === undefined ? undefined : byId;
}

/** 旧编号（换成随机编号之前的写法）：t7 或 7 → 7，不分大小写、前后空白不算；不对时 undefined */
function parseOldTaskRef(ref: string): number | undefined {
  const match = /^t?(\d{1,15})$/i.exec(ref.trim());
  return match ? Number(match[1]) : undefined;
}

/**
 * 别人填的任务编号写成给人看的样子（界面摘要用）：新编号是 #a3f9c2，旧编号是 t7；认不出（或不是字符串）时
 * 为 undefined
 */
function shownTaskRef(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  const ref = parseRef(text);
  if (ref !== undefined) return formatRef(ref);
  const id = parseOldTaskRef(text);
  return id === undefined ? undefined : `t${id}`;
}

/**
 * 她填的任务编号（还没有结果、出错时的界面摘要用）：认得出的整理成给人看的样子（见 shownTaskRef），认不出的
 * 照她填的字（去掉首尾空白）；是空的、不是字符串时为 undefined
 */
export function typedTaskRef(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined;
  return shownTaskRef(text) ?? (text.trim() || undefined);
}

/** 发言人：名字，有 uid 时加上 */
function personOf(author: Trigger['author']): string {
  return author.id === undefined ? author.name : `${author.name}（uid ${author.id}）`;
}

/**
 * 任务是谁让建的，接在「由」后面：人是 personOf，插件建的（ADR-0030）是「插件 {插件名} 」（后面带一个空格，
 * 接「于」「创建」时和拉丁字母的插件名隔开）
 */
export function creatorOf(task: Pick<Task, 'source' | 'plugin'>): string {
  return task.plugin === undefined ? personOf(task.source.author) : `插件 ${task.plugin} `;
}

/**
 * 谁让建的：触发这次回复的消息里挑一条。只有一个人时就是他最后那条；几个人一起触发时看 requestedBy
 * （uid，没有 uid 时写名字），没写或对不上时说明怎么写
 */
function sourceOf(
  triggers: readonly Trigger[],
  requestedBy: string | undefined,
): { ok: true; trigger: Trigger } | Failure {
  if (triggers.length === 0) {
    return fail('只能在有人要求时创建任务：本次回复由任务触发之类的事件引起，不是某个人发来的消息');
  }
  const people = peopleOf(triggers);
  if (people.size === 1) return { ok: true, trigger: triggers.at(-1)! };
  if (!requestedBy?.trim()) {
    return fail(
      `本次回复由多人的消息共同触发（${listOf(people)}），请用 requested_by 写明是谁要求创建的：填 <message> 里的 uid，没有 uid 时填名字`,
    );
  }
  const requested = requestedTriggers(triggers, requestedBy);
  return requested.ok ? { ok: true, trigger: requested.triggers.at(-1)! } : requested;
}

/** 认是不是同一个人：有 uid 按 uid，没有时按名字 */
export const personKey = ({ author }: Trigger) =>
  author.id === undefined ? `name:${author.name}` : `id:${author.id}`;

/** 触发这次回复的几个人，照第一次出现的先后 */
const peopleOf = (triggers: readonly Trigger[]) =>
  new Map(triggers.map((trigger) => [personKey(trigger), trigger.author]));

const listOf = (people: ReadonlyMap<string, Trigger['author']>) =>
  [...people.values()].map(personOf).join('、');

/**
 * 触发这次回复的消息里 requestedBy（uid，没有 uid 时写名字）那个人的几条。没写、触发的只有一个人时是全部；没有人触发
 * 时写了、对不上、对上不止一个人时说明
 */
export function requestedTriggers(
  triggers: readonly Trigger[],
  requestedBy: string | undefined,
): { ok: true; triggers: readonly Trigger[] } | Failure {
  const wanted = requestedBy?.trim();
  if (!wanted) return { ok: true, triggers };
  if (triggers.length === 0) {
    return fail('本次回复由任务触发之类的事件引起，不是某个人发来的消息，请勿填写 requested_by');
  }
  const people = peopleOf(triggers);
  if (people.size === 1) return { ok: true, triggers };
  const byId = triggers.filter(({ author }) => author.id === wanted);
  const matched = byId.length > 0 ? byId : triggers.filter(({ author }) => author.name === wanted);
  if (matched.length === 0) return fail(`requested_by 与本次触发的人不匹配：${listOf(people)}`);
  if (peopleOf(matched).size > 1) {
    return fail(`requested_by 匹配到不止一个人，请改填 uid：${listOf(people)}`);
  }
  return { ok: true, triggers: matched };
}

/** 句末的标点去掉，接在别的话里 */
function clause(text: string): string {
  return text.replace(/[。.！!？?；;，,\s]+$/u, '');
}

/**
 * 到点的事件：做什么、谁什么时候让建的、是一次性的还是周期的。处理方式是自行决定时多第二行，和监听
 * 「自行决定」的事件那一行相同（decideEventLine）
 */
function dueText(task: Task, now: Date): string {
  const kind =
    task.schedule.kind === 'once'
      ? '一次性任务'
      : `周期任务（${describeSchedule(task.schedule, now)}）`;
  const head = `任务触发：${clause(task.action)}。由${creatorOf(task)}于 ${formatShort(new Date(task.createdAt))} 创建，${kind}。`;
  return modeOf(task.schedule) === 'decide' ? `${head}\n${decideEventLine}` : head;
}

/**
 * 错过的事件：哪个任务、本该几点（周期的超时几次、最近一次），为什么（absent：那一刻还没连上 Telegram），之后怎样。
 * 给人看的说法一律叫「任务超时」，不说「错过了」（用户定的）
 */
function missedText(
  task: Task,
  {
    count,
    last,
    next,
    absent,
  }: { count: number; last: Date; next: Date | undefined; absent: boolean },
  now: Date,
): string {
  const action = clause(task.action);
  const reason = absent ? '当时未连接到 Telegram' : '当时核心服务未运行';
  if (task.schedule.kind === 'once') {
    return `任务超时：${action}（原定 ${formatShort(last)} 触发，${reason}）。此一次性任务已结束。`;
  }
  const times = count > 1 ? `超时 ${count} 次，最近一次` : '';
  const after = next ? `下次触发的时间是 ${formatDue(next)}。` : '已过截止日期，任务已结束。';
  return `任务超时：${action}（${describeSchedule(task.schedule, now)}；${times}原定 ${formatShort(last)} 触发，${reason}）。${after}`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
