import type { Message, MessageMetadata, ReplyTarget } from './message.js';
import type { ConversationStore, SeqRange, StoredMessage } from './storage/types.js';

// 移出上下文：把一条消息（一条用户消息、整个相册、助手的一整条回复）标成移除了的，之后发给模型的东西里都没有它。
// 数据不删，标记在那条消息自己的 metadata 里（dismissed）。
//
// 为了发给模型、为了估算而读历史的，都从这里读（readContext）：去掉移除了的消息；别的消息回复了移除的那条时，replyTo
// 只留下是谁、什么时候。被移除的那条可能不在读的这一段里（切了段以后才回复它的），所以要知道整个会话里移除了哪些平台
// 消息 id。

/** 移除的标记（MessageMetadata 的 dismissed） */
type DismissMark = NonNullable<MessageMetadata['dismissed']>;

/** 存下的整条消息（JSON）里，移除的标记开头的这一截：在库里按字面找移除了的消息用，找到的仍要逐条核对 */
export const dismissedMark = '"dismissed":{"at":';

/** 移除了的平台消息 id，和各是什么时候移除的（ISO） */
type Dismissals = ReadonlyMap<string, string>;

/**
 * 一条存下的消息在平台上的全部 id：它自己的，相册里每一条的，助手的回复发出的每一条的。以前存的相册只有第一条和有图的
 * 几条的，以前的回复没有
 */
export function platformIdsOf({ metadata }: Message): string[] {
  return [
    ...new Set([
      ...(metadata?.platformMessageId === undefined ? [] : [metadata.platformMessageId]),
      ...(metadata?.albumImages ?? []).map((image) => image.platformMessageId),
      ...(metadata?.albumMessageIds ?? []),
      ...(metadata?.sentMessageIds ?? []),
    ]),
  ];
}

/** 在平台上全部删掉了的（见 MessageMetadata 的 deletedMessageIds） */
function allDeleted(message: Message): boolean {
  const ids = platformIdsOf(message);
  const deleted = new Set(message.metadata?.deletedMessageIds);
  return ids.length > 0 && ids.every((id) => deleted.has(id));
}

/** messages 里移除了的那些的平台消息 id（没移除的不看） */
function dismissalsOf(messages: readonly Message[]): Map<string, string> {
  const dismissals = new Map<string, string>();
  for (const message of messages) {
    const at = message.metadata?.dismissed?.at;
    if (at === undefined) continue;
    for (const id of platformIdsOf(message)) dismissals.set(id, at);
  }
  return dismissals;
}

/** 整个会话里移除了的平台消息 id。要把会话扫一遍，不能每次回复都做 */
async function loadDismissals(
  store: Pick<ConversationStore, 'findContaining'>,
): Promise<Map<string, string>> {
  return dismissalsOf(await store.findContaining([dismissedMark]));
}

/**
 * 回复了移除的那条时，被回复的那一条留下的几项：是谁、什么时候、是哪一条。照留下的名单写：ReplyTarget 以后加了字段，
 * 不写进这里就不会带出去
 */
