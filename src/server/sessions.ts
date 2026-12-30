import {
  createConversation,
  decideRound,
  errorKind,
  type Captioner,
  type Conversation,
  type ConversationSettings,
  type FileStore,
  type Logger,
  type Message,
  type MessageChunk,
  type PromptSource,
  type RelatedMemory,
  type ReplyFormat,
  type ReplyOptions,
  type ReplyPreparation,
  type Storage,
  type ToolsSource,
  type Usage,
} from '../core/index.js';
import type { Bus } from './bus.js';
import type { LocationService } from './location/service.js';
import type { ConversationPlace } from './conversation-place.js';
import { endsWithMarker } from './monitors/rules.js';
import type { LiveTask } from './types.js';
import { within } from './within.js';

/** 建会话对象的参数，所有会话共用这一份 */
export type SessionOptions = {
  /**
   * 设置来源（ADR-0016）：核心在一次回复、一次摘要开始时取一份，分段的四项用到时现取。conversation 是会话在哪里，打开
   * 会话时查的，查不到时没有（见 createSessions 里的 placeOf）；摘要、估算上下文取的也带着它，工具定义才和回复的一致
   */
  settings: (conversation: ConversationPlace | undefined) => ConversationSettings;
  prompts: PromptSource;
  /**
   * 呈现历史里的工具调用用的工具（见核心 createConversation 的 tools）：可以是取值函数，插件运行中安装、卸载时
   * 给的是此刻的
   */
  tools?: ToolsSource;
  storage: Storage;
  fileStore: FileStore;
  logger: Logger;
  /**
   * 回复的排版说明（ADR-0020）：按会话所在的平台给出用哪一种，undefined 是不带。打开会话时查一次平台，
   * 之后核心在每次回复、每次摘要开始时经它取一次（见 createConversation 的 replyFormat）。不给时都不带。
   * 查平台出错时不带，会话照常打开（见 createSessions 里的 placeOf）
   */
  replyFormat?: (platform: string) => ReplyFormat | undefined;
  /** 插件的扩展点（ADR-0030）：回复前问插件，记了人发的消息、第一次打开会话时通知。不给时没有 */
  plugins?: SessionPlugins;
  /** 在后台执行的 worker（见 worker/service.ts）：不给时没有 */
  workers?: SessionWorkers;
  /**
   * 图片的描述的队列（核心的 captions.ts，所有会话共用一个）：各会话记下的图、工具结果里的图放进去；开关开着时各会话
   * 的请求里的图换成描述（核心的 caption-view.ts）。不给时不写描述
   */
  captions?: Pick<Captioner, 'enabled' | 'request' | 'lookup' | 'wait'>;
  /**
   * 群聊的记忆里和 owner 有关的几条（ADR-0042）：核心只在用合并后的那份记忆的会话里问（见 createConversation 的
   * relatedMemories）。不给时没有
   */
  relatedMemories?: () => Promise<readonly RelatedMemory[]>;
  /** 用户在哪（ADR-0041，见 location/service.ts）：哪些会话给由它定。不给时没有 */
  location?: Pick<LocationService, 'tail' | 'estimate'> | undefined;
  /** 总线：一次回复结束时发 reply:end，在旁听者（onReply）都收到 end 以后。不给时不发 */
  bus?: Pick<Bus, 'emit'>;
};

/**
 * 会话管理里回复的参数：核心的那些，加上 tasks（任务到点触发的回复：是哪几个任务）。tasks 不交给核心，
 * 只交给旁听者；核心只知道有没有（eventTriggered，由这里照 tasks 给）
 */
export type SessionReplyOptions = Omit<ReplyOptions, 'onHistoryRead' | 'eventTriggered'> & {
  tasks?: readonly LiveTask[];
  /** 这次回复结束时调用一次，在流结束之前（见 ReplyReach）。不要抛错 */
  onEnd?: (reach: ReplyReach | undefined) => void;
};

/**
 * 一次回复读到了哪里，据此看排着的触发还要不要回：历史里序号比 seq 小的，这次的请求里都有。没读历史就结束的没有。
 * - seq：这次回复自己的序号（没写进历史的空着）；
 * - said：正常做完、最后一步有文字、没有丢掉（自行决定的回了标记）。出错、被中止、最后一步一个字都没有的不算：调工具之前
 *   说的（如「我看看」），多半还没说到。只看她说没说，不管前端发没发出去。
 */
