import type {
  Conversation,
  ConversationEvent,
  Logger,
  MessageChunk,
  Storage,
  UnansweredEvent,
} from '../core/index.js';
import type { ReplyListener, ReplyReach } from './sessions.js';
import type { DueTask, TaskDue } from './tasks/due.js';
import { within } from './within.js';

// 会话事件的入口（ADR-0050）：把事件写进会话，照处理方式交给会话所在平台的前端，当作一次触发。任务、监听、worker、插件都经它；
// 只更新状态的变化不经这里。前端在这里登记，和用它的各处谁先谁后都行（ADR-0049）。
//
// 没来得及回复就退出了的，下次启动时再触发一次：要触发的事件和「还没回复」在主库的一个事务里写（见 Storage 的
// unansweredEvents），她回复了就划掉（见 replyListener），启动时还留着的就是没来得及的（见 start）。宁可漏一次也不说两次：她一开始
// 说、一开始调用工具就划掉，在那一段交给前端之前写进库；说到一半退出了的不再来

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
  /** 来处自己记着她说过没有（worker）：早就写过的也再触发一次；没来得及回复就退出了的由来处再来，这里不记 */
  own?: true;
  /** 没来得及回复就退出了的，最晚到什么时候（ISO）还再触发，过了的留在历史里。默认不限 */
  until?: string;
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

/** 还没回复的事件记下的：再触发时要用的 */
type Unanswered = { mode: Exclude<EventMode, 'record'>; about: EventAbout; until?: string };