function withoutContent(target: ReplyTarget): ReplyTarget {
  const { name, uid, username, assistant, createdAt, external, platformMessageId } = target;
  return {
    name,
    ...(uid === undefined ? {} : { uid }),
    ...(username === undefined ? {} : { username }),
    ...(assistant === undefined ? {} : { assistant }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(external === undefined ? {} : { external }),
    ...(platformMessageId === undefined ? {} : { platformMessageId }),
  };
}

/**
 * 一条消息在上下文里的样子：移除了的为 undefined；回复了移除的那条的，去掉被回复的内容；别的原样返回（同一个对象）。
 * 给了 until（ISO）时照那一刻的样子：在它之后才移除的，当作还在
 */
function seen(message: Message, dismissals: Dismissals, until?: string): Message | undefined {
  const gone = (at: string | undefined) => at !== undefined && (until === undefined || at <= until);
  const { metadata } = message;
  if (gone(metadata?.dismissed?.at)) return undefined;
  const target = metadata?.replyTo;
  if (!target || target.external || target.platformMessageId === undefined) return message;
  if (!gone(dismissals.get(target.platformMessageId))) return message;
  return { ...message, metadata: { ...metadata!, replyTo: withoutContent(target) } };
}

/**
 * 几条消息在上下文里的样子（去掉移除了的，见 seen）。messages 要包括会话里全部移除了的（用 dismissedMark 一起找出来
 * 的），不然认不出回复的是不是移除的那条。给不读当前段、在整个会话里找消息的用（再看原图的工具）
 */
export function seenMessages(messages: readonly Message[]): Message[] {
  const dismissals = dismissalsOf(messages);
  return messages.flatMap((message) => seen(message, dismissals) ?? []);
}

/** 最近一次报了输入的回复，和它那时的上下文（见 ContextHistory 的 measured） */
export type MeasuredReply = {
  reply: Message;
  /** 它最后一步的实际输入（metadata 的 contextTokens） */
  tokens: number;
  /** 它那时看得见的、排在它前面的消息：它开始以后才移除的还在，回复它们的也带着内容 */
  before: Message[];
  /** 此刻看得见的、排在它后面的消息 */
  after: Message[];
};

/** 读出来的一段历史 */
export type ContextHistory = {
  /** 看得见的消息连同序号，按序号升序 */
  entries: Array<{ seq: number; message: Message }>;
  /** 同上，只有消息 */
  messages: Message[];
  /**
   * 最近一条助手的回复之后看得见的消息；没有回复时是全部。那条回复自己移除了也从它算起：它之前的图片已经被接受过，
   * 不因为移除了它又变得可疑（见 suspectImages）
   */
  sinceReply: Message[];
  /**
   * 最近一条带 contextTokens 的回复（自己移除了的也算：它的输入是真的）；没有时为 undefined。估算上下文的比例是「那次
   * 的实际输入 ÷ 那次的字数」，那次的字数要照那时的样子数
   */
  measured: MeasuredReply | undefined;
  /** 每一条带 contextTokens 的回复（移除了的也算）：什么时候开始的、它的 contextTokens，照先后 */
  inputs: Array<{ createdAt: string; tokens: number }>;
};

/**
 * 读一段历史在上下文里的样子。核心里为了发给模型、为了估算而读历史的都从这里读，不直接读存储，移除了的才不会漏出去。
 * dismissals 给出整个会话里移除了的平台消息 id，要用到时才取（这一段里有回复别的消息的才要）；不给时现查一遍
 */
export async function readContext(
  store: Pick<ConversationStore, 'entries' | 'findContaining'>,
  range?: SeqRange,
  dismissals: () => Promise<Dismissals> = () => loadDismissals(store),
): Promise<ContextHistory> {
  const stored = await store.entries(range);
  const replies = stored.some(
    ({ message }) => message.metadata?.replyTo?.platformMessageId !== undefined,
  );
  const gone: Dismissals = replies ? await dismissals() : new Map();
  const seenIn = (part: typeof stored, until?: string) =>
    part.flatMap(({ seq, message }) => {
      const shown = seen(message, gone, until);
      return shown ? [{ seq, message: shown }] : [];
    });
  const messagesIn = (part: typeof stored, until?: string) =>
    seenIn(part, until).map(({ message }) => message);

  const entries = seenIn(stored);
  const lastReply = stored.findLastIndex(({ message }) => message.role === 'assistant');
  const measuredAt = stored.findLastIndex(
    ({ message }) =>
      message.role === 'assistant' && typeof message.metadata?.contextTokens === 'number',
  );
  const reply = stored[measuredAt]?.message;
  return {
    entries,
    messages: entries.map(({ message }) => message),
    sinceReply: messagesIn(stored.slice(lastReply + 1)),
    measured: reply && {
      reply,
      tokens: reply.metadata!.contextTokens!,
      // 移除和回复互斥（见 segments.ts）：在这次回复开始之前移除的，时间不会比它晚
      before: messagesIn(stored.slice(0, measuredAt), reply.metadata!.createdAt),
      after: messagesIn(stored.slice(measuredAt + 1)),
    },
    inputs: stored.flatMap(({ message: { role, metadata } }) =>
      role === 'assistant' && metadata?.contextTokens !== undefined
        ? [{ createdAt: metadata.createdAt, tokens: metadata.contextTokens }]
        : [],
    ),
  };
}

/** 一条消息在平台上删掉了哪几条 */
export type DeletedMessage = { messageId: string; platformMessageIds: readonly string[] };

/** 一个会话的上下文：读历史，认消息、标成移除了的，记下助手的回复发出了哪几条平台消息 */
export type ContextReader = {
  /** 见 readContext */
  read(range?: SeqRange): Promise<ContextHistory>;
  /** 这个平台消息 id 的那条移除了没有 */
  isDismissed(platformMessageId: string): Promise<boolean>;
  /** 按平台消息 id 找一条存下的消息（见 platformIdsOf，哪一个 id 对上都算）；会话里没有时为 undefined */
  find(platformMessageId: string): Promise<StoredMessage | undefined>;
  /** 把一条消息标成移除了的，别的一样不动 */
  dismiss(messageId: string, mark: DismissMark): Promise<void>;
  /** 见 Conversation.recordSent */
  recordSent(replyId: string, platformMessageIds: readonly string[]): Promise<void>;
  /** 见 Conversation.recordDeleted */
  recordDeleted(deleted: readonly DeletedMessage[]): Promise<void>;
  /** 这几条里在平台上全部删掉了、还没有移除的（id），不管在哪一段 */
  deletedAmong(messageIds: readonly string[]): Promise<string[]>;
};

/**
 * 移除了哪些平台消息 id，第一次用到时从库里查一遍，之后记在内存里：移除、补记都经过这里，进程里一个会话只有一个会话
 * 对象，所以和库里总是一致的
 */
export function createContextReader(
  store: Pick<
    ConversationStore,
    'entries' | 'findContaining' | 'findByPlatformMessageId' | 'entry' | 'update'
  >,
): ContextReader {
  let loaded: Promise<Map<string, string>> | undefined;
  function dismissals(): Promise<Map<string, string>> {
    if (!loaded) {
      const loading = loadDismissals(store);
      loaded = loading;
      // 没查成的不留着，下次用到时再查
      loading.catch(() => {
        if (loaded === loading) loaded = undefined;
      });
    }
    return loaded;
  }

  return {
    read: (range) => readContext(store, range, dismissals),

    isDismissed: async (platformMessageId) => (await dismissals()).has(platformMessageId),

    async find(platformMessageId) {
      // 多数是用户消息自己的 id，有索引；相册的其余几条、助手发出的只在 JSON 里，按字面找出来再逐条核对
      const message =
        (await store.findByPlatformMessageId(platformMessageId)) ??
        (await store.findContaining([JSON.stringify(platformMessageId)])).find((candidate) =>
          platformIdsOf(candidate).includes(platformMessageId),
        );
      return message && store.entry(message.id);
    },

    async dismiss(messageId, mark) {
      const gone = await dismissals();
      const dismissed = await store.update(messageId, (message) => ({
        ...message,
        metadata: { ...message.metadata!, dismissed: mark },
      }));
      if (!dismissed) throw new Error(`消息 ${messageId} 不存在`);
      for (const id of platformIdsOf(dismissed)) gone.set(id, mark.at);
    },

    async recordSent(replyId, platformMessageIds) {
      const recorded = await store.update(replyId, (message) => {
        if (message.role !== 'assistant') return undefined;
        const before = message.metadata?.sentMessageIds ?? [];
        const sentMessageIds = [...new Set([...before, ...platformMessageIds])];
        if (sentMessageIds.length === before.length) return undefined;
        return { ...message, metadata: { ...message.metadata!, sentMessageIds } };
      });
      // 前几条的 id 先记下、回复已经移除了，后几条的才补上：它们也算移除了的
      const at = recorded?.metadata?.dismissed?.at;
      if (at === undefined) return;
      const gone = await dismissals();
      for (const id of platformMessageIds) gone.set(id, at);
    },

    async recordDeleted(deleted) {
      for (const { messageId, platformMessageIds } of deleted) {
        await store.update(messageId, (message) => {
          const before = message.metadata?.deletedMessageIds ?? [];
          const deletedMessageIds = [...new Set([...before, ...platformMessageIds])];
          if (deletedMessageIds.length === before.length) return undefined;
          return { ...message, metadata: { ...message.metadata!, deletedMessageIds } };
        });
      }
    },

    async deletedAmong(messageIds) {
      const found: string[] = [];
      for (const messageId of messageIds) {
        const message = (await store.entry(messageId))?.message;
        if (message && !message.metadata?.dismissed && allDeleted(message)) found.push(messageId);
      }
      return found;
    },
  };
}