export type ReplyReach = { seq: number; said: boolean };

/** 这次回复是什么引起的：有人发的消息（含合并回复里夹着任务的）、任务（定时、监听，连同 worker 做完来说的）、插件写的事件 */
export type ReplyCause = 'message' | 'task' | 'plugin';

/** 这次回复是什么引起的（见 ReplyCause）：有人的触发算消息；只有任务时，全是插件写的事件算插件，否则算任务 */
function replyCause(
  tasks: readonly { event?: string }[] | undefined,
  triggers: readonly unknown[] | undefined,
): ReplyCause {
  if ((triggers?.length ?? 0) > 0 || !tasks || tasks.length === 0) return 'message';
  return tasks.every((task) => task.event === 'plugin') ? 'plugin' : 'task';
}

/**
 * 会话管理里插件的扩展点（ADR-0030，见 plugin-host/extensions.ts）。通知的两样不等、不抛错；beforeReply 不抛错
 */
export type SessionPlugins = {
  /** 回复前问插件：这一次去掉哪些工具、请求末尾加哪几块（核心在读完历史、发第一步之前调） */
  beforeReply(request: {
    conversationId: string;
    cause: ReplyCause;
    tools: readonly string[];
    abortSignal?: AbortSignal;
  }): Promise<ReplyPreparation>;
  /** 一条人发的消息记进会话以后（事件不算） */
  messageAdded(conversationId: string, message: Message): void;
  /** 会话在这次运行里第一次打开以后 */
  conversationOpened(conversationId: string): void;
};

/** 会话管理要问 worker 那一层的 */
export type SessionWorkers = {
  /**
   * 请求末尾说明此刻有哪些 worker 在后台执行的一块；这个会话没有、这一次不能分派（tools 里没有分派的工具）时没有。
   * tools 是这一次的工具，插件去掉的已经不在里面
   */
  tail(conversationId: string, tools: readonly string[]): string | undefined;
  /** 触发这次回复的 worker 事件说的那几个一共花了多少：算在这次回复头上（见 ReplyOptions.toolUsage） */
  usage(tasks: readonly LiveTask[] | undefined): Usage | undefined;
};

/** 会话管理给出的会话对象：reply 多收一个 tasks（见 SessionReplyOptions） */
export type SharedConversation = Omit<Conversation, 'reply'> & {
  reply(options?: SessionReplyOptions): ReadableStream<MessageChunk>;
};

/**
 * 旁听回复：每次回复开始时调用，返回的对象依次收到这次回复的每个段，结束时（读完、出错或被取消）
 * 收到 end（连同这次读到了哪里）。不想听这次回复时返回 undefined。抛错只记日志，不影响回复。
 * tasks：这次回复是任务到点触发的（见 SessionReplyOptions）
 */
export type ReplyListener = (reply: {
  conversationId: string;
  tasks?: readonly LiveTask[];
}) => ReplyWatcher | undefined;

export type ReplyWatcher = {
  chunk?(chunk: MessageChunk): void;
  end?(reach?: ReplyReach): void;
};

export type Sessions = ReturnType<typeof createSessions>;

/** 照收到的各段看这次回复算不算说了（见 ReplyReach 的 said）：返回到这一段为止的结论 */
function trackSaid(): (chunk: MessageChunk) => boolean {
  let texts = false;
  let failed = false;
  let finished = false;
  return (chunk) => {
    if (chunk.type === 'error' || chunk.type === 'abort') failed = true;
    // 只看最后一步，所以又开始一步、这一步重新生成时都重新算。去调没有的工具也一样：这次一个工具都没有时，回复就此结束
    else if (
      chunk.type === 'start-step' ||
      chunk.type === 'reset-step' ||
      chunk.type === 'tool-input-error'
    ) {
      texts = false;
    } else if (chunk.type === 'text-delta' && chunk.delta.trim() !== '') texts = true;
    else if (chunk.type === 'finish') finished = chunk.messageMetadata?.discarded !== true;
    return finished && texts && !failed;
  };
}

/** 退出时等进行中的回复，最多等这么久，之后中止 */
const defaultGraceMs = 10_000;

/** 退出时中止回复之后，每一段收尾最多等这么久（见 close） */
const defaultSettleMs = 1_000;