/** 退出时等正在写的写完，最多等这么久 */
const settleLimitMs = 15_000;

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
  // 上次运行留下的、还没回复的。这次写的不在里面，它们当场就触发
  const left = storage.unansweredEvents();
  left.catch(() => {});
  // 其中还没再触发的，按会话分（见 start）
  const resumable = new Map<string, Set<string>>();
  // 正在再触发的，退出时等它们（等摘要的时候不在队里）
  const resuming = new Set<Promise<void>>();
  let closed = false;
  let gaveUp = false;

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

  /** 交给前端的样子 */
  function dueOf(event: ConversationEvent, { mode, about }: Unanswered): DueTask {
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
    if (closed) throw leaving();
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
      const { id, event, text, onWritten, own, until } = item;
      const triggers =
        item.mode === 'record'
          ? undefined
          : { mode: item.mode, about: item.about, ...(until === undefined ? {} : { until }) };
      let seq: number | undefined;
      let before: boolean;
      try {
        let entry = id === undefined ? undefined : await store.entry(id);
        before = entry !== undefined;
        if (!entry) {
          const conversation = await open(conversationId);
          if (gaveUp) throw leaving();
          const message = await conversation.append({
            event,
            text,
            ...(id === undefined ? {} : { id }),
            ...(triggers && !own ? { unanswered: JSON.stringify(triggers) } : {}),
          });
          entry = await store.entry(message.id);
        }
        seq = entry?.seq;
      } catch (error) {
        written.push({ error: describeError(error) });
        continue;
      }
      written.push(seq === undefined ? {} : { seq });
      await onWritten?.(before);
      if (!triggers || (before && !own)) continue;
      tasks.push(dueOf(event, triggers));
      seqs.push(seq);
    }
    if (tasks.length > 0) await deliver(conversationId, tasks, seqs);
    return {
      outcome: written.some((one) => !('error' in one)) ? 'delivered' : 'failed',
      events: written,
    };
  }

  /** 上次留下的，前端能叫到她了的再触发一次。各会话分别来，不互相等 */
  function resume(): void {
    for (const [conversationId, ids] of resumable) {
      const attempt = async () => {
        if ((await state(conversationId)) !== 'ready' || !resumable.delete(conversationId)) return;
        await again(conversationId, ids);
      };
      const resumed = attempt()
        .catch((error: unknown) =>
          logger.error({ conversationId, error: describeError(error) }, 'event.resume_failed'),
        )
        .finally(() => resuming.delete(resumed));
      resuming.add(resumed);
    }
  }

  /**
   * 一个会话里上次留下的合成一次触发。切到上一段去了的她看不到，照原样另写一条。停得久的这时补做切段，要等摘要写完，可能要几分钟，
   * 所以等的时候不排队：排着队等会拖住这个会话的其他事件，到点的任务又会拖住全部任务。
   * 等的时候开始退出了的，也要另写好、留到下次：进行中的回复看不到上一段里的，说完时却会照序号把它们划掉
   */
  async function again(conversationId: string, ids: ReadonlySet<string>): Promise<void> {
    if (closed) return;
    const [first] = await queued(conversationId, () => remaining(conversationId, ids));
    // 开始退出以后不再打开会话
    if (!first || closed) return;
    const conversation = await (await sessions).open(conversationId);
    await conversation.inContext(first.messageId);
    await queued(conversationId, async () => {
      const store = await storage.openConversation(conversationId);
      const tasks: DueTask[] = [];
      const seqs: Array<number | undefined> = [];
      // 等的时候她可能在别的回复里说过了，也可能清空过、又切了段，所以都现查
      for (const { messageId, seq, details } of await remaining(conversationId, ids)) {
        const message = (await store.get(messageId))!;
        const event = message.metadata!.event!;
        if (seq >= (await store.currentSegment()).startSeq && !message.metadata!.dismissed) {
          seqs.push(seq);
        } else {
          if (gaveUp) throw leaving();
          const text = message.parts
            .map((part) => (part.type === 'text' ? part.text : ''))
            .join('');
          const copy = await conversation.append({ event, text, unanswered: details });
          // 先写新的再划掉旧的：中间断电时两条都留着，下次合成一次触发
          await storage.dropUnanswered(messageId);
          seqs.push((await store.entry(copy.id))?.seq);
        }
        tasks.push(dueOf(event, JSON.parse(details) as Unanswered));
      }
      if (tasks.length === 0 || closed) return;
      logger.info({ conversationId, events: tasks.length }, 'event.resumed');
      await deliver(conversationId, tasks, seqs);
    });
  }

  /** 上次留下的里还要再触发的。不用再来的划掉：前端不收了、晚了、之后清空过（她看不到，也不该再提）。退出时到了上限的当作没有 */
  async function remaining(
    conversationId: string,
    ids: ReadonlySet<string>,
  ): Promise<UnansweredEvent[]> {
    if (gaveUp) return [];
    const accepted = await accepts(conversationId);
    const segments = await (await storage.openConversation(conversationId)).segments();
    const found: UnansweredEvent[] = [];
    for (const one of await storage.unansweredEvents()) {
      const { messageId, seq, details } = one;
      if (!ids.has(messageId)) continue;
      const { until } = JSON.parse(details) as Unanswered;
      const reason = !accepted
        ? 'not_accepted'
        : segments.some(({ startReason, startSeq }) => startReason === 'clear' && startSeq > seq)
          ? 'cleared'
          : until !== undefined && now().getTime() > Date.parse(until)
            ? 'late'
            : undefined;
      if (reason === undefined) {
        found.push(one);
        continue;
      }
      await storage.dropUnanswered(messageId);
      logger.info({ conversationId, messageId, reason }, 'event.resume_skipped');
    }
    return found;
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
      resume();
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

    /**
     * 上次没来得及回复就退出了的再触发一次；前端还没连上的等它连上，这次运行里没有前端的留着。占住端口以后才调：又起了一个、马上
     * 退出的，不能动正在运行的那个的
     */
    async start(): Promise<void> {
      try {
        for (const { conversationId, messageId } of await left) {
          const ids = resumable.get(conversationId) ?? new Set();
          resumable.set(conversationId, ids.add(messageId));
        }
      } catch (error) {
        logger.error({ error: describeError(error) }, 'event.resume_failed');
      }
      resume();
    },

    /**
     * 旁听每次回复：读到了的事件算回复了，划掉。事件引起的回复，她开始说、开始调用工具就算，没说成（出错、被中止、自行决定的不说）
     * 也算；别的回复说成了才算（见 ReplyReach）。只有还什么都没有就因为退出中止了的留着
     */
    replyListener: (({ conversationId, tasks }) => {
      let answered = false;
      const answer = ({ seq }: ReplyReach) => {
        if (answered) return;
        answered = true;
        // 存储在这一步里就写完，不等它：调用方紧接着把这一段交给前端
        storage.markAnswered(conversationId, seq).catch((error: unknown) => {
          // 结束时再试一次
          answered = false;
          logger.error({ conversationId, error: describeError(error) }, 'event.answer_failed');
        });
      };
      return {
        chunk(chunk, reach) {
          if (reach && (reach.said || (tasks && speaks(chunk)))) answer(reach);
        },
        end(reach) {
          if (reach && (reach.said || (tasks && !closed))) answer(reach);
        },
      };
    }) satisfies ReplyListener,

    /** 开始退出：不再写新的，正在写的接着写完。要在会话管理中止回复之前调 */
    close(): void {
      closed = true;
    },

    /** 退出时等正在写的写完，最多等 limitMs，到时还没写进去的不再写 */
    async settled(limitMs = settleLimitMs): Promise<void> {
      await within(Promise.all([...queues.values(), ...resuming]), limitMs);
      gaveUp = true;
    },
  };
}

const leaving = () => new Error('核心服务正在退出，不再写入事件');

/** 她开始说、开始调用工具的那几种段。还在思考的不算 */
function speaks({ type }: MessageChunk): boolean {
  return type === 'text-delta' || type === 'tool-input-start' || type === 'tool-input-available';
}

function describeError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
