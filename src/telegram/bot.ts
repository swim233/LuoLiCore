import {
  ConversationBusyError,
  decideRound,
  DuplicateMessageError,
  editMessage,
  failureNotice,
  sumUsage,
  type Author,
  type ClearOutcome,
  type ClearResult,
  type CompactOutcome,
  type CompactResult,
  type ContextUsage,
  type Conversation,
  type DeletedMessage,
  type DismissOutcome,
  type FailureNotice,
  type Logger,
  type Message,
  type MessageChunk,
  type ReplyOptions,
  type Storage,
  type Trigger,
} from '../core/index.js';
import type { InFlight } from './arrivals.js';
import { avatarReports, type AvatarReport } from './avatars.js';
import {
  commandDeniedText,
  ownerCommandsInGroups,
  parseCommand,
  parsePluginCommand,
  type PluginCommandMessage,
  type TelegramCommand,
} from './command.js';
import type { TelegramSettings } from './config.js';
import {
  editedText,
  editedWithoutImages,
  stickerOf,
  toAppendInput,
  type ReceivedInput,
} from './content.js';
import {
  FileSendError,
  fileMethod,
  uploadAction,
  type ChatAction,
  type FileSendFailure,
  type TelegramUpload,
} from './files.js';
import { contextNoticePlain, contextNoticeRich, type ContextNotice } from './context-notice.js';
import { emptyUsage, usageNoticePlain, usageNoticeRich } from './usage-notice.js';
import { describeFailure } from './failure.js';
import { plainWithFooter, usageFooter, type MessageEntity } from './footer.js';
import {
  defaultTiming,
  type Download,
  type DownloadHealth,
  type DownloadTiming,
} from './images.js';
import type { LateImages } from './late-images.js';
import { markdownBlocks } from './markdown.js';
import {
  conversationTitle,
  isAllowed,
  isAllowedChat,
  repliedMessageId,
  senderOf,
  type TelegramRaw,
} from './message.js';
import { replyFailureText } from './reply-failure.js';
import { richMessage, RichMessageError, type InputRichMessage } from './rich.js';
import { splitMessage, splitRich, telegramMessageLimit, type RichPiece } from './split.js';
import { isTriggered, type BotIdentity } from './trigger.js';

/** 往哪个聊天发：论坛群里回到触发消息所在的话题 */
export type ChatTarget = { chatId: number; messageThreadId?: number };

/** 发往 Telegram 的几种操作；由 Chat SDK 的适配器实现，测试里可以换成假的 */
export type Sender = {
  /** 显示「正在输入」，Telegram 几秒后自动消失 */
  typing(target: ChatTarget): Promise<void>;
  /**
   * 发一条纯文本的普通消息；replyTo 为被引用消息的 id。被引用的消息不在了（删了、id 不对）时
   * 照样发出，只是不带引用（适配器带上 allow_sending_without_reply）。
   * entities 是文字里的格式标记（尾部的斜体；压缩、清空提示里的加粗、行内代码、斜体），offset、length
   * 对着 text 原样算；有它时文字要原样发出，不能被改动。没有时不带格式标记。
   * 返回发出的那条消息的 id（拿得到时；插件经 ctx.telegram 发的要靠它编辑、删除）
   */
  send(
    target: ChatTarget,
    text: string,
    replyTo?: number,
    entities?: readonly MessageEntity[],
  ): Promise<number | void>;
  /** 发一条普通消息，文字原样、不带链接预览（回复失败的原因，里面可能有对方写的网址）。引用的规则、返回同 send */
  sendNotice(target: ChatTarget, text: string, replyTo?: number): Promise<number | void>;
  /**
   * 发一条富文本消息（sendRichMessage），引用的规则同 send。服务端不认识这个接口、Telegram 拒收
   * 这一条时抛 RichMessageError（unsupported、rejected），由调用方改发普通消息；别的失败原样抛出。
   * 返回同 send
   */
  sendRich(target: ChatTarget, message: InputRichMessage, replyTo?: number): Promise<number | void>;
  /** 把 bot 发过的一条消息的文字换成 text（纯文本，插件用，ADR-0030）；失败时抛错 */
  editText(chatId: string, messageId: number, text: string): Promise<void>;
  /** 删掉 bot 发过的一条消息（插件用，ADR-0030）；失败时抛错 */
  remove(chatId: string, messageId: number): Promise<void>;
  /** 显示发送的状态（sendChatAction），如发文件时的 upload_photo（ADR-0024） */
  chatAction(target: ChatTarget, action: ChatAction): Promise<void>;
  /**
   * 发一组文件（ADR-0024）：一个是单独的一条，两个以上是相册；caption 是纯文字的说明（单独一条时写在它上面，
   * 相册写在第一项上），引用的规则同 send。Telegram 返回错误、连不上时抛 FileSendError；被中止（signal）时原样
   * 抛出中止的错误。返回发出的每一条消息的 id（相册有几条）
   */
  sendFiles(
    target: ChatTarget,
    files: readonly TelegramUpload[],
    options: { caption?: string; replyTo?: number; signal?: AbortSignal },
  ): Promise<number[]>;
};

/** 一组文件发没发出（ADR-0024）：没发出时是原因（Telegram 返回的状态码，或连不上） */
export type FileGroupResult = { sent: true } | { sent: false; failure: FileSendFailure };

/**
 * 交给 bot 发的文件（ADR-0024，核心服务的发送文件的工具在执行时交来）：分好的组（照发送的先后，一组是一次发送）、
 * 说明文字（写在第一组上）、这次工具调用的 id（等回复里在它之前的话发出去再发；没有时不等）、中止信号
 */
export type FileDelivery = {
  toolCallId?: string;
  groups: ReadonlyArray<readonly TelegramUpload[]>;
  caption?: string;
  signal: AbortSignal;
};

/**
 * 任务到点触发的回复带上的任务：「此刻」据此标出是哪个任务到点。event：监听任务写的是哪种事件
 * （monitor 查到了新的东西，monitor-failed 连续查不到）；定时任务没有。decide：处理方式是自行决定的
 * 任务触发了：监听任务查到了新的，或者定时任务到点（见 decideRound）
 */
export type RoundTask = {
  id: number;
  ref: string;
  action: string;
  /**
   * plugin：插件写了一条事件、要她回一次（ADR-0030）；worker、worker-voided：她派出的 worker 在后台做完了、作废了，要她说
   * 一声。都不是任务
   */
  event?: 'monitor' | 'monitor-failed' | 'plugin' | 'worker' | 'worker-voided';
  /** event 为 plugin 时：是哪个插件写的 */
  plugin?: string;
  decide?: true;
};

/**
 * bot 用的会话对象：核心的会话，reply 多收一个 tasks（任务到点触发的回复是哪几个任务）。
 * 洛璃服务里是会话管理给的会话对象，tasks 交给「此刻」，不交给核心
 */
export type BotConversation = Omit<Conversation, 'reply'> & {
  reply(
    options?: ReplyOptions & {
      tasks?: readonly RoundTask[];
      /** 结束时：历史里序号比 seq 小的它都读到了；said 是正常做完、最后一步有文字、没有丢掉。发没发出去不在内 */
      onEnd?: (reach: { seq: number; said: boolean } | undefined) => void;
    },
  ): ReturnType<Conversation['reply']>;
};

/**
 * 为存储里的会话取核心的会话对象。checkIdleOnCreate：创建时是否按现在的时间补做空闲切段；
 * 收到消息时打开的不补做（可能是离线积压，按消息时间判断），启动补做时、任务到点时打开的才补做
 */
export type OpenConversation = (
  conversationId: string,
  options: { checkIdleOnCreate: boolean },
) => Promise<BotConversation>;

/**
 * 一次任务到点（ADR-0010）：洛璃服务已经把事件写进会话，交给 bot 当作一次触发。
 * 同时到点的几个任务按先后；platformMessageId 是任务来源消息的 Telegram message_id，回复引用它。seq 是最后一条事件在历史里
 * 的序号，不知道时没有
 */
export type TelegramDue = {
  conversationId: string;
  tasks: ReadonlyArray<RoundTask & { platformMessageId?: string }>;
  seq?: number | undefined;
};

/**
 * 一次触发：群里一条触发了的消息（连同写进核心后的触发者），或者任务到点（发到哪个群、
 * 是哪几个任务、引用哪条）
 */
type Incoming =
  | { kind: 'message'; raw: TelegramRaw; trigger: Trigger }
  | {
      kind: 'due';
      target: ChatTarget;
      tasks: RoundTask[];
      quote?: number;
      seq: number | undefined;
    };

/**
 * 一轮回复里只有 Telegram 前端知道的几件事，告诉洛璃服务（「此刻」显示用）：
 * - wait：被触发，进入等待合并；
 * - again：回复中又被触发，这次发出后再回复一次；
 * - end：这一轮结束（回复都发完了，或者等待被放弃、没有回复，如退出时）。
 * 回复本身的进展由洛璃服务从回复的流里旁听，不经这里
 */
export type RoundNotice = { type: 'wait' | 'again' | 'end'; conversationId: string };

/**
 * 一轮回复：从被触发进入等待，到最后一次回复发出。一轮之内「正在输入」一直在发
 */
type Round = {
  state: 'waiting' | 'replying';
  /** 回复发到哪里：最后一条触发消息所在的聊天（与话题）；只有任务到点时是会话所在的群 */
  target: ChatTarget;
  /** 回复引用哪条：最后一条触发消息，最后是任务到点时是任务的来源消息；没有时不引用 */
  quote?: number;
  /**
   * 下一次回复要回应的触发者与到点的任务，按先后。回复开始时取走：回复中又被触发时，
   * 补的那次只看回复期间新来的
   */
  triggers: Trigger[];
  tasks: Array<{ task: RoundTask; seq: number | undefined }>;
  /** 上一次回复说成了、也都发出去了的话，历史里序号比它小的都读到了（见 replyRound） */
  read?: number | undefined;
  /** 回复中又被触发：这次发出后再回复一次 */
  again: boolean;
  /** 第一条触发的时间，等待的上限从这里算 */
  startedAt: number;
  /**
   * 等待合并的计时到了。还在 waiting 是因为触发者还有消息在路上、或者还没确认（见 tryReply）；
   * 等待期间又记录了消息时重新计时，变回 false
   */
  ready: boolean;
  /** 计时到了先不开始回复：从什么时候起（Date.now()），期间见到触发者有消息在路上没有（没有就只是在等确认） */
  held?: { since: number; arriving: boolean };
  /** 等待合并的计时；先不开始回复时是等到上限的计时 */
  timer?: NodeJS.Timeout;
  /** 「正在输入」和发文件时的状态（见 keepTyping） */
  activity: Activity;
  /** 正在进行的那次回复（发文件要用它的聊天、引用和发送队列）；等待中、两次回复之间没有 */
  current?: ReplyState;
  /** 这一轮结束时兑现 */
  done: Promise<void>;
  finish: () => void;
};

/** 「正在输入」：一轮里一直在发；发文件时换成上传的状态，结束后回到「正在输入」 */
type Activity = {
  /** 停下（这一轮结束） */
  stop(): void;
  /** 从现在起显示这个状态（马上发一次，之后照「正在输入」的间隔重发），返回收回的函数 */
  show(action: ChatAction): () => void;
};

/**
 * 正在进行的一次回复里发东西要用的（ADR-0024）：发到哪里、引用哪条、是不是「自行决定」的回复，按先后排的发送
 * 队列（文字和文件都排进去），读到了哪些工具调用（toolCallId）：发文件的投递等它的工具调用被读到、调用之前的话
 * 排进队列以后才排进去，所以一定在那些话后面发出
 */