/** 一次进行中的回复 */
type ActiveReply = {
  /** 回复结束（核心的流读完、出错或被前端取消）时兑现 */
  done: Promise<void>;
  /** 退出时前端不读了：会话管理接手把核心的流读完 */
  takeOver(): Promise<void>;
};

/**
 * 会话管理：洛璃服务里所有会话对象都从这里取。同一个会话 id 在进程里只有一个会话对象
 * （并发打开也一样）。取到的是核心会话对象的一层包装：
 * - reply() 的流经过这里，旁听者（onReply）收到一份；会话管理记着进行中的回复，退出时等它们。
 *   平时前端读一段，会话管理才从核心读一段（背压照旧）。「自行决定」的回复（见 decideRound）
 *   把认标记的函数交给核心：回了约定的标记时核心不写入，finish 段带 discarded；
 * - close() 什么也不做：会话可能还有别的前端在用，由会话管理在退出时统一关闭。
 */
export function createSessions(options: SessionOptions) {
  const { storage, logger } = options;
  // 按会话 id；正在打开的也在这里，并发打开只建一个
  const opened = new Map<string, Promise<{ core: Conversation; shared: SharedConversation }>>();
  // 进行中的回复
  const replies = new Set<ActiveReply>();
  const listeners = new Set<ReplyListener>();
  // 宽限期过后中止还没完成的回复
  const stopping = new AbortController();
  let closing = false;

  /**
   * 会话在哪里（平台、平台里的会话 id），排版说明、她自己的那一份工具、给不给位置都按它定。查不到时（存储出错，或者
   * 查不到这个会话）记一行 sessions.platform_unknown（只有会话 id 和错误的类别，查不到会话时类别是 missing），照「别的平台」
   * 处理：不带排版说明，分派 worker 的说明里也不讲以文件交付，不给位置，会话照常打开：不该因为这几样让会话打不开。
   * 只在打开时查一次：这次运行里这个会话就一直不带，不再重查（出错本来就少见），重启以后再查
   */
  async function placeOf(conversationId: string): Promise<ConversationPlace | undefined> {
    let errorType: string;
    try {
      const overview = await storage.overview(conversationId, { textChars: 0 });
      if (overview) {
        const { platform, platformConversationId } = overview;
        return {
          platform,
          ...(platformConversationId === undefined ? {} : { platformConversationId }),
        };
      }
      errorType = 'missing';
    } catch (error) {
      errorType = errorKind(error);
    }
    logger.warn({ conversationId, errorType }, 'sessions.platform_unknown');
    return undefined;
  }

  /** 包一层：reply 经过会话管理，close 留给会话管理；压缩、清空、移除、上下文的占用、补图等原样交给核心 */
  function share(
    conversationId: string,
    core: Conversation,
    place: ConversationPlace | undefined,
  ): SharedConversation {
    return {
      append: async (input) => {
        const message = await core.append(input);
        if (!('event' in input)) options.plugins?.messageAdded(conversationId, message);
        return message;
      },
      fillImage: (fill) => core.fillImage(fill),
      fillStickerMotion: (fill) => core.fillStickerMotion(fill),
      reply: (replyOptions) => reply(conversationId, core, place, replyOptions),
      compact: (compactOptions) => core.compact(compactOptions),
      clear: (clearOptions) => core.clear(clearOptions),
      dismiss: (dismissOptions) => core.dismiss(dismissOptions),
      recordSent: (replyId, platformMessageIds) => core.recordSent(replyId, platformMessageIds),
      recordDeleted: (deleted) => core.recordDeleted(deleted),
      dismissDeleted: (dismissOptions) => core.dismissDeleted(dismissOptions),
      messages: () => core.messages(),
      inContext: (messageId) => core.inContext(messageId),
      contextUsage: () => core.contextUsage(),
      close: async () => {},
    };
  }

  function reply(
    conversationId: string,
    core: Conversation,
    place: ConversationPlace | undefined,
    { tasks, onEnd, ...replyOptions }: SessionReplyOptions = {},
  ): ReadableStream<MessageChunk> {
    if (closing) throw new Error('核心服务正在退出，不再开始新的回复');
    const { abortSignal } = replyOptions;
    const decide = decideRound(tasks, replyOptions.triggers);
    if (decide) {
      logger.info({ conversationId, tasks: tasks!.map(({ id }) => id) }, 'sessions.decide_reply');
    }
    const { plugins, workers, location } = options;
    const cause = replyCause(tasks, replyOptions.triggers);
    const toolUsage = workers?.usage(tasks);
    /** 回复前问插件（ADR-0030）；开始退出以后不问 */
    const askPlugins: ReplyOptions['prepare'] = plugins
      ? async ({ tools, abortSignal: signal }) =>
          closing
            ? undefined
            : plugins.beforeReply({
                conversationId,
                cause,
                tools,
                ...(signal ? { abortSignal: signal } : {}),
              })
      : replyOptions.prepare;
    let seq: number | undefined;
    let said = false;
    let replyId: string | undefined;
    const source = core.reply({
      ...replyOptions,
      ...(tasks && tasks.length > 0 ? { eventTriggered: true as const } : {}),
      onHistoryRead: (own) => (seq = own),
      ...(decide ? { discard: endsWithMarker } : {}),
      ...(toolUsage ? { toolUsage } : {}),
      ...(askPlugins || workers || location
        ? {
            // 末尾另加的几块，依次是：用户最近一次上报的位置，在后台执行的 worker，插件的
            prepare: async (context) => {
              const asked = await askPlugins?.(context);
              const removed = asked?.removeTools ?? [];
              const tools = context.tools.filter((name) => !removed.includes(name));
              const own = [
                place && location?.tail(place, tools),
                workers?.tail(conversationId, tools),
              ].filter((text) => text !== undefined);
              return own.length === 0
                ? asked
                : { ...asked, tail: [...own, ...(asked?.tail ?? [])] };
            },
          }
        : {}),
      abortSignal: abortSignal ? AbortSignal.any([abortSignal, stopping.signal]) : stopping.signal,
    });
    const watchers = watch(conversationId, tasks);
    const outcome = trackSaid();
    const hear = (chunk: MessageChunk) => {
      said = outcome(chunk);
      if (chunk.type === 'start' && chunk.messageId !== undefined) replyId = chunk.messageId;
      for (const watcher of watchers) safely(conversationId, () => watcher.chunk?.(chunk));
    };
    const reader = source.getReader();
    let wrapper!: ReadableStreamDefaultController<MessageChunk>;
    let wrapperClosed = false;
    const closeWrapper = (error?: unknown) => {
      if (wrapperClosed) return;
      wrapperClosed = true;
      try {
        if (error === undefined) wrapper.close();
        else wrapper.error(error);
      } catch {
        // 前端那边已经结束
      }
    };

    let finish!: () => void;
    let ended = false;
    let takenOver = false;
    const active: ActiveReply = {
      done: new Promise<void>((resolve) => (finish = resolve)),
      /**
       * 核心要等它的流被读到结尾，才会收尾、把回复写入历史（AI SDK 在流的 flush 里调 onEnd）。
       * 前端读了一部分就不读、也不取消时，退出会一直等下去，中止的回复也写不进去。这时由会话管理
       * 接手：把核心的流读完，段照样给旁听者，不再交给前端；读完后前端那边的流也结束
       */
      async takeOver() {
        if (ended || takenOver) return;
        takenOver = true;
        try {
          for (let result = await reader.read(); !result.done; result = await reader.read()) {
            hear(result.value);
          }
        } catch {
          // 核心的流出错：照样算结束
          said = false;
        }
        end();
        closeWrapper();
      },
    };
    replies.add(active);
    const end = () => {
      if (ended) return;
      ended = true;
      replies.delete(active);
      finish();
      const reach = seq === undefined ? undefined : { seq, said };
      safely(conversationId, () => onEnd?.(reach));
      for (const watcher of watchers) safely(conversationId, () => watcher.end?.(reach));
      options.bus?.emit('reply:end', {
        conversationId,
        ...(replyId === undefined ? {} : { replyId }),
        ...(reach === undefined ? {} : { reach }),
      });
    };

    return new ReadableStream<MessageChunk>({
      start(controller) {
        wrapper = controller;
      },
      async pull() {
        if (takenOver) return;
        let result: Awaited<ReturnType<typeof reader.read>>;
        try {
          result = await reader.read();
        } catch (error) {
          said = false;
          end();
          closeWrapper(error);
          return;
        }
        if (result.done) {
          end();
          closeWrapper();
          return;
        }
        hear(result.value);
        // 接手之前已经在读的这一段：给了旁听者，不再交给前端
        if (!takenOver && !wrapperClosed) wrapper.enqueue(result.value);
      },
      async cancel(reason) {
        wrapperClosed = true;
        try {
          await reader.cancel(reason);
        } finally {
          end();
        }
      },
    });
  }

  /** 这次回复的旁听者 */
  function watch(conversationId: string, tasks?: readonly LiveTask[]): ReplyWatcher[] {
    return [...listeners].flatMap((listener) => {
      let watcher: ReplyWatcher | undefined;
      safely(conversationId, () => {
        watcher = listener({ conversationId, ...(tasks && tasks.length > 0 ? { tasks } : {}) });
      });
      return watcher ? [watcher] : [];
    });
  }

  function safely(conversationId: string, run: () => void): void {
    try {
      run();
    } catch (error) {
      logger.error(
        {
          conversationId,
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
        },
        'sessions.listener_failed',
      );
    }
  }

  return {
    /**
     * 按会话 id 取会话对象：同一个 id 只打开一次，之后都返回同一个对象。会话必须已经在存储里。
     * checkIdleOnCreate 只在第一次打开时起作用（见 createConversation）。打开失败时不留下，下次再试。
     * 开始退出之后不再打开
     */
    open(
      conversationId: string,
      { checkIdleOnCreate = true }: { checkIdleOnCreate?: boolean } = {},
    ): Promise<SharedConversation> {
      if (closing) return Promise.reject(new Error('核心服务正在退出，不再打开会话'));
      let entry = opened.get(conversationId);
      if (!entry) {
        const created = (async () => {
          const store = await storage.openConversation(conversationId);
          const { replyFormat } = options;
          // 会话在哪里不会变，打开时查一次（见 placeOf），排版说明、她自己的那一份工具、位置都按它给
          const place = await placeOf(conversationId);
          const { location } = options;
          const common = {
            prompts: options.prompts,
            tools: options.tools,
            store,
            fileStore: options.fileStore,
            logger,
            conversationId,
            checkIdleOnCreate,
            ...(replyFormat && place ? { replyFormat: () => replyFormat(place.platform) } : {}),
            ...(options.captions ? { captions: options.captions } : {}),
            ...(options.relatedMemories ? { relatedMemories: options.relatedMemories } : {}),
          };
          const core = createConversation({
            ...common,
            settings: () => options.settings(place),
            ...(location && place
              ? { estimatedTail: (tools) => location.estimate(place, tools) }
              : {}),
          });
          logger.info({ conversationId }, 'sessions.open');
          options.plugins?.conversationOpened(conversationId);
          return { core, shared: share(conversationId, core, place) };
        })();
        created.catch(() => {
          if (opened.get(conversationId) === created) opened.delete(conversationId);
        });
        opened.set(conversationId, created);
        entry = created;
      }
      return entry.then(({ shared }) => shared);
    },

    /** 旁听之后开始的每次回复；返回取消旁听的函数 */
    onReply(listener: ReplyListener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 进行中的回复有几个 */
    get replying(): number {
      return replies.size;
    },

    /**
     * 退出：不再打开会话、不再开始回复。进行中的回复最多等 graceMs，仍没完成的中止；
     * 中止后再等 settleMs，让前端读到结尾。前端读了一部分就不读了的，会话管理接手把核心的流读完
     * （核心照常收尾，中止的回复照它的规则写入历史），再等最多 settleMs；核心自己也收不了尾的
     * 不再等。然后关闭各会话（中止进行中的摘要）。数据库由调用方之后关闭
     */
    async close(graceMs = defaultGraceMs, settleMs = defaultSettleMs): Promise<void> {
      closing = true;
      const settled = () => Promise.all([...replies].map((active) => active.done));
      await within(settled(), graceMs);
      const aborted = replies.size;
      stopping.abort();
      await within(settled(), settleMs);
      const takenOver = replies.size;
      for (const active of replies) void active.takeOver();
      await within(settled(), settleMs);
      const unfinished = replies.size;
      const entries = await Promise.allSettled(opened.values());
      const conversations = entries.flatMap((entry) =>
        entry.status === 'fulfilled' ? [entry.value.core] : [],
      );
      await Promise.all(conversations.map((conversation) => conversation.close()));
      opened.clear();
      logger.info(
        { conversations: conversations.length, aborted, takenOver, unfinished },
        'sessions.close',
      );
    },
  };
}
