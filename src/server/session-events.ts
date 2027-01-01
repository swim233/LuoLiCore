import type { Conversation, ConversationEvent, Logger, Storage } from '../core/index.js';
import type { DueTask, TaskDue } from './tasks/due.js';

// 会话事件的入口（ADR-0050）：把事件写进会话，照处理方式交给会话所在平台的前端，当作一次触发。任务、监听、worker、插件都经它；
// 只更新状态的变化不经这里。前端在这里登记，和用它的各处谁先谁后都行（ADR-0049）

/**
 * 一个平台的前端给出的入口。两个函数都要马上返回，不等合并、不等回复；出错只记日志
 * - deliver：交给前端当作一次触发；
 * - accepts：这个会话现在还收不收事件（如 Telegram 的群已经被移出白名单就不收）。每次写事件之前先问，不收的不写、不触发。前端
 *   正在退出不算不收。这里不认识白名单，由前端回答
 */
export type Entrance = {
  deliver(due: TaskDue): void | Promise<void>;
  accepts(conversationId: string): boolean | Promise<boolean>;
};

/** 写进会话以后怎么办（ADR-0014）：仅记录、自行决定、触发回复 */
export type EventMode = 'record' | 'decide' | 'reply';

/** 要写的一条事件 */
export type SessionEvent = {
  /** 事件的消息 id，默认现生成。给了的只写一遍：历史里已经有这一条时不再写、不再触发，照写好了算（同一件事重试时用同一个） */
  id?: string;
  event: ConversationEvent;
  text: string;
  /** 写进去以后、触发之前做的事（任务往下走、推进游标）；早就写过的也做，这时 again 为 true。不能抛错 */
  onWritten?: (again: boolean) => void | Promise<void>;
  /** 来处自己记着她说过没有（worker）：早就写过的也再触发一次 */
  own?: true;
} & (
  { mode: 'record'; about?: EventAbout } | { mode: Exclude<EventMode, 'record'>; about: EventAbout }
);

/** 触发时给前端的几项（「此刻」标出是什么事、回复引用哪一条），说明见 DueTask */
export type EventAbout = Pick<DueTask, 'ref' | 'action' | 'platformMessageId'>;

/**
 * 写得怎么样。
 * - delivered：至少写进去了一条，要触发的已经触发；failed：一条都没写进去；
 * - refused：没有这个会话，或者前端不收它了；unreachable：这次运行里会话的平台没有前端（没启动的 Telegram、CLI 会话），触发不了；waiting：
 *   前端还没连上。这三种什么都没写。都是仅记录的事件不用触发，不会是后两种
 */
export type Posted = {
  outcome: 'delivered' | 'failed' | 'refused' | 'unreachable' | 'waiting';
  /** 照给的先后，每一条写进去没有：写进去的是序号（读不到时没有），没写进去的是原因。什么都没写的几种是空的 */
  events: ReadonlyArray<{ seq?: number } | { error: string }>;
};

export type SessionEvents = ReturnType<typeof createSessionEvents>;