type ReplyState = {
  target: ChatTarget;
  quote?: number;
  decide: boolean;
  fields: { conversationId: string };
  /** 什么时候开始的（Date.now()），回应的是谁触发的（见 noteLate） */
  startedAt: number;
  authors: readonly string[];
  /** 排进发送队列：前面的都发完才开始这一个 */
  enqueue<T>(task: () => Promise<T>): Promise<T>;
  /** 读到了的工具调用 */
  reached: Set<string>;
  /** 等某个工具调用被读到的投递 */
  waiters: Array<{ toolCallId: string; resolve: () => void; reject: (error: unknown) => void }>;
  /** 「自行决定」的回复攒着的文字和文件，按先后 */
  kept: Kept[];
  /** 这次回复的流读完了：之后来的投递、还在等的投递都以内部错误结束 */
  ended: boolean;
  /** 有一条文字或一组文件没发出去 */
  unsent: boolean;
  /** 发出去的每一条消息的 id：文字、文件、写着出错原因的那条 */
  sent: number[];
  /** 这次回复开始以后才来的消息的 id：她没有看到（见 message-selection.ts） */
  unseen: Set<number>;
};

/** 「自行决定」的回复攒着的一条：文字（连同尾部），或者一次投递的文件 */
type Kept =
  | { kind: 'text'; text: string; footer?: string }
  | { kind: 'files'; groups: ReadonlyArray<readonly TelegramUpload[]>; caption?: string };

/**
 * 指令的结果：压缩、清空、移除是核心给的；/usage 是 shown（估算的，见 ContextUsage）、no-reply（当前段还没有回复）；
 * 或者失败
 */
type CommandOutcome =
  CompactResult | ClearResult | DismissOutcome['result'] | 'shown' | 'no-reply' | 'failed';

/**
 * 压缩、清空在群里看到的提示；被中止（服务退出）时不发。成功时，用量尾部开着就改发画出上下文前后大小的那一条
 * （见 context-notice.ts），关着时是这里的一句
 */
const commandReplies: Record<Exclude<CompactResult | ClearResult, 'aborted'>, string> = {
  cleared: '已清空上下文',
  'already-empty': '上下文已经是空的',
  compacted: '已压缩',
  'nothing-to-compact': '没有可压缩的内容',
};
const failedReplies: Record<TelegramCommand, string> = {
  compact: '压缩失败',
  clear: '清空失败',
  dismiss: '移除失败',
  usage: '上下文用量读取失败',
};

/** /dismiss 没有回复要移除的那条时回的 */
const noTargetText = '请回复需要移除的消息，再发送 /dismiss';

/** /dismiss 的提示 */
function dismissReply(outcome: DismissOutcome): string {
  switch (outcome.result) {
    case 'dismissed':
      return {
        message: '已将此消息移出上下文',
        album: '已将此相册移出上下文',
        reply: '已将此次回复移出上下文',
      }[outcome.kind];
    case 'already-dismissed':
      return '此消息此前已移出上下文';
    case 'not-in-context':
      return outcome.summary
        ? '此消息不在当前上下文中，其内容可能已写入摘要'
        : '此消息不在当前上下文中';
    case 'not-found':
      return '未找到此消息的记录';
  }
}

/** 排在会话里的一条指令（压缩、清空、移除消息、看上下文的占用） */
type QueuedCommand = {
  kind: TelegramCommand;
  /** 指令那条消息：提示引用它，发到它所在的聊天（与话题） */
  raw: TelegramRaw;
  /** 执行人：发指令的人 */
  by: Author;
  /** 收到的时刻（Date.now()） */
  receivedAt: number;
  /** 开始执行的时刻；还在等时没有 */
  startedAt?: number;
  /** 中止进行中的压缩（关闭时） */
  abort: AbortController;
};

/** 和指令一起排队的：在 Telegram 上删除了消息（ADR-0048），把全部删掉了的移出上下文 */
type QueuedDeletion = {
  kind: 'deleted';
  /** 看哪几条消息（核心的消息 id） */
  messageIds: readonly string[];
  /** 执行人：点「确认」的人 */
  by: Author;
  startedAt?: number;
};

type Session = {
  conversationId: string;
  /** Telegram 的 chat id */
  chatId: string;
  conversation: BotConversation;
  /** 会话标题，用来判断群名是否变了 */
  title?: string;
  /** 每个会话三种状态：空闲（没有 round）、等待、回复中 */
  round?: Round;
  /**
   * 指令队列（删除消息以后的移出上下文也排在里面），按收到的先后：第一条在执行（有 startedAt）或在等，其余的在等。
   * 一轮回复还没结束时都等着；一轮结束、或前一条执行完，开始下一条
   */
  commands: Array<QueuedCommand | QueuedDeletion>;
  /** 正在执行的那条指令结束时兑现 */
  running?: Promise<void>;
};

/** 插件经 ctx.telegram 发、编辑、删除没成的原因：正在关闭、不在白名单、Telegram 那边失败（ADR-0030） */
export type PluginSendFailure = 'closing' | 'not-allowed' | 'failed';

/** 插件的指令（ADR-0030，核心服务的插件宿主给；见 parsePluginCommand） */
export type TelegramPluginCommands = {
  has(name: string): boolean;
  /**
   * 执行一条指令；失败时 error 是回给发指令的人的那一句，aborted（中止了）时不回。isOwner：发指令的人是不是
   * owner。仅限 owner 的指令由不是 owner 的人发出时不执行，结果带 denied
   */
  run(
    name: string,
    request: {
      conversationId?: string;
      platform: 'telegram';
      args: string;
      author: string;
      isOwner: boolean;
      signal?: AbortSignal;
    },
  ): Promise<
    | { ok: true; text?: string }
    | { ok: false; error: string; aborted?: true; timedOut?: true; denied?: true }
  >;
};

/**
 * Telegram 前端的会话与回复逻辑，不依赖 Chat SDK：收到一条原始消息（或一组相册）时
 * 判断白名单、记录（编辑则改历史）、判断触发；被触发后等待合并，再在后台回复。
 */
export function createTelegramBot({
  storage,
  open,
  sender,
  download,
  downloadHealth = {},
  downloadTiming,
  lateImages,
  albumOf = (raw) => [raw],
  inFlight,
  logger,
  bot,
  settings,
  now = () => performance.now(),
  typingIntervalMs = 4000,
  onRound,
  redact,
  avatars,
  commands,
}: {
  storage: Storage;
  /** 为存储里的会话取核心的会话对象，每个聊天只取一次 */
  open: OpenConversation;
  sender: Sender;
  /** 按 Telegram 的 file_id 下载文件 */
  download: Download;
  /** 最近下载得怎么样，和后台补图共用 */
  downloadHealth?: DownloadHealth;
  /** 下载图片时怎么试，没给的照默认（见 images.ts）；测试里调小 */
  downloadTiming?: Partial<DownloadTiming>;
  /** 记下消息时没下载到的图交给它在后台接着试；存过的贴纸也从它那里取（见 late-images.ts） */
  lateImages: Pick<LateImages, 'add' | 'stored' | 'rememberSticker'>;
  /** 相册（带 media_group_id）的全部条目，按原顺序；适配器攒齐后只派发其中一条 */
  albumOf?: (raw: TelegramRaw) => TelegramRaw[];
  /**
   * 在路上的消息（ADR-0020，见 arrivals.ts，由适配器登记）：一轮等待合并到时间时，触发者在这个聊天里
   * 还有消息在路上、或者还没确认就先不开始回复。没有时不等
   */
  inFlight?: InFlight;
  logger: Logger;
  /** 读 bot 当前的身份（启动后由 getMe 补上） */
  bot: () => BotIdentity;
  /**
   * 此刻的设置（白名单、owner、唤醒词、过期时限、富文本、用量尾部、等待合并，见 TelegramSettings）：
   * 运行中能改（ADR-0016），用到时现取
   */
  settings: () => TelegramSettings;
  /** 量回复用时的时钟（毫秒，只用差值）；测试里换成可控的 */
  now?: () => number;
  /** 等待与生成期间每隔多久重发「正在输入」 */
  typingIntervalMs?: number;
  /** 一轮回复里的几件事（见 RoundNotice）；出错只记日志，不影响 Telegram */
  onRound?: (notice: RoundNotice) => void;
  /**
   * 抹掉此刻知道的全部秘密（API key、bot token 等）。回复失败时发出去的原因、telegram.send_failed 里底层错误的说法都要
   * 截短，截短之前先抹（见 reply-failure.ts、failure.ts）。日志那一层另外整行再抹一遍
   */
  redact: (text: string) => string;
  /**
   * 头像（面板用，见 avatars.ts）：白名单内的新消息（不含编辑）到了，报告见到了哪个群、谁，群换了、删了头像。
   * 只是报告一声，马上返回；取不取由核心服务定。没有时（关着网页服务）不报告
   */
  avatars?: AvatarReport;
  /**
   * 插件的指令（见 parsePluginCommand）：认得的不记录、不触发、不排队，马上执行，执行完引用指令那条消息回一句。
   * 没有时只认内置的几条
   */
  commands?: TelegramPluginCommands;
}) {
  // 按 chat id；正在打开的也在这里，同一个聊天不会建两个会话
  const sessions = new Map<string, Promise<Session>>();
  // 打开好的会话，按会话 id（发文件时按会话 id 找）
  const byConversation = new Map<string, Session>();
  // 关闭时中止还没完成的回复
  const stopping = new AbortController();
  // 一开始关闭就中止正在执行的插件指令（回复要等宽限期，指令不等）
  const commandsStopping = new AbortController();
  // 一开始关闭就置位：之后不再打开会话、不再开始新的一轮
  let closing = false;
  // 发现服务端不认识富文本接口以后，这次运行里之后都发普通消息；富文本由关改成开时清掉，再试一次
  let richUnsupported = false;
  // 上一次取设置时富文本开没开：看出「由关改成开」
  let richWasOn = settings().rich;

  /** 此刻的设置。每次取都看一眼富文本：由关改成开时清掉「服务端不认识」的标记 */
  function current(): TelegramSettings {
    const value = settings();
    if (value.rich && !richWasOn) richUnsupported = false;
    richWasOn = value.rich;
    return value;
  }

  /** 回复先试富文本消息：开着富文本，而且还没发现服务端不认识这个接口 */
  function richAvailable(): boolean {
    return current().rich && !richUnsupported;
  }

  /**
   * 发指令的人（见 senderOf）此刻是不是 owner；没有填写 owner 时谁都不是。以匿名管理员、频道的身份发的，by 是那个
   * 群或频道，也不是
   */
  function isOwner(by: Author): boolean {
    const { owner } = current();
    return owner !== undefined && by.id === owner;
  }

  function notify(type: RoundNotice['type'], session: Session): void {
    if (!onRound) return;
    try {
      onRound({ type, conversationId: session.conversationId });
    } catch (error) {
      logger.warn(
        { conversationId: session.conversationId, notice: type, error: describe(error) },
        'telegram.notify_failed',
      );
    }
  }

  function newSession(
    conversationId: string,
    chatId: string,
    conversation: BotConversation,
    title: string | undefined,
  ): Session {
    const session: Session = { conversationId, chatId, conversation, title, commands: [] };
    byConversation.set(conversationId, session);
    return session;
  }

  /** 已经打开好的会话（打开失败的不算） */
  async function openedSessions(): Promise<Session[]> {
    const all = await Promise.allSettled(sessions.values());
    return all.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
  }

  /** 把正在打开的会话放进按 chat id 的表。打开失败时不留下坏的条目，下一条消息再试 */
  function remember(chatId: string, opening: Promise<Session>): Promise<Session> {
    opening.catch(() => sessions.delete(chatId));
    sessions.set(chatId, opening);
    return opening;
  }

  function sessionFor(raw: TelegramRaw): Promise<Session> {
    const chatId = String(raw.chat.id);
    const session = sessions.get(chatId);
    if (session) return session;
    return remember(
      chatId,
      (async () => {
        const found = await storage.findConversation('telegram', chatId);
        if (found) {
          const conversation = await open(found.id, { checkIdleOnCreate: false });
          return newSession(found.id, chatId, conversation, found.title);
        }
        const title = conversationTitle(raw.chat);
        const id = await storage.createConversation({
          platform: 'telegram',
          platformConversationId: chatId,
          title,
        });
        return newSession(id, chatId, await open(id, { checkIdleOnCreate: false }), title);
      })(),
    );
  }

  /** 头像：报告这条消息见到的群、人（见 avatarReports）。出错只记日志，不影响记录和回复 */
  function reportAvatars(raw: TelegramRaw): void {
    if (!avatars) return;
    try {
      for (const { subject, change } of avatarReports(raw)) avatars(subject, change);
    } catch (error) {
      logger.error(
        { chatId: String(raw.chat.id), error: describe(error) },
        'telegram.avatar_report_failed',
      );
    }
  }

  /** 群名变了（改群名的服务消息，或离线期间改过）：更新会话标题，下一段生效 */
  async function syncTitle(session: Session, raw: TelegramRaw): Promise<void> {
    if (raw.chat.type === 'private') return;
    const title = raw.new_chat_title ?? raw.chat.title;
    if (title === undefined || title === session.title) return;
    await storage.updateTitle(session.conversationId, title);
    session.title = title;
  }

  /**
   * 收到的富文本消息转换出错（这条记成「[不支持的消息]」）：日志一行，只有消息 id 和错误的类型，
   * 不带内容
   */
  function richUnreadable(fields: object, raw: TelegramRaw, error: unknown): void {
    logger.warn(
      {
        ...fields,
        messageId: String(raw.message_id),
        error: { type: error instanceof Error ? error.name : typeof error },
      },
      'telegram.rich_unreadable',
    );
  }

  /** 编辑：改历史里那条消息的正文，不触发回复，也不影响等待计时 */
  async function edit(raw: TelegramRaw): Promise<void> {
    const chatId = String(raw.chat.id);
    const messageId = String(raw.message_id);
    const info = await storage.findConversation('telegram', chatId);
    const edited =
      info &&
      (await editMessage(await storage.openConversation(info.id), {
        platformMessageId: messageId,
        text: editedText(raw, {
          onRichUnreadable: (error) => richUnreadable({ conversationId: info.id }, raw, error),
        }),
        textWithoutImages: editedWithoutImages(raw),
        editedAt: new Date((raw.edit_date ?? raw.date) * 1000).toISOString(),
      }));
    if (!info || !edited) {
      // 没记录过（如加入白名单之前发的）
      logger.info({ chatId, messageId }, 'telegram.edit_missing');
      return;
    }
    logger.info({ conversationId: info.id, messageId }, 'telegram.edited');
  }

  /**
   * 图最晚下载到什么时候：等着这条消息的那一轮从收到算起只等到上限（见 arrivals.ts），过了就先回了，图记下以后又回一次。
   * 所以赶在上限之前收尾。最坏的是相册：确认收齐最多 12 秒，攒齐最多再 2 秒，剩 5 秒下载、1 秒记下
   */
  function downloadUntil(raw: TelegramRaw): { until?: number } {
    if (!inFlight) return {};
    const { reserveMs, leastMs } = { ...defaultTiming, ...downloadTiming };
    const left = inFlight.leftFor(String(raw.chat.id), raw.message_id);
    return { until: Date.now() + Math.max(left - reserveMs, leastMs) };
  }

  /** 一条消息记进历史以后：贴纸存在哪里记下来，没下载到的图交给后台。出错只记日志，照常触发、回复 */
  function keepImages(raw: TelegramRaw, message: Message, late: ReceivedInput['late']): void {
    const chatId = String(raw.chat.id);
    try {
      const sticker = stickerOf(raw);
      if (sticker) lateImages.rememberSticker(sticker, message);
      if (late) lateImages.add({ chatId, messageId: String(raw.message_id) }, late);
    } catch (error) {
      logger.error({ chatId, error: describe(error) }, 'telegram.late_image_failed');
    }
  }

  /**
   * 记录一条新消息、或任务到点之后：等待中则并进这一轮、重置计时；被触发时，空闲进入等待，
   * 回复中记下「还有人在等」。incoming 为这次触发（未过期且触发了的消息，或任务到点），
   * 只记录的消息为 undefined
   */
  function onMessage(session: Session, incoming: Incoming | undefined): void {
    const { round } = session;
    if (round?.state === 'waiting') {
      if (incoming) add(round, incoming);
      schedule(session, round);
      return;
    }
    if (!incoming || closing) return;
    if (round?.state === 'replying') {
      round.again = true;
      add(round, incoming);
      notify('again', session);
      return;
    }
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const target = incoming.kind === 'message' ? targetOf(incoming.raw) : incoming.target;
    const created: Round = {
      state: 'waiting',
      target,
      triggers: [],
      tasks: [],
      again: false,
      startedAt: Date.now(),
      ready: false,
      activity: keepTyping(target, { conversationId: session.conversationId }),
      done,
      finish,
    };
    add(created, incoming);
    session.round = created;
    notify('wait', session);
    schedule(session, created);
  }

  /** 一次触发并进这一轮：记下触发者或任务；回复引用它，发到它所在的聊天 */
  function add(round: Round, incoming: Incoming): void {
    if (incoming.kind === 'message') {
      round.triggers.push(incoming.trigger);
      round.target = targetOf(incoming.raw);
      round.quote = incoming.raw.message_id;
    } else {
      const { seq } = incoming;
      round.tasks.push(...incoming.tasks.map((task) => ({ task, seq })));
      round.quote = incoming.quote;
    }
  }

  /**
   * 等待计时：重置为等待合并的时长，但不超过从第一条触发算起的最长等待。两个时长排的时候现取：
   * 已经排好的不因为改了设置重排。到时间时看能不能开始回复（见 tryReply）
   */
  function schedule(session: Session, round: Round): void {
    clearTimeout(round.timer);
    round.ready = false;
    const { waitMs, maxWaitMs } = current();
    const delay = Math.min(waitMs, round.startedAt + maxWaitMs - Date.now());
    round.timer = setTimeout(
      () => {
        round.ready = true;
        tryReply(session, round, 'wait');
      },
      Math.max(0, delay),
    );
  }

  /**
   * 等待合并到时间了（ready）：这一轮的触发者（任何一个）在这个聊天里还有消息在路上、或者还没确认（见
   * arrivals.ts）就先不开始回复：
   * - 在路上的等它们处理完：记进了历史的照常走 onMessage 重新计时；没记录的离开时（cause 为 left）再看一遍；
   * - 没确认的等拉取成功一次：带回了触发者的新消息就成了在路上的，没有就马上开始（cause 也是 left）。
   * 两种都最多算到从收到算起的上限，到了（cause 为 limit）就不等了。这段等待不受最长等待限制。只看触发者自己的，
   * 别人的不等；只有任务到点的一轮（没有人触发）不等。等的期间「正在输入」照常。
   * 晚开始了的记一行 telegram.round_held：多等了多久，等到了消息（arrived）、只是等到了确认（confirmed），还是到了
   * 上限（limit）
   */
  function tryReply(session: Session, round: Round, cause: 'wait' | 'left' | 'limit'): void {
    if (closing || session.round !== round || round.state !== 'waiting' || !round.ready) return;
    const authors = authorsOf(round.triggers);
    const arrivingMs = inFlight?.heldFor(session.chatId, authors);
    const heldMs = arrivingMs ?? inFlight?.unconfirmedFor(session.chatId, authors);
    if (heldMs !== undefined) {
      round.held ??= { since: Date.now(), arriving: false };
      if (arrivingMs !== undefined) round.held.arriving = true;
      clearTimeout(round.timer);
      round.timer = setTimeout(() => tryReply(session, round, 'limit'), heldMs);
      return;
    }
    if (round.held) {
      const { since, arriving } = round.held;
      logger.info(
        {
          conversationId: session.conversationId,
          heldMs: Date.now() - since,
          result: cause === 'limit' ? 'limit' : arriving ? 'arrived' : 'confirmed',
        },
        'telegram.round_held',
      );
    }
    void replyRound(session, round);
  }

  /** 在等的那一轮再看一遍 */
  function recheck(chatId: string, cause: 'left' | 'limit'): void {
    void sessions.get(chatId)?.then(
      (session) => session.round && tryReply(session, session.round, cause),
      () => {},
    );
  }
  const stopListening = [
    // 在路上的消息离开了：处理完、或过了上限不再等
    inFlight?.onLeave(({ chatId, reason }) =>
      recheck(chatId, reason === 'expired' ? 'limit' : 'left'),
    ),
    inFlight?.onConfirm((chatId) => recheck(chatId, 'left')),
  ];

  /**
   * 正在回复时记下了触发者的一条消息，而它在这次回复开始之前就发出了：记一行 telegram.late_message（发出、回复
   * 开始到记下各多久）。等确认就是为了不让它晚到，这一行用来看还漏了多少。Telegram 的时间只到秒，那一秒过完了还
   * 早于回复开始才算，免得把刚发的算进来
   */
  function noteLate(session: Session, raw: TelegramRaw, author: string | undefined): void {
    const reply = session.round?.current;
    if (!reply || author === undefined || !reply.authors.includes(author)) return;
    if ((raw.date + 1) * 1000 > reply.startedAt) return;
    const now = Date.now();
    logger.info(
      {
        conversationId: session.conversationId,
        messageId: String(raw.message_id),
        sentAgoMs: now - raw.date * 1000,
        afterStartMs: now - reply.startedAt,
      },
      'telegram.late_message',
    );
  }

  /**
   * 等待结束：回复；期间又被触发就接着再回一次，引用期间最后一条触发。每次回复取走到这时为止的
   * 触发者与到点的任务。期间只有任务到点、而刚说完的那次读历史时已经读到了的，不再为它回；那次有没发出去的，照常再回
   */
  async function replyRound(session: Session, round: Round): Promise<void> {
    round.state = 'replying';
    try {
      do {
        round.again = false;
        const { target, quote, triggers, read = 0 } = round;
        const tasks = round.tasks
          .filter(({ seq = Infinity }) => triggers.length > 0 || seq >= read)
          .map(({ task }) => task);
        round.triggers = [];
        round.tasks = [];
        if (triggers.length === 0 && tasks.length === 0) continue;
        await reply(session, round, { target, quote, triggers, tasks });
        // 开始关闭后不再开始新的生成：宽限期只等进行中的那次
      } while (round.again && !closing);
    } catch (error) {
      logger.error(
        { conversationId: session.conversationId, error: describe(error) },
        'telegram.reply_failed',
      );
    } finally {
      endRound(session, round);
    }
  }

  function endRound(session: Session, round: Round): void {
    clearTimeout(round.timer);
    round.activity.stop();
    if (session.round === round) session.round = undefined;
    round.finish();
    notify('end', session);
    // 这一轮全部结束：轮到排着的指令（正在关闭时不开始）
    runCommands(session);
  }

  /**
   * 一次回复，分条发出：每一步的文字在这一步的模型输出结束时发出。
   * - 调了工具的步：工具段之前的话在第一个工具段出现时发（核心在请求正常结束后才放出工具段，之前的
   *   文字已经齐了）；工具段之后又说的话在这一步的 finish-step 时发。这一步不会是最后一步（核心
   *   执行完工具一定再请求一次，收尾的那步不提供工具），所以都不带尾部。
   * - 没调工具的步：finish-step 时先留着，看下一个段：是 finish（回复正常结束）就是最后一条，带上
   *   尾部发出；是 abort 就不发（中止的不发）；是别的（又开始了一步、请求重试、出错）就照原样发出、
   *   不带尾部，这是兜底。流结束了都没有 finish 的也不发。
   * 没有文字的步不发；最后一步没有文字时没有地方挂尾部，这次就不显示。一步的文字拆成几条时，
   * 第一条引用 quote（没有时不引用），后面的不引用。流中途重试只清掉这一步还没发出的文字；失败时
   * 失败那一步的文字不发，之前发出的保留，再发失败的原因（见 reply-failure.ts）。群里看到的正好是核心写进历史的那些完成的步。
   * 一步的文字怎么拆成几条见 piecesOf，每条怎么发见 deliver；尾部挂在最后一条。失败的原因总是普通
   * 消息，不解析、不带尾部。用时从调用 reply() 之前量到 finish 段到达，不含等待合并、不含发最后一条。
   * 触发者交给核心（工具据此知道是谁让做的），到点的任务交给会话管理（「此刻」标出）。
   * 「自行决定」的回复（见 decideRound）：本来要发的每一条先按先后攒着（「正在输入」照常），流结束时
   * 再看：回了约定的标记（finish 段带 discarded）就一条都不发；否则攒下的照原样发出（出错时之后再发
   * 失败的原因），和普通回复发出的内容、先后一样，只是都在最后才发。
   * 发文件（ADR-0024，见 deliverFiles）：文字和文件排在同一个发送队列里。读到一个工具调用的头一个段时，先把
   * 它之前的话排进队列，再记下读到了这个调用；这个调用的投递等到它被读到才排进队列，所以文件一定在那些话
   * 后面发出。「自行决定」的回复里文件和文字一样按先后攒着。
   * 发出去的每一条的 id 都收着，不管怎么结束，返回之前交给核心记下（见 recordSent）
   */
  async function reply(
    session: Session,
    round: Round,
    {
      target,
      quote,
      triggers,
      tasks,
    }: { target: ChatTarget; quote?: number; triggers: Trigger[]; tasks: RoundTask[] },
  ): Promise<void> {
    const fields = { conversationId: session.conversationId };
    const decide = decideRound(tasks, triggers);
    let tail: Promise<unknown> = Promise.resolve();
    const state: ReplyState = {
      target,
      ...(quote === undefined ? {} : { quote }),
      decide,
      fields,
      startedAt: Date.now(),
      authors: authorsOf(triggers),
      enqueue(task) {
        const run = tail.then(task);
        tail = run.then(
          () => {},
          () => {},
        );
        return run;
      },
      reached: new Set(),
      waiters: [],
      kept: [],
      ended: false,
      unsent: false,
      sent: [],
      unseen: new Set(),
    };
    round.current = state;
    // 「自行决定」的回复攒着的几条（文字、尾部、文件），流结束时再决定发不发
    const { kept } = state;
    let discarded = false;
    // 流以 abort 段结束（只有服务退出时会有）
    let aborted = false;
    // 这一步还没发出的文字
    let pending = '';
    // 结束了的一步的文字，等下一个段决定带不带尾部
    let held: string | undefined;
    // 这一步出现过工具段：finish-step 时直接发，不留
    let toolInStep = false;
    let failed = false;
    // 失败的原因。核心给它的时候，前面几步的段可能还在流里没读到：失败了没有只看流里的 error 段
    let failure: FailureNotice | undefined;
    // 这次回复在历史里的 id
    let replyId: string | undefined;
    const sendNow = async (text: string, footer?: string) => {
      // 关闭时被中止的回复不再发出；全是空白的不发
      if (stopping.signal.aborted || !text.trim()) return;
      const pieces = piecesOf(text);
      for (const [index, piece] of pieces.entries()) {
        // 第一条引用触发消息，后面的接着发；尾部挂在最后一条
        const last = index === pieces.length - 1;
        const sent = await deliver(target, piece, {
          replyTo: index === 0 ? quote : undefined,
          footer: last ? footer : undefined,
          fields,
          ids: state.sent,
        });
        if (!sent) {
          state.unsent = true;
          break;
        }
      }
    };
    // 普通回复排进发送队列；「自行决定」的回复先攒着。排队、攒下都在调用的这一刻（同步）做完
    const flush = (text: string, footer?: string): Promise<void> => {
      // 全是空白的不发，也不攒（攒下的条数记进 telegram.decide_discarded）
      if (!text.trim()) return Promise.resolve();
      if (!decide) return state.enqueue(() => sendNow(text, footer));
      kept.push({ kind: 'text', text, ...(footer === undefined ? {} : { footer }) });
      return Promise.resolve();
    };
    try {
      const startedAt = now();
      const stream = session.conversation.reply({
        abortSignal: stopping.signal,
        triggers,
        ...(tasks.length > 0 ? { tasks } : {}),
        onEnd: (reach) => (round.read = reach?.said ? reach.seq : undefined),
        onFailure: (notice) => (failure = notice),
      });
      for await (const chunk of stream) {
        if (chunk.type === 'start') replyId = chunk.messageId;
        // 正常完成：「自行决定」的回复回了约定的标记时 finish 段带着 discarded
        if (chunk.type === 'finish') discarded = chunk.messageMetadata?.discarded === true;
        if (chunk.type === 'abort') aborted = true;
        if (held !== undefined) {
          const text = held;
          held = undefined;
          if (chunk.type === 'finish') {
            // 回复自己的加上工具报告的（拿到结论的 worker）
            const { usage, toolUsage } = chunk.messageMetadata ?? {};
            const footer = current().usage
              ? usageFooter(sumUsage(usage, toolUsage), now() - startedAt)
              : undefined;
            await flush(text, footer);
            continue;
          }
          // 中止的不发；别的段说明还没结束（又开始了一步，或出错），这一条照原样发出
          if (chunk.type !== 'abort') await flush(text);
        }
        if (chunk.type === 'text-delta') pending += chunk.delta;
        else if (chunk.type === 'start-step') toolInStep = false;
        else if (chunk.type === 'reset-step') {
          // 这一步重新生成：之前的输出作废（核心只在请求正常结束后放出工具段，所以这时其实不会有）
          pending = '';
          toolInStep = false;
        } else if (chunk.type === 'error') {
          failed = true;
          // 核心先给原因再给这一段；没给过的不是核心报的错
          failure ??= failureNotice(new Error(chunk.errorText));
          pending = '';
        } else if (startsToolCall(chunk)) {
          toolInStep = true;
          const text = pending;
          pending = '';
          // 先把调用之前的话排进队列，再记下读到了这个调用：它的投递排在这些话后面
          const sending = flush(text);
          reach(state, chunk.toolCallId);
          await sending;
        } else if (chunk.type === 'finish-step' && !failed) {
          const text = pending;
          pending = '';
          // 调了工具的步后面还有一步，直接发；别的步留着等下一个段。没有可发的字时不留
          if (toolInStep) await flush(text);
          else if (text.trim()) held = text;
        }
      }
      // Telegram 在关了；或者这是「自行决定」的回复而且被中止了，攒下的一条都不发。服务退出时总是
      // 会话管理先中止回复（Telegram 要先等轮询停下才开始它的宽限），那时这里的 stopping 还没中止
      if (stopping.signal.aborted || (decide && aborted)) return;
      // 「自行决定」的回复：回了标记就都不发，否则把攒下的按先后发出（文件发送失败只记日志：工具早已返回）
      if (decide) {
        if (discarded) {
          logger.info(
            {
              ...fields,
              kept: kept.filter((item) => item.kind === 'text').length,
              fileGroups: kept.reduce(
                (count, item) => count + (item.kind === 'files' ? item.groups.length : 0),
                0,
              ),
            },
            'telegram.decide_discarded',
          );
        } else {
          for (const item of kept) {
            if (item.kind === 'text') await sendNow(item.text, item.footer);
            else
              await sendGroups(state, round.activity, item.groups, item.caption, stopping.signal);
          }
        }
      }
      if (failed && failure) {
        const notice = failure;
        await state.enqueue(() => sendFailure(state, notice));
      }
    } finally {
      endReply(state);
      // 群里没看全：不算说过，排着的照常再说
      if (state.unsent) round.read = undefined;
      if (round.current === state) round.current = undefined;
      if (replyId !== undefined) await recordSent(session, replyId, state);
    }
  }

  /** 发失败的原因。对方的说明、来源的名称只有 owner 在自己的私聊里看得到，照发出这一刻的设置 */
  async function sendFailure(
    { target, quote, sent, fields }: ReplyState,
    notice: FailureNotice,
  ): Promise<void> {
    const withDetail = String(target.chatId) === current().owner;
    try {
      const id = await sender.sendNotice(
        target,
        replyFailureText(notice, { withDetail, redact }),
        quote,
      );
      if (typeof id === 'number') sent.push(id);
    } catch (error) {
      sendFailed('sendMessage', error, fields);
    }
  }

  /**
   * 告诉核心这次回复发出了哪几条，之后回复其中任何一条发 /dismiss 都认得出是它。流读完（回复已经写进历史）以后才调，
   * 早了核心找不到它；还在发的（被中止的那次投递）等它有结果。排着的指令、补的回复都在这之后。没记成只记日志
   */
  async function recordSent(session: Session, replyId: string, state: ReplyState): Promise<void> {
    await state.enqueue(async () => {});
    if (state.sent.length === 0) return;
    try {
      await session.conversation.recordSent(replyId, state.sent.map(String));
    } catch (error) {
      logger.error({ ...state.fields, error: describe(error) }, 'telegram.record_sent_failed');
    }
  }

  /** 读到了这个工具调用：等它的投递排进发送队列 */
  function reach(state: ReplyState, toolCallId: string): void {
    state.reached.add(toolCallId);
    state.waiters = state.waiters.filter((waiter) => {
      if (waiter.toolCallId !== toolCallId) return true;
      waiter.resolve();
      return false;
    });
  }

  /** 这次回复的流读完了：还在等的投递以内部错误结束（它们的工具调用再也读不到了） */
  function endReply(state: ReplyState): void {
    state.ended = true;
    for (const waiter of state.waiters) waiter.reject(new Error('这次回复已经结束'));
    state.waiters = [];
  }

  /** 等这个工具调用被读到；回复先结束了以内部错误结束，被中止时抛出中止的原因 */
  function reached(state: ReplyState, toolCallId: string, signal: AbortSignal): Promise<void> {
    if (state.reached.has(toolCallId)) return Promise.resolve();
    if (state.ended) return Promise.reject(new Error('这次回复已经结束'));
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        state.waiters = state.waiters.filter((waiter) => waiter !== entry);
        reject(signal.reason);
      };
      const entry = {
        toolCallId,
        resolve: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        reject: (error: unknown) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      };
      if (signal.aborted) return reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      state.waiters.push(entry);
    });
  }

  /**
   * 一组一组发文件（照发送的先后），每一组都引用这次回复引用的那条、发到同一个聊天和话题；说明文字只写在第一组
   * 上。发的时候显示上传的状态（见 files.ts 的 uploadAction），发完回到「正在输入」。一组发出记一行
   * telegram.files_sent（方法、几个文件、字节数、用时），失败记 telegram.send_failed（带方法），都不记文件名和说明
   * 文字；一组失败不影响后面的组。被中止（signal，或 Telegram 前端关闭）时原样抛出，后面的组不再发
   */
  async function sendGroups(
    state: ReplyState,
    activity: Activity,
    groups: ReadonlyArray<readonly TelegramUpload[]>,
    caption: string | undefined,
    signal: AbortSignal,
  ): Promise<FileGroupResult[]> {
    const stopped = AbortSignal.any([signal, stopping.signal]);
    const results: FileGroupResult[] = [];
    for (const [index, group] of groups.entries()) {
      stopped.throwIfAborted();
      const method = fileMethod(group);
      const release = activity.show(uploadAction(group));
      const startedAt = Date.now();
      try {
        const ids = await sender.sendFiles(state.target, group, {
          ...(index === 0 && caption !== undefined ? { caption } : {}),
          ...(state.quote === undefined ? {} : { replyTo: state.quote }),
          signal: stopped,
        });
        state.sent.push(...ids);
        logger.info(
          {
            ...state.fields,
            method,
            files: group.length,
            bytes: group.reduce((sum, file) => sum + file.data.length, 0),
            durationMs: Date.now() - startedAt,
          },
          'telegram.files_sent',
        );
        results.push({ sent: true });
      } catch (error) {
        if (stopped.aborted) throw stopped.reason ?? error;
        sendFailed(method, error, state.fields);
        state.unsent = true;
        results.push({
          sent: false,
          failure: error instanceof FileSendError ? error.failure : { kind: 'network' },
        });
      } finally {
        release();
      }
    }
    return results;
  }

  // 不属于哪个会话的后台任务（还没有会话的聊天里回的提示）：idle、close 等它们
  const background = new Set<Promise<unknown>>();
  function track(task: Promise<unknown>): void {
    background.add(task);
    void task.finally(() => background.delete(task));
  }

  /**
   * 指令结束（或不执行）时记一行 telegram.command：会话 id（还没有会话时是 chat id）、哪条指令、
   * 执行人的 id、结果、等了多久；开始执行过的还有执行了多久（到核心给出结果为止）；压缩、清空成功、
   * 核心给了上下文的大小时还有前后的 token（contextBefore、contextAfter，对估算准不准用）；/dismiss 的结果连同细分的
   * （见 DismissOutcome 的 kind、summary）；/usage 估算的还有总数和阈值（total、threshold）。不记正文，不记名字
   */
  function logCommand(
    command: { kind: TelegramCommand; by: Author; receivedAt: number; startedAt?: number },
    result: CommandOutcome | 'denied' | 'no-target' | 'stale' | 'closing',
    fields: object,
    endedAt = Date.now(),
  ): void {
    const { startedAt, receivedAt } = command;
    logger.info(
      {
        ...fields,
        command: command.kind,
        byId: command.by.id,
        result,
        waitedMs: (startedAt ?? endedAt) - receivedAt,
        ...(startedAt === undefined ? {} : { ranMs: endedAt - startedAt }),
      },
      'telegram.command',
    );
  }

  /**
   * 插件的一条指令（已过白名单、不是编辑）：过期的、正在关闭时的不执行，只记日志。不排队（不等这个会话的回复），
   * 马上在后台执行；这个聊天有会话时带上会话 id。执行完引用指令那条消息回一句：插件回的文字排版同她的回复，出错、
   * 到时、没有权限（仅限 owner 的，由指令的表判断）回固定的一句（普通消息）；中止了、正在关闭时不回。记一行
   * telegram.plugin_command：会话 id（没有会话时是 chat id）、哪条指令、执行人的 id、结果、执行了多久（没有权限的
   * 没有执行，不记）；不记参数和回的字
   */
  function onPluginCommand(
    { name, args }: PluginCommandMessage,
    raw: TelegramRaw,
    run: TelegramPluginCommands['run'],
  ): void {
    const chatId = String(raw.chat.id);
    const by = senderOf(raw)!;
    const log = (fields: object, result: string, ranMs?: number) =>
      logger.info(
        {
          ...fields,
          command: name,
          byId: by.id,
          result,
          ...(ranMs === undefined ? {} : { ranMs }),
        },
        'telegram.plugin_command',
      );
    const ageMs = Date.now() - raw.date * 1000;
    if (ageMs > current().staleMs) {
      log({ chatId, ageMinutes: Math.floor(ageMs / 60_000) }, 'stale');
      return;
    }
    if (closing) return log({ chatId }, 'closing');
    // 照收到时的设置
    const owner = isOwner(by);
    track(
      (async () => {
        const found = await storage.findConversation('telegram', chatId);
        const fields = found ? { conversationId: found.id } : { chatId };
        if (closing) return log(fields, 'closing');
        const startedAt = Date.now();
        const result = await run(name, {
          ...(found ? { conversationId: found.id } : {}),
          platform: 'telegram',
          args,
          author: by.name,
          isOwner: owner,
          signal: commandsStopping.signal,
        });
        const ranMs = Date.now() - startedAt;
        const outcome = result.ok
          ? 'done'
          : result.aborted
            ? 'aborted'
            : result.timedOut
              ? 'timeout'
              : result.denied
                ? 'denied'
                : 'failed';
        if (!closing && !(!result.ok && result.aborted)) {
          const target = targetOf(raw);
          if (!result.ok) await send(target, result.error, raw.message_id, fields);
          else if (result.text !== undefined) {
            await sendText(target, result.text, raw.message_id, fields);
          }
        }
        log(fields, outcome, outcome === 'denied' ? undefined : ranMs);
      })(),
    );
  }

  /** 从会话的指令队列里拿掉这一条（已经不在时什么都不做） */
  function dequeue(session: Session, command: QueuedCommand | QueuedDeletion): void {
    const index = session.commands.indexOf(command);
    if (index >= 0) session.commands.splice(index, 1);
  }

  /** 一条指令执行完了：看下一条能不能开始 */
  function commandDone(session: Session, command: QueuedCommand | QueuedDeletion): void {
    session.running = undefined;
    dequeue(session, command);
    runCommands(session);
  }

  /**
   * 收到一条指令（已过白名单、不是编辑）：过期的、正在关闭时的不执行，只记日志；群里的压缩、清空、移除不是 owner
   * 发的，和没有回复哪一条的 /dismiss，不排队，马上回一句；这个聊天还没有会话时不建会话，直接回提示；有会话时排进它
   * 的指令队列。不等执行完就返回
   */
  async function onCommand(kind: TelegramCommand, raw: TelegramRaw): Promise<void> {
    const chatId = String(raw.chat.id);
    // 执行人和记录消息时的发言人一样（见 senderOf）；parseCommand 已经看过有发送者
    const command = {
      kind,
      raw,
      by: senderOf(raw)!,
      receivedAt: Date.now(),
    };
    const ageMs = Date.now() - raw.date * 1000;
    if (ageMs > current().staleMs) {
      logCommand(command, 'stale', { chatId, ageMinutes: Math.floor(ageMs / 60_000) });
      return;
    }
    if (closing) return logCommand(command, 'closing', { chatId });
    // 当场就回的。照收到时的设置：排着的时候换了 owner 不影响它
    const refused =
      raw.chat.type !== 'private' && ownerCommandsInGroups.has(kind) && !isOwner(command.by)
        ? ({ result: 'denied', text: commandDeniedText } as const)
        : kind === 'dismiss' && repliedMessageId(raw) === undefined
          ? ({ result: 'no-target', text: noTargetText } as const)
          : undefined;
    if (refused) {
      const found = await storage.findConversation('telegram', chatId);
      const fields = found ? { conversationId: found.id } : { chatId };
      if (closing) return logCommand(command, 'closing', fields);
      track(
        (async () => {
          await send(targetOf(raw), refused.text, raw.message_id, fields);
          // 没有等：等了多久是 0
          logCommand(command, refused.result, fields, command.receivedAt);
        })(),
      );
      return;
    }
    // 这个聊天还没有会话（从没说过话）：不建会话，上下文本来就是空的
    const known = sessions.has(chatId) || (await storage.findConversation('telegram', chatId));
    if (closing) return logCommand(command, 'closing', { chatId });
    if (!known) {
      const done = { ...command, startedAt: Date.now() };
      // /usage：当前段还没有回复的那一种，各项都是 0（只有标题和正文）
      if (kind === 'usage') {
        track(
          (async () => {
            await sendUsage(targetOf(raw), emptyUsage, raw.message_id, { chatId });
            logCommand(done, 'no-reply', { chatId }, done.startedAt);
          })(),
        );
        return;
      }
      const result = (
        { compact: 'nothing-to-compact', clear: 'already-empty', dismiss: 'not-found' } as const
      )[kind];
      const text = result === 'not-found' ? dismissReply({ result }) : commandReplies[result];
      track(
        (async () => {
          await send(targetOf(raw), text, raw.message_id, { chatId });
          logCommand(done, result, { chatId }, done.startedAt);
        })(),
      );
      return;
    }
    const session = await sessionFor(raw);
    if (closing) {
      return logCommand(command, 'closing', { conversationId: session.conversationId });
    }
    session.commands.push({ ...command, abort: new AbortController() });
    runCommands(session);
  }

  /**
   * 会话空着（没有一轮回复在进行，最前面的指令也还没开始）时，开始排在最前面的指令。
   * 正在关闭时不开始
   */
  function runCommands(session: Session): void {
    if (closing) return;
    const first = session.commands[0];
    if (!first || first.startedAt !== undefined || session.round) return;
    execute(session, first);
  }

  /**
   * 执行一条指令：同步调用核心（这之前不 await，核心取到的界线就是这一刻的最后一条消息）；压缩
   * 期间对指令所在的聊天显示「正在输入」。结束后引用指令那条消息发一句提示（被中止、正在关闭时
   * 不发），再看下一条能不能开始
   */
  function execute(session: Session, command: QueuedCommand | QueuedDeletion): void {
    if (command.kind === 'deleted') return executeDeletion(session, command);
    if (command.kind === 'usage') return executeUsage(session, command);
    if (command.kind === 'dismiss') return executeDismiss(session, command);
    command.startedAt = Date.now();
    // 提示里的用时：从这里量到核心给出结果（用量尾部的那个时钟）
    const ranFrom = now();
    const fields = { conversationId: session.conversationId };
    const target = targetOf(command.raw);
    let running: Promise<CompactOutcome | ClearOutcome>;
    try {
      running =
        command.kind === 'compact'
          ? session.conversation.compact({ by: command.by, abortSignal: command.abort.signal })
          : session.conversation.clear({ by: command.by });
    } catch (error) {
      running = Promise.reject(error);
    }
    const typing = command.kind === 'compact' ? keepTyping(target, fields) : undefined;
    session.running = (async () => {
      try {
        let outcome: CommandOutcome;
        // 成功时画提示用的数（见 context-notice.ts）
        let notice: ContextNotice | undefined;
        // 失败的详情只进日志：压缩的核心已经记了 summary.failed，清空的记在指令的那一行
        let failure: object = {};
        try {
          const done = await running;
          outcome = done.result;
          notice = noticeOf(done, now() - ranFrom);
        } catch (error) {
          outcome = 'failed';
          if (command.kind === 'clear') failure = { error: describe(error) };
          reportBusy(error, command, fields);
        } finally {
          typing?.stop();
        }
        const endedAt = Date.now();
        // 压缩、清空成功、用量尾部开着：画出上下文前后的大小；别的情况只发固定的一句。
        // 被中止（关闭时）、正在关闭时都不发
        const replyTo = command.raw.message_id;
        if (notice && current().usage && !closing) {
          await sendNotice(target, notice, replyTo, fields);
        } else {
          const text =
            outcome === 'failed'
              ? failedReplies[command.kind]
              : outcome === 'aborted'
                ? undefined
                : commandReplies[outcome];
          if (text !== undefined && !closing) await send(target, text, replyTo, fields);
        }
        const context = notice?.context && {
          contextBefore: notice.context.before,
          contextAfter: notice.context.after,
        };
        logCommand(command, outcome, { ...fields, ...failure, ...context }, endedAt);
      } finally {
        commandDone(session, command);
      }
    })();
  }

  /** 正忙：按排队的规矩不该发生（一轮回复还没结束时指令只会等着），另记一行 */
  function reportBusy(
    error: unknown,
    command: QueuedCommand | QueuedDeletion,
    fields: object,
  ): void {
    if (!(error instanceof ConversationBusyError)) return;
    logger.error(
      { ...fields, command: command.kind, reason: error.reason },
      'telegram.command_busy',
    );
  }

  /**
   * 执行 /dismiss：把被回复的那条移出上下文，引用指令那条消息回一句（见 dismissReply）；核心出错时回「移除失败」，
   * 详情只进日志。不显示「正在输入」；正在关闭时不发。结束后看下一条能不能开始
   */
  function executeDismiss(session: Session, command: QueuedCommand): void {
    command.startedAt = Date.now();
    const fields = { conversationId: session.conversationId };
    session.running = (async () => {
      try {
        let outcome: DismissOutcome | undefined;
        let failure: object = {};
        try {
          outcome = await session.conversation.dismiss({
            // 没有回复哪一条的，收到时已经回掉了
            platformMessageId: String(repliedMessageId(command.raw)),
            by: command.by,
          });
        } catch (error) {
          failure = { error: describe(error) };
          reportBusy(error, command, fields);
        }
        const endedAt = Date.now();
        if (!closing) {
          const text = outcome ? dismissReply(outcome) : failedReplies.dismiss;
          await send(targetOf(command.raw), text, command.raw.message_id, fields);
        }
        logCommand(
          command,
          outcome?.result ?? 'failed',
          { ...fields, ...failure, ...outcome },
          endedAt,
        );
      } finally {
        commandDone(session, command);
      }
    })();
  }

  /** 在 Telegram 上全部删掉了的消息移出上下文。没移成只记日志，不补；结束后看下一条能不能开始 */
  function executeDeletion(session: Session, deletion: QueuedDeletion): void {
    deletion.startedAt = Date.now();
    const fields = { conversationId: session.conversationId };
    session.running = (async () => {
      try {
        const { messageIds, by } = deletion;
        await session.conversation.dismissDeleted({ messageIds, by });
      } catch (error) {
        reportBusy(error, deletion, fields);
        logger.error({ ...fields, error: describe(error) }, 'telegram.message_dismiss_failed');
      } finally {
        commandDone(session, deletion);
      }
    })();
  }

  /**
   * 执行 /usage（ADR-0026）：向核心要现在上下文的占用（只读，不显示「正在输入」），引用指令那条消息回一条画好的
   * 消息（见 usage-notice.ts）；核心出错时回「上下文用量读取失败」，详情只进日志。正在关闭时不发。不受用量尾部的
   * 开关管。结束后看下一条能不能开始
   */
  function executeUsage(session: Session, command: QueuedCommand): void {
    command.startedAt = Date.now();
    const fields = { conversationId: session.conversationId };
    const target = targetOf(command.raw);
    session.running = (async () => {
      try {
        let usage: ContextUsage | undefined;
        let failure: object = {};
        try {
          usage = await session.conversation.contextUsage();
        } catch (error) {
          failure = { error: describe(error) };
        }
        const endedAt = Date.now();
        const replyTo = command.raw.message_id;
        if (!closing) {
          if (usage) await sendUsage(target, usage, replyTo, fields);
          else await send(target, failedReplies.usage, replyTo, fields);
        }
        const outcome: CommandOutcome =
          usage === undefined ? 'failed' : usage.kind === 'estimated' ? 'shown' : 'no-reply';
        const totals =
          usage?.kind === 'estimated'
            ? {
                total: usage.total,
                ...(usage.threshold === undefined ? {} : { threshold: usage.threshold }),
              }
            : {};
        logCommand(command, outcome, { ...fields, ...failure, ...totals }, endedAt);
      } finally {
        commandDone(session, command);
      }
    })();
  }

  /**
   * 发 /usage 的回复（见 usage-notice.ts）：富文本开着时先试富文本消息，退路同回复（见 tryRich）；改发、富文本
   * 关着时发同样内容的普通消息（entities 标格式）。发送失败只记日志
   */
  async function sendUsage(
    target: ChatTarget,
    usage: ContextUsage,
    replyTo: number,
    fields: object,
  ): Promise<void> {
    if ((await tryRich(target, () => usageNoticeRich(usage), replyTo, fields)) !== 'plain') return;
    const plain = usageNoticePlain(usage);
    await send(target, plain.text, replyTo, fields, plain.entities);
  }

  /**
   * 压缩、清空成功时画提示要用的数；别的结果（没有可压缩的、已经是空的、被中止）为 undefined。
   * elapsedMs 是压缩的用时（清空不显示）
   */
  function noticeOf(
    done: CompactOutcome | ClearOutcome,
    elapsedMs: number,
  ): ContextNotice | undefined {
    if (done.result === 'compacted') {
      const { messages, summaryTokens, context, threshold, memory } = done;
      return { kind: 'compact', messages, summaryTokens, context, threshold, memory, elapsedMs };
    }
    if (done.result === 'cleared') {
      const { messages, context, threshold } = done;
      return { kind: 'clear', messages, context, threshold };
    }
    return undefined;
  }

  /**
   * 发压缩、清空成功的提示（见 context-notice.ts）：富文本开着时先试富文本消息，退路同回复（见 tryRich）；
   * 改发、富文本关着时发同样内容的普通消息（entities 标格式）。发送失败只记日志
   */
  async function sendNotice(
    target: ChatTarget,
    notice: ContextNotice,
    replyTo: number,
    fields: object,
  ): Promise<void> {
    if ((await tryRich(target, () => contextNoticeRich(notice), replyTo, fields)) !== 'plain') {
      return;
    }
    const plain = contextNoticePlain(notice);
    await send(target, plain.text, replyTo, fields, plain.entities);
  }

  /**
   * 从现在起显示「正在输入」，每隔一段时间重发，直到 stop。show 换成发文件时的状态（马上发一次，之后照同样的
   * 间隔重发），收回以后马上回到「正在输入」（或还没收回的上一个状态）。发送失败一轮只记一条日志
   */
  function keepTyping(target: ChatTarget, fields: object): Activity {
    let failed = false;
    let stopped = false;
    const actions: ChatAction[] = [];
    const typing = () => {
      if (stopped) return;
      const action = actions.at(-1);
      const sending =
        action === undefined ? sender.typing(target) : sender.chatAction(target, action);
      sending.catch((error: unknown) => {
        // 网络不通时每次都会失败，一轮只记一条
        if (failed) return;
        failed = true;
        logger.warn(
          { ...fields, method: 'sendChatAction', error: describeFailure(error, redact) },
          'telegram.send_failed',
        );
      });
    };
    typing();
    const timer = setInterval(typing, typingIntervalMs);
    timer.unref();
    return {
      stop() {
        stopped = true;
        clearInterval(timer);
      },
      show(action) {
        actions.push(action);
        typing();
        let shown = true;
        return () => {
          if (!shown) return;
          shown = false;
          actions.splice(actions.lastIndexOf(action), 1);
          typing();
        };
      },
    };
  }

  /**
   * 存储里的会话对应哪个聊天：Telegram 的会话、平台 id 是能当 chat id 的整数时给出 chatId，
   * 否则（别的平台、没有平台 id）没有
   */
  async function chatOf(conversationId: string) {
    const overview = await storage.overview(conversationId, { textChars: 0 });
    const id = overview?.platform === 'telegram' ? overview.platformConversationId : undefined;
    const chatId = id !== undefined && Number.isSafeInteger(Number(id)) ? id : undefined;
    return { overview, chatId };
  }

  /**
   * 到点时找 bot 里这个群的会话，还没有时打开（服务刚启动、这个群还没人说话），和群里来消息时
   * 用同一张表。正在关闭时不再打开，为 undefined
   */
  async function sessionById(
    conversationId: string,
    chatId: string,
    title: string | undefined,
  ): Promise<Session | undefined> {
    const session = sessions.get(chatId);
    if (session) return session;
    if (closing) return undefined;
    // 到点按现在的时间：创建时补做漏掉的空闲切段（会话管理里多半已经打开，这时不起作用）
    return remember(
      chatId,
      open(conversationId, { checkIdleOnCreate: true }).then((conversation) =>
        newSession(conversationId, chatId, conversation, title),
      ),
    );
  }

  /**
   * 一步的文字拆成几条：
   * - 富文本开着、服务端也认识这个接口：按 Markdown 转成块（markdown.ts），按富文本消息的上限在顶层的块之间
   *   装成几条（split.ts 的 splitRich）；单独一个块就超限、层数超了的，单独一条发它的原文。转出来一个块都没有
   *   （比如只有链接定义）时整段原文发普通消息；
   * - 富文本关着，或者已经知道服务端不认识这个接口：整段原文一条普通消息（发的时候满 4096 拆）
   */
  function piecesOf(text: string): RichPiece[] {
    if (!richAvailable()) return [{ raw: text }];
    const parts = markdownBlocks(text);
    return parts.length ? splitRich(parts) : [{ raw: text }];
  }

  /**
   * 发一条（见 piecesOf）。有块的先试富文本消息（见 tryRich），有尾部时块的最后加分隔线和下标的一行。
   * 没有块的（退路）、改发的，都是原文的普通消息，见 sendPlain。日志不带正文。返回是否发出
   */
  async function deliver(
    target: ChatTarget,
    piece: RichPiece,
    {
      replyTo,
      footer,
      fields,
      ids,
    }: { replyTo?: number; footer?: string; fields: object; ids?: number[] },
  ): Promise<boolean> {
    const blocks = piece.rich;
    if (blocks) {
      const tried = await tryRich(target, () => richMessage(blocks, footer), replyTo, fields, ids);
      if (tried !== 'plain') return tried === 'sent';
    }
    return sendPlain(target, piece.raw, { replyTo, footer, fields, ids });
  }

  /**
   * 富文本开着、而且还没发现服务端不认识这个接口时，先试富文本消息：
   * - 发出了：sent；
   * - Telegram 拒收这一条：plain（改发普通消息），记 telegram.rich_fallback；下一条照常先试富文本；
   * - 服务端不认识这个接口：plain，之后都直接发普通消息，telegram.rich_unavailable 只记一次；
   * - 别的失败：failed，和普通消息发送失败一样只记日志，不改发、不重试。
   * 富文本关着（或已知服务端不认识）时直接是 plain。日志不带正文
   */
  async function tryRich(
    target: ChatTarget,
    message: () => InputRichMessage,
    replyTo: number | undefined,
    fields: object,
    ids?: number[],
  ): Promise<'sent' | 'failed' | 'plain'> {
    if (!richAvailable()) return 'plain';
    try {
      const id = await sender.sendRich(target, message(), replyTo);
      if (ids && typeof id === 'number') ids.push(id);
      return 'sent';
    } catch (error) {
      if (!(error instanceof RichMessageError)) {
        sendFailed('sendRichMessage', error, fields);
        return 'failed';
      }
      if (error.kind === 'rejected') {
        logger.warn(
          { ...fields, reason: 'rejected', error: describe(error.cause) },
          'telegram.rich_fallback',
        );
      } else if (!richUnsupported) {
        // 几个会话同时在发时可能都碰上，只有第一个记
        richUnsupported = true;
        logger.warn({ ...fields, error: describe(error.cause) }, 'telegram.rich_unavailable');
      }
      return 'plain';
    }
  }

  /** 一段文字照她的回复排版发出（见 piecesOf、deliver），第一条引用 replyTo；有一条没发出就不再发后面的 */
  async function sendText(
    target: ChatTarget,
    text: string,
    replyTo: number,
    fields: object,
  ): Promise<void> {
    for (const [index, piece] of piecesOf(text).entries()) {
      const sent = await deliver(target, piece, {
        replyTo: index === 0 ? replyTo : undefined,
        fields,
      });
      if (!sent) break;
    }
  }

  /**
   * 原文发普通消息：满 4096 拆成几段，第一段引用 replyTo，尾部是最后一段末尾斜体的一行（加上尾部超过
   * 上限时，尾部单独成一条，不引用）。全是空白的段不发。返回是否都发出了
   */
  async function sendPlain(
    target: ChatTarget,
    text: string,
    {
      replyTo,
      footer,
      fields,
      ids,
    }: { replyTo?: number; footer?: string; fields: object; ids?: number[] },
  ): Promise<boolean> {
    const chunks = splitMessage(text).filter((chunk) => chunk.trim());
    for (const [index, chunk] of chunks.entries()) {
      const quoted = index === 0 ? replyTo : undefined;
      const last = index === chunks.length - 1;
      if (!last || footer === undefined) {
        if (!(await send(target, chunk, quoted, fields, undefined, ids))) return false;
        continue;
      }
      const withFooter = plainWithFooter(chunk, footer);
      if (withFooter.text.length <= telegramMessageLimit) {
        return send(target, withFooter.text, quoted, fields, withFooter.entities, ids);
      }
      if (!(await send(target, chunk, quoted, fields, undefined, ids))) return false;
      const alone = plainWithFooter('', footer);
      return send(target, alone.text, undefined, fields, alone.entities, ids);
    }
    return true;
  }

  /**
   * 发一条普通消息，entities 是格式标记（尾部的斜体，压缩、清空的提示；没有时不带格式标记）。发送失败只记
   * 日志，不重试；返回是否发出
   */
  async function send(
    target: ChatTarget,
    text: string,
    replyTo: number | undefined,
    fields: object,
    entities?: readonly MessageEntity[],
    ids?: number[],
  ): Promise<boolean> {
    try {
      const id = await sender.send(target, text, replyTo, entities);
      if (ids && typeof id === 'number') ids.push(id);
      return true;
    } catch (error) {
      sendFailed('sendMessage', error, fields);
      return false;
    }
  }

  function sendFailed(method: string, error: unknown, fields: object): void {
    logger.warn(
      { ...fields, method, error: describeFailure(error, redact) },
      'telegram.send_failed',
    );
  }

  return {
    /**
     * 处理一条原始消息（相册由适配器攒齐后只派发一条，各条由 albumOf 取回）。
     * 等到记录完成才返回，等待与回复在后台进行；从不抛错。
     * 指令（`/compact`、`/clear`、`/dismiss`、`/usage`，见 parseCommand）不记录：等这个会话一整轮回复（等待合并、
     * 回复中、补回复）结束再执行，同一个会话的按先后一个个执行，结束后引用指令发一句提示。
     * 排进队列就返回，不等执行完（适配器按聊天排队处理，压缩期间这个群的消息照常记录）。群里的 `/compact`、
     * `/clear`、`/dismiss` 只有 owner 能用，别人发的不排队，马上回一句（见 onCommand）。
     * 插件的指令（见 parsePluginCommand）同样不记录、不触发，不排队，在后台马上执行（见 onPluginCommand）
     */
    async handle(raw: TelegramRaw): Promise<void> {
      try {
        // 相册先取回各条（白名单外的也要取走）；编辑只改那一条
        const raws = raw.media_group_id && raw.edit_date === undefined ? albumOf(raw) : [raw];
        // 白名单照这条消息进来时的
        if (!isAllowed(raw, current())) {
          logger.info(
            {
              chatType: raw.chat.type,
              chatId: String(raw.chat.id),
              // 群里是谁发的不记：那些人没有私聊过 bot
              ...(raw.chat.type === 'private' && { userId: raw.from && String(raw.from.id) }),
            },
            'telegram.ignored',
          );
          return;
        }
        if (raw.edit_date !== undefined) {
          await edit(raw);
          return;
        }
        reportAvatars(raw);
        // 指令：不写进历史、不触发回复、不参与等待合并；在判断触发之前拦下（群里的 /clear@本bot
        // 带着对 bot 的 @，会被当成「@助手」）
        const command = parseCommand(raw, bot());
        if (command) {
          await onCommand(command, raw);
          return;
        }
        // 插件的指令（ADR-0030）：同样不记录、不触发；不排队，马上执行
        const pluginCommand = commands && parsePluginCommand(raw, bot(), commands.has);
        if (pluginCommand) {
          onPluginCommand(pluginCommand, raw, commands.run);
          return;
        }
        const session = await sessionFor(raw);
        await syncTitle(session, raw);
        const fields = { conversationId: session.conversationId };
        const received = await toAppendInput(raws, {
          download,
          stored: lateImages.stored,
          health: downloadHealth,
          timing: downloadTiming,
          ...downloadUntil(raw),
          // 只记文件种类、大小和失败的原因：文件地址含 token
          onDownloadFailed: (image, failure) =>
            logger.warn(
              {
                ...fields,
                kind: image.kind,
                size: image.size,
                ...(failure.reason === 'timeout' ? { timedOut: true } : {}),
                ...failure,
              },
              'telegram.download_failed',
            ),
          onImageRejected: (image, size) =>
            logger.warn({ ...fields, kind: image.kind, size }, 'telegram.image_rejected'),
          onMotionFailed: (failure) =>
            logger.warn({ ...fields, ...failure }, 'telegram.sticker_motion_failed'),
          onRichUnreadable: (error) => richUnreadable(fields, raw, error),
          // 认出被回复的是不是洛璃自己的消息
          bot: bot(),
        });
        if (!received) return;
        const { late, ...input } = received;
        // 写入期间她可能正好开始回复，前后各看一次
        const markUnseen = () => {
          for (const { message_id } of raws) session.round?.current?.unseen.add(message_id);
        };
        let message: Awaited<ReturnType<BotConversation['append']>>;
        try {
          markUnseen();
          message = await session.conversation.append(input);
          markUnseen();
        } catch (error) {
          // Telegram 重发了已经处理过的更新（如进程在确认前退出）：已记录过，也已按当时的状态回复过
          if (!(error instanceof DuplicateMessageError)) throw error;
          logger.info({ ...fields, messageId: input.platformMessageId }, 'telegram.duplicate');
          return;
        }
        // 相册任一条触发即整条触发，回复引用相册的第一条
        const [first] = raws as [TelegramRaw, ...TelegramRaw[]];
        keepImages(first, message, late);
        noteLate(session, first, input.author.id);
        // 唤醒词、过期时限照判断这一刻的
        const { wakeWords, staleMs } = current();
        let trigger = raws.some((r) => isTriggered(r, { bot: bot(), wakeWords }))
          ? first
          : undefined;
        // 太久以前的触发（如离线期间积压的）：只记录，不回复，也不发「正在输入」
        const ageMs = Date.now() - first.date * 1000;
        if (trigger && ageMs > staleMs) {
          logger.info(
            {
              ...fields,
              chatId: String(raw.chat.id),
              messageId: input.platformMessageId,
              ageMinutes: Math.floor(ageMs / 60_000),
            },
            'telegram.stale',
          );
          trigger = undefined;
        }
        onMessage(
          session,
          trigger && {
            kind: 'message',
            raw: trigger,
            // 相册的发言人与消息 id 取第一条，和回复引用的是同一条
            trigger: {
              author: input.author,
              messageId: message.id,
              platformMessageId: input.platformMessageId,
              // 来源认不认得出都算转发
              ...(raws.some((r) => r.forward_origin !== undefined) ? { forwarded: true } : {}),
            },
          },
        );
      } catch (error) {
        logger.error(
          { chatId: String(raw.chat.id), error: describe(error) },
          'telegram.handle_failed',
        );
      }
    },

    /**
     * 任务服务问：这个会话现在还收不收任务到点（ADR-0014）。照白名单答：群看群的白名单，私聊看
     * 用户的白名单；会话不是 Telegram 的、取不到 chat id 的也算不收。正在关闭不算不收（那是服务
     * 要停了），照样答白名单。不收时任务服务把这次到点的任务取消，不写事件
     */
    async accepts(conversationId: string): Promise<boolean> {
      const { chatId } = await chatOf(conversationId);
      return chatId !== undefined && isAllowedChat(chatId, current());
    },

    /**
     * 发文件（ADR-0024，核心服务的发送文件的工具在执行时交来）：发到这个会话正在进行的那次回复的聊天和话题，
     * 每一组都引用那次回复引用的那条。先等这次工具调用在回复流里被读到（它之前的话排进了发送队列），再把这次的
     * 文件排进同一个队列：文件一定在那些话后面发出，同一次回复里的几次投递一个一个发、不交错。返回每一组发没
     * 发出（见 sendGroups）。「自行决定」的回复里先攒着、马上返回全部发出，流结束时再照先后发（回了标记、被中止
     * 时都不发）。被中止（signal、Telegram 前端关闭）时原样抛出；会话不是这里打开的、此刻没有进行中的回复时
     * 以内部错误结束（核心服务里走不到）
     */
    async deliverFiles(conversationId: string, delivery: FileDelivery): Promise<FileGroupResult[]> {
      const session = byConversation.get(conversationId);
      const round = session?.round;
      const state = round?.current;
      if (!round || !state) throw new Error(`会话 ${conversationId} 此刻没有进行中的回复`);
      const { toolCallId, groups, caption, signal } = delivery;
      if (toolCallId !== undefined) await reached(state, toolCallId, signal);
      signal.throwIfAborted();
      if (state.decide) {
        state.kept.push({ kind: 'files', groups, ...(caption === undefined ? {} : { caption }) });
        return groups.map(() => ({ sent: true }));
      }
      return state.enqueue(() => sendGroups(state, round.activity, groups, caption, signal));
    },

    /**
     * 在这个会话正在进行的那次回复的发送队列里做一件事（发确认按钮，ADR-0048）：和发文件一样，这次工具调用之前的话先
     * 发出去。发的东西不算这次回复发的（不进 recordSent）。开始做之前被中止时抛出中止的原因
     */
    async inReply<T>(
      conversationId: string,
      { toolCallId, signal }: { toolCallId?: string; signal: AbortSignal },
      task: (target: ChatTarget, quote: number | undefined) => Promise<T>,
    ): Promise<T> {
      const state = byConversation.get(conversationId)?.round?.current;
      if (!state) throw new Error(`会话 ${conversationId} 此刻没有进行中的回复`);
      if (toolCallId !== undefined) await reached(state, toolCallId, signal);
      return state.enqueue(async () => {
        signal.throwIfAborted();
        return task(state.target, state.quote);
      });
    },

    /** 这个会话正在进行的那次回复开始以后才来的消息（编号） */
    unseen(conversationId: string): ReadonlySet<number> {
      return byConversation.get(conversationId)?.round?.current?.unseen ?? new Set();
    },

    /**
     * 在 Telegram 上删掉了几条消息（ADR-0048）：马上记下删的是哪几个编号，再排进指令队列，等进行中的回复全部说完，把全部
     * 删掉了的移出上下文。正在关闭时不排。不抛错
     */
    async deleted(
      conversationId: string,
      deleted: readonly DeletedMessage[],
      by: Author,
    ): Promise<void> {
      const session = byConversation.get(conversationId);
      if (!session || deleted.length === 0) return;
      try {
        await session.conversation.recordDeleted(deleted);
      } catch (error) {
        logger.error({ conversationId, error: describe(error) }, 'telegram.message_dismiss_failed');
        return;
      }
      if (closing) return;
      session.commands.push({
        kind: 'deleted',
        messageIds: deleted.map(({ messageId }) => messageId),
        by,
      });
      runCommands(session);
    },

    /**
     * 开始准备发文件（ADR-0024，核心服务的 send_file 开始下载时）：这个会话正在回复时显示 upload_document（还不知道
     * 文件的类型），返回收回的函数。「自行决定」的回复里不显示（照旧只有「正在输入」）；没有进行中的回复时什么都
     * 不做
     */
    prepareFiles(conversationId: string): () => void {
      const round = byConversation.get(conversationId)?.round;
      if (!round?.current || round.current.decide) return () => {};
      return round.activity.show('upload_document');
    },

    /**
     * 任务到点（ADR-0010）：事件已经写进会话，当作一次触发，走等待合并那一套（空闲时等待合并，
     * 等待中并进这一轮，回复中这次发出后再回复一次），回复引用最后一个任务的来源消息。
     * 发到会话的平台 id（chat id）那个群。以下情况不回复，只记一行 telegram.due_skipped
     * （会话 id、任务 id、原因），事件已经在历史里，不撤回：
     * - no_chat：会话不是 Telegram 的，或者取不到 chat id；
     * - not_allowed：这个群（私聊则那个用户）现在不在白名单里。任务服务到点前先问过 accepts，
     *   不收的已经取消、不会走到这里；这一条留着兜底；
     * - closing：正在关闭，不再开始新的一轮。
     * 过期触发的规则只管群里来的消息，这里不看。马上返回，不等合并、不等回复：
     * 任务服务里排着的建任务、取消任务都在等它。从不抛错
     */
    due({ conversationId, tasks, seq }: TelegramDue): void {
      const fields = { conversationId, tasks: tasks.map((task) => task.id) };
      const skip = (reason: 'no_chat' | 'not_allowed' | 'closing', extra: object = {}) =>
        logger[reason === 'no_chat' ? 'warn' : 'info'](
          { ...fields, reason, ...extra },
          'telegram.due_skipped',
        );
      void (async () => {
        if (closing) return skip('closing');
        const { overview, chatId } = await chatOf(conversationId);
        if (chatId === undefined) return skip('no_chat', { platform: overview?.platform });
        if (!isAllowedChat(chatId, current())) return skip('not_allowed');
        const session = await sessionById(conversationId, chatId, overview?.title);
        if (!session || closing) return skip('closing');
        logger.info(fields, 'telegram.due');
        const source = tasks.at(-1)?.platformMessageId;
        onMessage(session, {
          kind: 'due',
          target: { chatId: Number(chatId) },
          tasks: tasks.map(({ id, ref, action, event, plugin, decide }) => ({
            id,
            ref,
            action,
            ...(event ? { event } : {}),
            ...(plugin !== undefined ? { plugin } : {}),
            ...(decide ? { decide } : {}),
          })),
          seq,
          quote: source !== undefined && /^\d+$/.test(source) ? Number(source) : undefined,
        });
      })().catch((error: unknown) => {
        logger.error({ ...fields, error: describe(error) }, 'telegram.due_failed');
      });
    },

    /**
     * 打开白名单内还没打开的已知会话，核心按现在的时间补做漏掉的空闲切段。
     * 在离线积压（含相册）处理完之后调用：积压里的会话已经打开，按消息之间的间隔判断。
     * 返回打开成功的个数；一个会话打开失败只记一行，不影响别的，这个群下一条消息再试
     */
    async openKnown(): Promise<number> {
      if (closing) return 0;
      const known = await storage.listConversations('telegram');
      // 读列表期间开始关闭了
      if (closing) return 0;
      const opening: Array<Promise<boolean>> = [];
      // 照这时的白名单
      const { chats, users } = current();
      for (const { id, platformConversationId, title } of known) {
        if (!platformConversationId || sessions.has(platformConversationId)) continue;
        // 已移出白名单的聊天收不到消息，不必为它补做摘要
        if (!chats.has(platformConversationId) && !users.has(platformConversationId)) continue;
        const session = remember(
          platformConversationId,
          open(id, { checkIdleOnCreate: true }).then((conversation) =>
            newSession(id, platformConversationId, conversation, title),
          ),
        );
        opening.push(
          session.then(
            () => true,
            (error: unknown) => {
              logger.error(
                { conversationId: id, chatId: platformConversationId, error: describe(error) },
                'telegram.catch_up_failed',
              );
              return false;
            },
          ),
        );
      }
      const opened = (await Promise.all(opening)).filter(Boolean).length;
      // 积压里的消息正在打开的会话也等它们打开好（失败的由处理那条消息的地方记）
      await openedSessions();
      return opened;
    },

    /**
     * 设置改了（ADR-0016）：现取一次。各项本来就在用到时现取，这里只为看到富文本由关改成开（关和开之间
     * 没有发过消息时也看得到），清掉「服务端不认识富文本接口」的标记
     */
    settingsChanged(): void {
      current();
    },

    /**
     * 插件经 ctx.telegram 发一段文字（ADR-0030）：照她的回复排版（见 piecesOf，富文本的开关照旧），第一条引用
     * replyTo。只对白名单里的群和私聊（照此刻的设置）；正在关闭时不发。不进历史，她看不到。返回发出的消息 id
     * （按先后；拿不到 id 的不在里面）；第一条就没发出时失败。日志同发送失败，不记正文。
     * 登录通知（ADR-0034）也走这里：plain 时照原文发普通消息（不按 Markdown 转：通行密钥的名字里的符号照原样），
     * 日志里记 from: login-notify
     */
    async post(
      chatId: string,
      text: string,
      replyTo?: number,
      options?: { plain?: boolean },
    ): Promise<{ ok: true; messageIds: number[] } | { ok: false; reason: PluginSendFailure }> {
      if (closing) return { ok: false, reason: 'closing' };
      if (!isAllowedChat(chatId, current())) return { ok: false, reason: 'not-allowed' };
      const ids: number[] = [];
      const fields = { chatId, from: options?.plain ? 'login-notify' : 'plugin' };
      const pieces: RichPiece[] = options?.plain ? [{ raw: text }] : piecesOf(text);
      let sent = 0;
      for (const [index, piece] of pieces.entries()) {
        const done = await deliver({ chatId: Number(chatId) }, piece, {
          replyTo: index === 0 ? replyTo : undefined,
          fields,
          ids,
        });
        if (!done) break;
        sent++;
      }
      return sent > 0 ? { ok: true, messageIds: ids } : { ok: false, reason: 'failed' };
    },

    /** 插件经 ctx.telegram 编辑 bot 发过的一条消息（纯文本，ADR-0030）：白名单、关闭的规矩同 post */
    async editText(
      chatId: string,
      messageId: number,
      text: string,
    ): Promise<{ ok: true } | { ok: false; reason: PluginSendFailure }> {
      if (closing) return { ok: false, reason: 'closing' };
      if (!isAllowedChat(chatId, current())) return { ok: false, reason: 'not-allowed' };
      try {
        await sender.editText(chatId, messageId, text);
        return { ok: true };
      } catch (error) {
        sendFailed('editMessageText', error, { chatId, from: 'plugin' });
        return { ok: false, reason: 'failed' };
      }
    },

    /** 插件经 ctx.telegram 删掉 bot 发过的一条消息（ADR-0030）：白名单、关闭的规矩同 post */
    async remove(
      chatId: string,
      messageId: number,
    ): Promise<{ ok: true } | { ok: false; reason: PluginSendFailure }> {
      if (closing) return { ok: false, reason: 'closing' };
      if (!isAllowedChat(chatId, current())) return { ok: false, reason: 'not-allowed' };
      try {
        await sender.remove(chatId, messageId);
        return { ok: true };
      } catch (error) {
        sendFailed('deleteMessage', error, { chatId, from: 'plugin' });
        return { ok: false, reason: 'failed' };
      }
    },

    /** 等待中与回复中的、排着的指令都结束（测试用） */
    async idle(): Promise<void> {
      for (const session of await openedSessions()) {
        // 一轮结束时会开始排着的指令，指令执行完又可能轮到下一条
        while (session.round || session.running) {
          await Promise.all([session.round?.done, session.running]);
        }
      }
      await Promise.all(background);
    },

    /**
     * 关闭：不再开始新的一轮与指令；等待中的直接放弃；还在等的指令丢掉（不执行、不发提示），
     * 进行中的压缩马上中止（不发提示），进行中的清空照常做完；回复中的最多等 graceMs，仍未完成的
     * 中止（不发出）；等进行中的指令结束，再关闭各会话（中止进行中的摘要）
     */
    async close(graceMs = 10_000): Promise<void> {
      closing = true;
      commandsStopping.abort();
      for (const stop of stopListening) stop?.();
      const opened = await openedSessions();
      for (const session of opened) {
        for (const command of [...session.commands]) {
          // 进行中的：压缩马上中止，别的不理会这个信号、照常做完
          if (command.startedAt !== undefined) {
            if (command.kind !== 'deleted') command.abort.abort();
            continue;
          }
          dequeue(session, command);
          if (command.kind !== 'deleted') {
            logCommand(command, 'closing', { conversationId: session.conversationId });
          }
        }
        // 放弃等待中的一轮：正在关闭，不会因此开始排着的指令
        if (session.round?.state === 'waiting') endRound(session, session.round);
      }
      const rounds = Promise.all(opened.map((session) => session.round?.done));
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        rounds,
        new Promise((resolve) => {
          timer = setTimeout(resolve, graceMs);
        }),
      ]);
      clearTimeout(timer);
      stopping.abort();
      await rounds;
      await Promise.all([...opened.map((session) => session.running), ...background]);
      await Promise.all(opened.map((session) => session.conversation.close()));
    },
  };
}

/** 这几次触发是哪几个人（没有 id 的不算） */
function authorsOf(triggers: readonly Trigger[]): string[] {
  return [...new Set(triggers.flatMap(({ author }) => author.id ?? []))];
}

/** 回复发到触发消息所在的聊天；论坛群里回到它所在的话题 */
function targetOf(trigger: TelegramRaw): ChatTarget {
  return {
    chatId: trigger.chat.id,
    messageThreadId: trigger.is_topic_message ? trigger.message_thread_id : undefined,
  };
}

/** 一次工具调用在回复流里的头一个段：参数开始流出、完整的调用、或不合规的调用 */
function startsToolCall(
  chunk: MessageChunk,
): chunk is Extract<
  MessageChunk,
  { type: 'tool-input-start' | 'tool-input-available' | 'tool-input-error' }
> {
  return (
    chunk.type === 'tool-input-start' ||
    chunk.type === 'tool-input-available' ||
    chunk.type === 'tool-input-error'
  );
}

// 只取错误的类型与消息，不把原始对象交给日志（可能带请求正文）
function describe(error: unknown): { type?: string; message: string } {
  return error instanceof Error
    ? { type: error.name, message: error.message }
    : { message: String(error) };
}