export function createSessionEvents({
  storage,
  sessions,
  logger,
  now = () => new Date(),
}: {
  storage: Storage;
  /** 会话管理在插件装好以后才建（ADR-0030），写事件的等到那时 */
  sessions: Promise<{
    open(conversationId: string): Promise<Pick<Conversation, 'append' | 'inContext'>>;
  }>;
  logger: Logger;
  now?: () => Date;
}) {
  const entrances = new Map<string, Entrance>();
  // 会有前端、还没登记的平台（见 expect），从什么时候起等；登记了的，等的是哪一段
  const expected = new Map<string, Date>();
  const absences = new Map<string, { from: Date; to: Date }>();
  const listeners = new Set<() => void>();
  // 查过的会话是哪个平台的（不会变）
  const platforms = new Map<string, string>();
  // 各会话正在写的，后面的排着
  const queues = new Map<string, Promise<unknown>>();
  // 不是任务的事件（插件写的、worker 的）交给前端时的 id：从 -1 往下数，这次运行里不重复（任务的 id 都是正的）
  let otherId = 0;

  async function platformOf(conversationId: string): Promise<string | undefined> {
    const known = platforms.get(conversationId);
    if (known !== undefined) return known;
    const platform = (await storage.overview(conversationId, { textChars: 0 }))?.platform;
    if (platform !== undefined) platforms.set(conversationId, platform);
    return platform;
  }

  /** 会话的平台有没有前端：ready 有；waiting 会有、还没连上；unreachable 这次运行里没有。读不到会话时抛错 */
  async function state(conversationId: string): Promise<'ready' | 'waiting' | 'unreachable'> {
    const platform = await platformOf(conversationId);
    if (platform === undefined) return 'unreachable';
    if (expected.has(platform)) return 'waiting';
    return entrances.has(platform) ? 'ready' : 'unreachable';
  }

  /** 这时能不能叫她说话。读不到会话时当作不能，记一行日志 */
  async function reachable(conversationId: string): Promise<boolean> {
    try {
      return (await state(conversationId)) === 'ready';
    } catch (error) {
      logger.error({ conversationId, error: describeError(error) }, 'task.reachable_failed');
      return false;
    }
  }

  /** 前端还收不收这个会话的事件。平台没有前端的、问不了的（读不到会话、前端出错）都算收，后一种记一行日志 */
  async function accepts(conversationId: string): Promise<boolean> {
    try {
      const platform = await platformOf(conversationId);
      const entrance = platform === undefined ? undefined : entrances.get(platform);
      return entrance === undefined || (await entrance.accepts(conversationId));
    } catch (error) {
      logger.error({ conversationId, error: describeError(error) }, 'task.accepts_failed');
      return true;
    }
  }

  /** 同一个会话的一件做完再做下一件，别的会话不等 */
  function queued<T>(conversationId: string, run: () => Promise<T>): Promise<T> {
    const result = (queues.get(conversationId) ?? Promise.resolve()).then(run);
    const settled = result
      .catch(() => {})
      .then(() => {
        if (queues.get(conversationId) === settled) queues.delete(conversationId);
      });
    queues.set(conversationId, settled);
    return result;
  }

  /** 交给前端当作一次触发，出错只记日志。seqs 是这几条事件的序号 */
  async function deliver(
    conversationId: string,
    tasks: DueTask[],
    seqs: ReadonlyArray<number | undefined>,
  ): Promise<void> {
    const fromSeq = seqs.find((seq) => seq !== undefined);
    const toSeq = seqs.length > 1 ? seqs.at(-1) : undefined;
    const platform = await platformOf(conversationId);
    try {
      await entrances.get(platform!)?.deliver({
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

  /** 交给前端的样子；仅记录的没有 */
  function dueOf({ event, mode, about }: SessionEvent): DueTask | undefined {
    if (mode === 'record') return undefined;
    return {
      id: 'taskId' in event ? event.taskId : --otherId,
      ...about,
      // 定时任务到点的不标：前端照没有标的认它
      ...(event.type === 'task' ? {} : { event: event.type as NonNullable<DueTask['event']> }),
      ...(event.type === 'plugin' ? { plugin: event.plugin } : {}),
      ...(mode === 'decide' ? { decide: true } : {}),
    };
  }

  async function write(conversationId: string, events: readonly SessionEvent[]): Promise<Posted> {
    if ((await platformOf(conversationId)) === undefined) return { outcome: 'refused', events: [] };
    if (events.some(({ mode }) => mode !== 'record')) {
      const connection = await state(conversationId);
      if (connection !== 'ready') return { outcome: connection, events: [] };
    }
    if (!(await accepts(conversationId))) return { outcome: 'refused', events: [] };
    const { open } = await sessions;
    const store = await storage.openConversation(conversationId);
    const written: Array<Posted['events'][number]> = [];
    const tasks: DueTask[] = [];
    const seqs: Array<number | undefined> = [];
    for (const item of events) {
      const { id, event, text, onWritten } = item;
      let seq: number | undefined;
      let before: boolean;
      try {
        let entry = id === undefined ? undefined : await store.entry(id);
        before = entry !== undefined;
        if (!entry) {
          const conversation = await open(conversationId);
          const input = { event, text, ...(id === undefined ? {} : { id }) };
          entry = await store.entry((await conversation.append(input)).id);
        }
        seq = entry?.seq;
      } catch (error) {
        written.push({ error: describeError(error) });
        continue;
      }
      written.push(seq === undefined ? {} : { seq });
      await onWritten?.(before);
      const task = before && !item.own ? undefined : dueOf(item);
      if (!task) continue;
      tasks.push(task);
      seqs.push(seq);
    }
    if (tasks.length > 0) await deliver(conversationId, tasks, seqs);
    return {
      outcome: written.some((one) => !('error' in one)) ? 'delivered' : 'failed',
      events: written,
    };
  }

  return {
    /**
     * 登记一个平台的前端（网页会话的在服务里登记，Telegram 的在它连上时登记），返回撤掉的函数，只撤这一份。同一个平台已经登记时
     * 抛错。说过会有的（见 expect）登记以后告诉 onReady 的各处
     */
    register(platform: string, entrance: Entrance): () => void {
      if (entrances.has(platform)) {
        throw new Error(`${platform} 平台的到点入口已登记，不可重复登记`);
      }
      entrances.set(platform, entrance);
      const from = expected.get(platform);
      if (from) {
        expected.delete(platform);
        absences.set(platform, { from, to: now() });
        for (const listener of listeners) listener();
      }
      return () => {
        if (entrances.get(platform) === entrance) entrances.delete(platform);
      };
    },

    /** 这个平台会有前端，只是要晚一点才登记（Telegram 连上以后）。在那之前要触发的都不写，写的结果是 waiting，由调用方留着 */
    expect(platform: string): void {
      expected.set(platform, now());
    },

    /** 说过会有的平台登记好了时调，留着的这时再来。返回不再听的函数 */
    onReady(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 还有没有在等的平台 */
    expecting: () => expected.size > 0,

    /** 那一刻核心服务在运行，只是会话的平台还没连上 */
    async absentAt(conversationId: string, at: Date): Promise<boolean> {
      if (absences.size === 0) return false;
      const absence = absences.get((await platformOf(conversationId)) ?? '');
      return absence !== undefined && at >= absence.from && at <= absence.to;
    },

    state,
    reachable,
    accepts,

    /**
     * 把几条事件写进一个会话，合成一次触发。同一个会话的排着一个一个来；先问前端收不收，再照先后一条一条写，一条没写进去不影响
     * 别的，最后把写进去的、要触发的合在一起交给前端。不抛错
     */
    async post(conversationId: string, events: readonly SessionEvent[]): Promise<Posted> {
      // 会话管理还没建好时在外面等：插件装的时候就会写
      await sessions;
      return queued(conversationId, () => write(conversationId, events)).catch(
        (error: unknown): Posted => ({
          outcome: 'failed',
          events: events.map(() => ({ error: describeError(error) })),
        }),
      );
    },

    /**
     * 这条事件写过，但她下一次回复已经看不到了（停得久，会话一打开就补做切段，把它切进了上一段；或者清空过）。没写进去过的不算；
     * 会话不收了、这时叫不到她的也不算（post 同样不写），不为它们打开会话。可能要等切段的摘要写完，所以不排队
     */
    async lost(conversationId: string, messageId: string): Promise<boolean> {
      const { open } = await sessions;
      if (!(await reachable(conversationId)) || !(await accepts(conversationId))) return false;
      const store = await storage.openConversation(conversationId);
      if (!(await store.entry(messageId))) return false;
      return !(await (await open(conversationId)).inContext(messageId));
    },
  };
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
