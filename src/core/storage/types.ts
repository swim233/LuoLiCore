import type { FailureKind } from '../failure.js';
import type { Author, ConversationEvent, Message, StickerMark, Trigger } from '../message.js';

/** 序号区间：from 起（含）到 before 之前（不含），不给的一端不限 */
export type SeqRange = { from?: number; before?: number };

/**
 * 段的开始原因。first：会话开始；idle：空闲太久；compress：上下文太长，自动压缩；content-filter：排在前面的来源连着因为内容
 * 过滤拒收，自动压缩（见 refusals.ts）；manual：有人手动压缩；clear：有人清空了上下文（这一段没有摘要）
 */
export type SegmentReason = 'first' | 'idle' | 'compress' | 'content-filter' | 'manual' | 'clear';

/** 会话中连续的一段：从 startSeq 起，到下一段的 startSeq 之前（ADR-0004、ADR-0005） */
export type Segment = {
  startSeq: number;
  startReason: SegmentReason;
  /** 段开始时会话标题的快照；一段之内不变 */
  conversationTitle?: string;
  /** 本段开始之前全部内容的滚动摘要；第一段、清空的段没有 */
  priorSummary?: string;
  /** 谁开始的这一段：手动压缩、清空的段才有 */
  startedBy?: Author;
};

/**
 * 新开的一段（addSegment）。空闲切段、压缩都带摘要；手动压缩、清空还记下执行人，清空的段没有摘要
 */
export type NewSegment =
  | { startSeq: number; startReason: 'idle' | 'compress' | 'content-filter'; priorSummary: string }
  | { startSeq: number; startReason: 'manual'; priorSummary: string; startedBy: Author }
  | { startSeq: number; startReason: 'clear'; startedBy: Author };

/**
 * 一次模型调用（一次回复、一次摘要、一次整理记忆、一次描述图片、一次合并往事、一个 worker 或一次概括，期间的重试都合在
 * 一起）的结果，对应 model_calls 的一行（ADR-0005）。服务端没报、或这次调用没有的项为 undefined（存为 NULL），不是 0。
 * curate 是切段时写摘要之前的那次整理记忆（ADR-0026）；caption 是给一张图写描述（见 captions.ts），记在要这张图的
 * 那个会话下；merge 是把久远的记忆合并成往事（见 memory-merge.ts）；worker 是一个 worker（见 worker.ts），记在派它的
 * 那个会话下；title 是概括一段文字，做标题、摘要用（见 gist.ts）
 */
export type ModelCall = {
  purpose: 'reply' | 'summary' | 'curate' | 'caption' | 'merge' | 'worker' | 'title';
  /** 摘要、整理记忆才有：切段的原因（见 SegmentReason） */
  summaryReason?: 'idle' | 'compress' | 'content-filter' | 'manual';
  /**
   * 回复才有：与写入历史的助手消息 id、日志里的 replyId 相同。整理记忆、合并往事、worker 也有：这一次的 id（工具
   * 调用表、请求记录、日志里的 replyId 也是它；不写进历史）
   */
  replyId?: string;
  /** 模型 id */
  model: string;
  /** 第一次请求发出的时间，ISO */
  startedAt: string;
  durationMs: number;
  /** 从开始到第一段非空的文字、推理或工具调用输出；没有输出时为 undefined */
  firstOutputMs?: number;
  /** HTTP 请求次数，含重试与拒收图片后的恢复 */
  attempts: number;
  outcome: 'completed' | 'empty' | 'aborted' | 'cancelled' | 'failed';
  /** 正常结束时才有 */
  finishReason?: string;
  /** 以下 4 项：正常结束时的总用量 */
  inputTokens?: number;
  cacheReadTokens?: number;
  /** 含推理 */
  outputTokens?: number;
  reasoningTokens?: number;
  /** 失败时的错误类型与状态码，如 `APICallError 429`；不含错误信息与正文 */
  error?: string;
  /** 发出过请求的步数；摘要为 1。表结构版本 3 之前的行为空 */
  steps?: number;
  /** 工具调用次数，含参数不合结构、调了不存在的工具的；摘要为 0。表结构版本 3 之前的行为空 */
  toolCalls?: number;
  /** 请求过的各家来源，照先后。没有发出过请求、不知道是哪一家、表结构版本 15 之前的没有 */
  sources?: readonly CallSource[];
};

/**
 * 一次模型调用请求过的一家来源，对应 model_call_sources 的一行：接连请求它的那几次。没有换过来源的也有一行；图换成占位以后又
 * 回到前面一家的、worker 从第一家接着做的，另起一行
 */
export type CallSource = {
  /** 来源的 id。名称另存，见 Storage 的 saveSourceNames */
  sourceId: string;
  model: string;
  /** 请求了几次，各行加起来等于 ModelCall 的 attempts */
  attempts: number;
  /**
   * 算这一家失败的，是哪一种。正常完成、被中止的没有；不怪它的也没有：中途超过它的上下文上限、时限到的那一刻在执行工具、碰到整次
   * 的时限
   */
  failure?: FailureKind;
} & Pick<ModelCall, 'inputTokens' | 'cacheReadTokens' | 'outputTokens' | 'reasoningTokens'>;

/**
 * 一次工具调用的结果，对应 tool_calls 的一行（ADR-0005），与 tool.end 日志同一份数据。
 * 不存参数、结果与错误消息
 */
export type ToolCall = {
  /** 所在回复的 id，与 ModelCall 的 replyId 相同 */
  replyId: string;
  /**
   * 这次调用的 id（模型给的，与消息里工具段的 toolCallId 相同），用来对上消息里的调用。
   * 表结构版本 4 之前写的行没有
   */
  toolCallId?: string;
  /** 工具名；模型调了不存在的工具时，是模型给的名字 */
  tool: string;
  /** 第几步，从 1 开始 */
  step: number;
  /** 开始时间，ISO */
  startedAt: string;
  /** 超时时算到超时为止；参数不合结构、调了不存在的工具（没有执行）为 0 */
  durationMs: number;
  outcome: 'completed' | 'failed' | 'timeout' | 'aborted';
  /** 失败时的错误类型，如 `InvalidToolInputError`；不含错误信息 */
  error?: string;
  /** 结果交给模型的文字的长度（tool.end 日志的 resultLength）；没有结果时为 undefined */
  outputChars?: number;
};

/** 一个工具一段时间里被调用的次数（toolCallTotals 的一项） */
export type ToolCallTotals = {
  tool: string;
  total: number;
  /** 结果不是 completed 的（failed、timeout、aborted） */
  failed: number;
};

/** 一条写进了会话、还没有回复的事件 */
export type UnansweredEvent = {
  messageId: string;
  conversationId: string;
  seq: number;
  /** 写的时候调用方给的，核心不解读 */
  details: string;
};

/** 一条消息连同它的序号与时间 */
export type StoredMessage = {
  seq: number;
  /** 消息自带的时间（metadata.createdAt），没带时为写入时间 */
  createdAt: string;
  message: Message;
};

/** 按序号取的一批消息 */
export type MessagePage = {
  /** 按序号升序 */
  entries: StoredMessage[];
  /** 这批之前还有更早的消息 */
  hasMore: boolean;
};

/** 段连同它开始的时间和 session id */
export type StoredSegment = Segment & {
  /**
   * 这一段写入的时间（ISO）。早期建的会话（那时建会话还不写第一段）升到版本 10 时补上的第一段，时间取会话的
   * 建立时间
   */
  createdAt: string;
  /**
   * session id：随机的 UUID v4，一段一个，由存储在写入这一段时生成（开新的一段、清空改写这一段时都换新的），之后
   * 不变。发给模型的请求按它标明属于同一段对话（见 ConversationSettings.sessionHeaders）
   */
  sessionId: string;
};

/** 一条消息的要点，不含整条消息 */
export type MessageGlance = {
  seq: number;
  /** 同 StoredMessage.createdAt */
  createdAt: string;
  role: Message['role'];
  /** 用户消息的发言人；事件没有 */
  author?: Author;
  /** 事件才有：它的类型（metadata.event.type） */
  event?: ConversationEvent['type'];
  /** 文字部分按顺序用换行连起来，最多取开头若干个字符（按 Unicode 字符计） */
  text: string;
  /** 文件（图片）部分的个数；工具结果里的图片不算 */
  files: number;
  /** 图片里的第一张贴纸（metadata.stickers 的第一项）；没有贴纸时没有 */
  sticker?: StickerMark;
};

/** 一个会话的概览 */
export type ConversationOverview = StoredConversation & {
  /** 会话建立的时间（ISO） */
  createdAt: string;
  /** 这个会话用的是合并后的那份记忆（ADR-0042）；用自己的时没有 */
  sharedMemory?: true;
  /** 消息条数 */
  messages: number;
  /** 段数；至少是一段 */
  segments: number;
  /** 序号最大的那条消息；没有消息时没有 */
  last?: MessageGlance;
};

/** 一段时间：since（ISO）及以后、until 以前。时刻按字面比，都是 toISOString 的写法 */
export type TimeRange = { since: string; until: string };

/** 一段时间里开始的模型调用的汇总 */
export type CallTotals = {
  /** 全部调用的次数，不论用途和结果；不认得的用途（退回旧版本才会碰到）只算进这一项 */
  calls: number;
  /** 用途为回复、结果为 completed 的次数 */
  replies: number;
  /** 用途为回复、结果为 failed 的次数 */
  failedReplies: number;
  /**
   * 全部结果的 token 之和，按用途分开（回复、摘要、整理记忆、描述图片、合并往事、worker、概括）：七种总是都有，没有调用的
   * 全是 0；服务端没报的按 0 计
   */
  tokensByPurpose: Record<ModelCall['purpose'], TokenTotals>;
  /** 回复的耗时（口径同 replies）；没有回复时没有 */
  replyTiming?: ReplyTimingTotals;
  /**
   * 每个会话的回复数（口径同 replies）和 token（七种用途都算，口径同 tokensByPurpose），回复多的在前，同样多时按会话
   * 建立先后。没有回复、只有 token 的也列；两样都没有的不列，库里已经没有的会话也不列。各会话加起来等于总数（库里已经
   * 没有的会话的除外）
   */
  byConversation: Array<{ conversationId: string; title?: string; replies: number } & TokenTotals>;
};

/** 某时刻（since）以来开始的模型调用的汇总 */
export type ModelCallSummary = CallTotals &
  /** 全部调用的 token 之和，等于七种用途加起来（有不认得的用途时比它们多） */
  TokenTotals & {
    /** 每次回复的开始时刻（ISO，UTC；口径同 replies，所以条数等于 replies），从早到晚 */
    replyStarts: string[];
    /**
     * token 按调用的开始时刻（ISO，UTC）分开，从早到晚：有调用开始的时刻各一项，同一时刻开始的合在一项里；
     * 没记到数的调用也有一项，全是 0。各项加起来等于总数
     */
    tokensByStart: Array<TokenTotals & { startedAt: string }>;
    /** since 以前开始的调用有多少次，不论用途和结果 */
    callsBefore: number;
  };

/** 一组模型调用的 token 之和；服务端没报的按 0 计 */
export type TokenTotals = {
  inputTokens: number;
  cacheReadTokens: number;
  /** 含推理 */
  outputTokens: number;
};

/** 一组回复的耗时，毫秒。给的是合计，几组可以再合：次数、和相加，最长取大的；平均由用的人自己除 */
export type ReplyTimingTotals = {
  replies: number;
  /** 耗时之和、最长的一次 */
  totalMs: number;
  maxMs: number;
  /** 记了首段输出时间的回复数，和它们的首段输出时间之和 */
  firstOutputReplies: number;
  firstOutputTotalMs: number;
};

/** 最近一次正常完成的回复 */
export type RecentReply = {
  conversationId: string;
  replyId?: string;
  /** 结束的时间（开始时间加耗时），ISO */
  endedAt: string;
};

/**
 * 一个发言人在一个会话里发的消息：条数，最早和最晚一条的时间（ISO；没有消息时不给）。
 * 下面几个查发言人的方法里，人发的消息 = 有发言人 id 的用户消息：这个口径靠的是事件不带发言人（核心写事件时只有事件和
 * 时间），助手的回复也没有，所以不另看是不是事件
 */
export type SpeakerActivity = { messages: number; firstAt?: string; lastAt?: string };

/**
 * 在一个平台的全部会话里找一个发言人：按 Author.id，或按用户名（不分大小写，开头的 @ 不算，同 Author.username
 * 的写法；只找带 id 的发言人）
 */
export type SpeakerQuery = { id: string } | { username: string };

/**
 * 一个平台里的一个发言人（按 Author.id，没有 id 的不算）：显示名、用户名同 latestSpeaker 给的；lastAt 是最晚一条消息的
 * 时间（ISO）；conversationIds 是发过言的会话，最近写入的在前。都只算人发的消息（见 SpeakerActivity）
 */
export type SpeakerSummary = Author & { id: string; lastAt: string; conversationIds: string[] };

/** 一个会话的消息与段的存取。消息按序号排列；序号由存储分配，可以先预留再写入 */
export type ConversationStore = {
  /** 按序号升序返回区间内的整条消息 */
  list(range?: SeqRange): Promise<Message[]>;
  /** 同 list，附带每条消息的序号 */
  entries(range?: SeqRange): Promise<Array<{ seq: number; message: Message }>>;
  /** 序号最大的那条消息的序号与时间；没有消息时为 undefined */
  last(): Promise<{ seq: number; createdAt: string } | undefined>;
  /** 序号最小的那条消息的序号与时间；没有消息时为 undefined */
  first(): Promise<{ seq: number; createdAt: string } | undefined>;
  /**
   * 这个会话里一个发言人（按 Author.id）发的消息：条数、最早和最晚一条的时间。只算人发的（见 SpeakerActivity）；
   * 一条都没有时条数为 0、没有两个时间
   */
  speakerActivity(authorId: string): Promise<SpeakerActivity>;
  /** 这个会话里说过话的人数：人发的消息（见 SpeakerActivity）按 Author.id 去重 */
  speakerCount(): Promise<number>;
  /**
   * 写入一条消息：不给 seq 时取下一个序号，给了 seq 时用之前预留的序号。给了 unanswered 时在同一个事务里记下它还没有回复
   * （见 Storage 的 unansweredEvents）
   */
  add(message: Message, seq?: number, unanswered?: string): Promise<void>;
  /** 按 id 读一条消息；没有时为 undefined */
  get(id: string): Promise<Message | undefined>;
  /** 同 get，附带序号与时间 */
  entry(id: string): Promise<StoredMessage | undefined>;
  /**
   * 序号在 before 之前（不给时不限）的最后 limit 条消息，按序号升序；hasMore 说明这批之前还有没有。
   * 用来从新到旧一批批往前取
   */
  page(options: { before?: number; limit: number }): Promise<MessagePage>;
  /**
   * 序号大于 after（不给时不限）的消息条数；给了 role 时只数这种角色的；excludeEvents 时不数事件
   * （metadata 有 event 的用户消息），如未读只算人发的消息
   */
  count(options?: {
    after?: number;
    role?: Message['role'];
    excludeEvents?: boolean;
  }): Promise<number>;
  /** 按平台消息 id 找消息；没有时为 undefined */
  findByPlatformMessageId(platformMessageId: string): Promise<Message | undefined>;
  /**
   * 存下的整条消息（JSON：正文、parts、metadata）里含有 texts 里任何一串字的消息，最近的在前（按序号降序）；texts
   * 是空的时没有。按字面找（区分大小写），会多找到正文里提到这串字的，调用方自己核对。用来在很长的会话里按文件
   * 存储的地址找图（再看原图的工具），不用把整个会话读出来
   */
  findContaining(texts: readonly string[]): Promise<Message[]>;
  /**
   * 按 id 改一条已写入的消息（如编辑后的正文）：change 拿到此刻存着的那条，返回改好的，不用改时返回 undefined。
   * 读、改、写在同一次同步调用里做完，别处的改动插不进来，所以 change 是同步的，并且只在拿到的那条上改，不拿先前读到的
   * 盖回去。序号与查询用的副本列不变。写了时返回写下的那条；没有这一条、不用改时什么都不写，为 undefined
   */
  update(
    id: string,
    change: (message: Message) => Message | undefined,
  ): Promise<Message | undefined>;
  /** 预留一个序号。之后写入的消息排在它后面；预留了没写入时序号空着 */
  reserve(): Promise<number>;
  /**
   * 当前段（startSeq 最大的一段），连同它写入的时间和 session id。每个会话至少有一段：建会话时写进第一段，早期建的
   * 会话（那时建会话还不写第一段）升到版本 10 时补上。只读，不写库；一段都没有（库被手改过）时抛错
   */
  currentSegment(): Promise<StoredSegment>;
  /** 全部段，按开始的序号升序。只读；一段都没有时抛错，同 currentSegment */
  segments(): Promise<StoredSegment[]>;
  /**
   * 开始新的一段；标题取会话此刻的标题，生成新的 session id。
   * 这个序号已经有一段时（如另一个进程刚切过）不写入，返回 false
   */
  addSegment(segment: NewSegment): Promise<boolean>;
  /**
   * 把还没有消息的当前段改成清空的段：原因改成 clear，去掉摘要，记下执行人，时间改成现在，
   * 标题取会话此刻的标题，换一个新的 session id（与在这个序号新开一段清空的段相同）；段数不变。一次原子的写入。
   * startSeq 不是当前段的起点（期间切过段）、或这一段里已经有消息时不写入，返回 false
   */
  clearSegment(segment: { startSeq: number; startedBy: Author }): Promise<boolean>;
  /** 记一次模型调用，只追加 */
  recordCall(call: ModelCall): Promise<void>;
  /** 本会话记下的模型调用，按写入先后 */
  calls(): Promise<ModelCall[]>;
  /** 记一次工具调用，只追加 */
  recordToolCall(call: ToolCall): Promise<void>;
  /** 本会话记下的工具调用，按写入先后 */
  toolCalls(): Promise<ToolCall[]>;
  /**
   * 本会话的全部普通记忆（ADR-0019），按新增的先后（同一时刻按写入的先后），同 Storage.listMemories：不含往事。
   * 回复开始时核心取一次，带在请求的末尾
   */
  memories(): Promise<Memory[]>;
  /** 本会话的往事（合并成的较早事件的概要）；没有时为 undefined。同 Storage.memoryDigest */
  memoryDigest(): Promise<Memory | undefined>;
  /** 本会话用的是不是合并后的那份记忆（ADR-0042）：是的话上面两样给的是那一份的 */
  sharedMemory(): Promise<boolean>;
};

export type NewConversation = {
  /** 'cli' | 'telegram' */
  platform: string;
  /** 平台里的会话 id（如 Telegram 的 chat id）；CLI 不给 */
  platformConversationId?: string;
  /** 群名；私聊为对方名字 */
  title?: string;
};

export type ConversationInfo = {
  id: string;
  platformConversationId?: string;
  title?: string;
};

/** 会话连同所在的平台（readConversations 的结果） */
export type StoredConversation = ConversationInfo & { platform: string };

/**
 * 任务什么时候到点（ADR-0010），整条存成 JSON（ADR-0005）。核心不解读，下次到点由洛璃服务算。
 * 一次性的是一个时刻（ISO，UTC）；周期的是种类加时刻 time（`HH:mm`，按服务器所在时区），
 * 每周的加星期几 weekday（1 是周一，7 是周日），每月的加几号 day（1–31）；
 * until 是截止的时刻（ISO，UTC），下一次到点晚于它就算完成，不给时不截止。
 * 一次性的、周期的可以带 mode：处理方式，只在自行决定时写 decide，没有时是触发回复；核心不解读，
 * 由洛璃服务处理。
 * 新建时 at、until 换成 toISOString 的写法，其余原样。
 * monitor 是监听任务（ADR-0014）：没有约好的时刻（也就没有下次到点），带着洛璃写的一份描述
 * （monitor），核心只当它是数据，不解读里面的字段，校验和定时去查都在洛璃服务里；可以带 until
 * （截止的时刻，写法同周期的，ADR-0015），过了就结束，也由洛璃服务处理。监听任务的处理方式写在描述里
 */
export type TaskSchedule =
  | { kind: 'once'; at: string; mode?: 'decide' }
  | { kind: 'daily'; time: string; until?: string; mode?: 'decide' }
  | { kind: 'weekdays'; time: string; until?: string; mode?: 'decide' }
  | { kind: 'weekly'; weekday: number; time: string; until?: string; mode?: 'decide' }
  | { kind: 'monthly'; day: number; time: string; until?: string; mode?: 'decide' }
  | { kind: 'monitor'; monitor: Readonly<Record<string, unknown>>; until?: string };

/** active：进行中；done：已完成（一次性的到点了，周期的过了截止）；cancelled：已取消（不删） */
export type TaskStatus = 'active' | 'done' | 'cancelled';

/**
 * 一个任务，对应 tasks 的一行（ADR-0005、ADR-0010）。
 * 时间都是 ISO 的 UTC（toISOString 的写法；写入时换成这种写法）
 */
export type Task = {
  /** 整数，从 1 起，不重用。日志、面板的接口、feeds.db 用它；给模型、给人看的是 ref */
  id: number;
  /**
   * 编号（ADR-0019）：6 位小写十六进制，不带 `#`，全库不重复；新建时由存储随机生成。
   * 迁移之前就有的任务在迁移时生成。给模型、给人看时前面加 `#`（formatRef）
   */
  ref: string;
  /** 旧编号：迁移之前就有的任务原来的写法（t 加 id，如 t7）；之后新建的任务没有 */
  oldRef?: string;
  conversationId: string;
  /** 做什么：洛璃建任务时写的一句话 */
  action: string;
  schedule: TaskSchedule;
  /**
   * 谁让建的：触发建任务那次回复的那条消息，连同发言人。插件建的（见 plugin）没有这样的消息：发言人的名字写
   * 插件名，消息 id 为空
   */
  source: Trigger;
  /** 由插件经 ctx.tasks 创建（ADR-0030）时是插件名；别的没有 */
  plugin?: string;
  status: TaskStatus;
  /** 下次到点；进行中的任务才有（结束时由调用方清掉，查询只看进行中的） */
  nextDueAt?: string;
  /** 上次到点；还没到过点时没有 */
  lastDueAt?: string;
  /** 到点了几次 */
  dueCount: number;
  createdAt: string;
  /** 完成或取消的时间；进行中的没有 */
  endedAt?: string;
};

/** 新建任务：状态为进行中，到点次数为 0；编号由存储生成 */
export type NewTask = {
  conversationId: string;
  action: string;
  schedule: TaskSchedule;
  source: Trigger;
  /** 由插件创建时是插件名（见 Task.plugin） */
  plugin?: string;
  nextDueAt?: string;
  /** 默认为写入时间 */
  createdAt?: string;
};

/**
 * 修改任务：只改给出的项；给 null 是清掉（如结束时清掉下次到点）。action、schedule 是洛璃改任务时
 * 换的「做什么」和整个时间（schedule 照新建时的写法存）
 */
export type TaskChanges = {
  action?: string;
  schedule?: TaskSchedule;
  status?: TaskStatus;
  nextDueAt?: string | null;
  lastDueAt?: string | null;
  dueCount?: number;
  endedAt?: string | null;
};

/** 列出任务的条件，都不给时列出全部 */
export type TaskFilter = {
  conversationId?: string;
  status?: TaskStatus;
  /** 已结束的任务只要这个时刻（含）以后结束的；进行中的不受影响 */
  endedSince?: string;
};

/**
 * 记忆是谁写的、谁最后改的（ADR-0019）：assistant 是洛璃（在回复里用工具），panel 是面板，curate 是切段时
 * 的整理（ADR-0026：洛璃在写摘要之前的那次请求里用工具），`plugin:插件名` 是插件经 ctx.memories 新增的
 * （ADR-0030），merge 是把久远的记忆合并成往事的那次请求（见 memory-merge.ts）
 */
export type MemoryActor = 'assistant' | 'panel' | 'curate' | 'merge' | `plugin:${string}`;

/**
 * 一条记忆，对应 memories 的一行（ADR-0019）。属于一个会话，不带会话 id（存取都按会话）。
 * 时间都是 ISO 的 UTC（toISOString 的写法；写入时换成这种写法）。
 * 往事（digest）也是一行：每个会话至多一条，是合并成的较早事件的概要，不算在普通记忆里（列出、条数、上限、查重、
 * 按编号找都不含它），只有合并和面板能改。
 * 合并后的那份（ADR-0042）是几个会话共用的一份，里面的每一条带 origin；编号、往事至多一条都在这一份之内算
 */
export type Memory = {
  /** 编号：6 位小写十六进制，不带 `#`；会话之内不重复（留底里的也算） */
  ref: string;
  content: string;
  /** 新增的时间 */
  createdAt: string;
  /** 最后改动的时间；没改过时等于新增的时间 */
  updatedAt: string;
  /** 是谁写的 */
  createdBy: MemoryActor;
  /** 谁最后改的；没改过时等于是谁写的 */
  updatedBy: MemoryActor;
  /** 这一条是往事；普通的记忆没有这一项 */
  digest?: true;
  /** 在合并后的那份里时：在哪个会话里新增的（会话 id）。会话自己的记忆没有这一项 */
  origin?: string;
  /**
   * 在合并后的那份里、在新增它的会话以外动过时：别处动它之前的那一版。撤销合并时放回的是它（ADR-0042），别的地方
   * 不用。删了又放回时靠它带着，所以删除的结果要原样交给 putBackMemories。跟着这一条记忆、这一条留底走，它们没了才没：
   * 那一次合并不能再撤销了，以后又合并、又撤销时还用得上
   */
  ownVersion?: MemoryVersion;
};

/** 一条记忆写成的一版 */
export type MemoryVersion = Pick<Memory, 'content' | 'updatedAt' | 'updatedBy'>;

/** 新增一条记忆；编号由存储生成 */
export type NewMemory = {
  conversationId: string;
  content: string;
  by: MemoryActor;
  /** 新增的时间，默认为写入时间 */
  at?: string;
};

/** 更新一条记忆：内容整条替换 */
export type MemoryUpdate = {
  conversationId: string;
  ref: string;
  content: string;
  by: MemoryActor;
  /** 打开时更新的是这个会话的往事（编号要对得上）；不打开时只在普通记忆里找 */
  digest?: boolean;
  /** 打开时在同一个事务里把更新之前的样子记进留底 */
  backup?: boolean;
  /** 改动的时间（也是留底的时间），默认为写入时间 */
  at?: string;
};

/** 删除几条记忆：全有或全无 */
export type MemoryDeletion = {
  conversationId: string;
  refs: readonly string[];
  /** 打开时删的是这个会话的往事（refs 只能是它的编号）；不打开时只在普通记忆里找 */
  digest?: boolean;
  /** 谁删的：留底里记下（backup 时） */
  by: MemoryActor;
  /** 打开时在同一个事务里把每一条删之前的样子记进留底 */
  backup?: boolean;
  /** 留底的时间，默认为写入时间 */
  at?: string;
};

/**
 * 删除几条记忆的结果：都在时是被删的那几条（按记忆的先后）；有不存在的编号时什么都没删，
 * missing 是不存在的那几个（按给的先后，不重复）
 */
export type MemoryDeleteResult = { deleted: Memory[] } | { missing: string[] };

/**
 * 原样放回几条的结果：放回的那几条，和编号已被占用、没放回的那几个编号（都按给的先后）。往事放回时这个会话已经
 * 有了往事，也算编号已被占用
 */
export type MemoryPutBackResult = { restored: Memory[]; taken: string[] };

/**
 * 合并往事（见 memory-merge.ts）一次写入的改动：全有或全无，一个事务。写之前核对 expected：要动的普通记忆（更新的、
 * 删除的）和往事此刻的样子要和取快照时的一样（编号、内容、时间、是谁写的、谁最后改的都相同；往事都没有也算一样），
 * 有一项对不上（被别人改过、删了，往事被改过、删了或者有了）就什么都不写。被更新、删除的记忆和往事的旧版都进留底
 * （谁动的是 by）。改动和留底的时间都是 at（默认为写入时间）
 */
export type MemoryMerge = {
  conversationId: string;
  /** 往事的新全文；不给时往事不动。还没有往事时新增一条（编号由存储生成） */
  digest?: string;
  /** 更新几条普通记忆：内容整条替换 */
  updates: ReadonlyArray<{ ref: string; content: string }>;
  /** 删除几条普通记忆 */
  deletes: readonly string[];
  /** 取快照时的样子：updates、deletes 里的每一条（必须都在里面），和往事（没有时为 undefined） */
  expected: { memories: readonly Memory[]; digest: Memory | undefined };
  by: MemoryActor;
  at?: string;
  /**
   * 合并以后的整理（见 MemoryTidy）写的时带上，是整理哪一次合并。这个会话用的已经不是那一次的那份时算对不上；写成时在同一个
   * 事务里记下整理做完了
   */
  tidy?: number;
};

/**
 * 合并往事的结果：写了时是改动以后的往事（往事没动时为 undefined）、更新以后的几条、被删的几条（都按给的先后）；
 * 有一项和快照对不上时什么都没写，为 conflict
 */
export type MemoryMergeWriteResult =
  { merged: { digest?: Memory; updated: Memory[]; deleted: Memory[] } } | { conflict: true };

/**
 * 一条留底，对应 memory_backups 的一行（ADR-0019）：洛璃动一条记忆之前它的样子。
 * delete 是删除，update 是更新
 */
export type MemoryBackup = {
  /** 整数，从 1 起，不重用 */
  id: number;
  kind: 'delete' | 'update';
  /** 动的时间 */
  changedAt: string;
  /**
   * 谁动的（ADR-0026）：assistant 是回复里的工具，curate 是切段时的整理，merge 是合并往事。加这一项之前的留底都是
   * assistant
   */
  changedBy: MemoryActor;
  /**
   * 动之前的样子（编号、内容、时间、是谁写的、谁最后改的，是不是往事），恢复时原样放回（往事的放回往事）
   */
  memory: Memory;
};

/**
 * 恢复一条留底的结果：成功时是恢复以后的那条记忆；不成功时什么都没动，failed 是原因：
 * backup-missing（这个会话没有这一条留底）、memory-missing（更新的留底，那条记忆已经不在了；往事的留底，往事已经不在
 * 了）、ref-taken（删除的留底，编号已被别的记忆占着；往事的，这个会话已经有了往事）
 */
export type MemoryBackupRestore =
  { restored: Memory } | { failed: 'backup-missing' | 'memory-missing' | 'ref-taken' };

// 几个会话的记忆合并成一份（ADR-0042）。「合并往事」在上面、在 memory-merge.ts 里指把久远的记忆并进往事；这里合并成的
// 那一份叫 shared，合并这个动作叫 join

/** 一次合并里参加的一个会话 */
export type MemoryJoinConversation = StoredConversation & {
  /** 合并那一刻它有几条普通记忆 */
  memories: number;
};

/** 一次合并的数，都是合并那一刻的，只数普通记忆 */
export type MemoryJoinCounts = {
  /** 参加的会话，按建立的先后；那时已经在用合并后的那份的不在里面 */
  conversations: MemoryJoinConversation[];
  /** 合并后的那份里原来已有几条（第一次合并时是 0） */
  existing: number;
  /** 内容相同、去掉了几条 */
  duplicates: number;
  /** 合并以后共几条 */
  total: number;
};

/** 一次合并，对应 memory_joins 的一行 */
export type MemoryJoin = MemoryJoinCounts & {
  /** 整数，从 1 起，不重用；最近的一次最大 */
  id: number;
  /** 合并的时间 */
  at: string;
  /** auto 是核心服务自动做的，panel 是在面板上点的 */
  by: 'auto' | 'panel';
  /** 当时的 owner（用户 id）；那时没有填写时没有 */
  owner?: string;
  /** 撤销的时间；没有撤销过时没有 */
  undoneAt?: string;
};

/**
 * 几个会话的记忆合并以后，请求一次模型整理重复的（ADR-0042），每一次合并各整理一次，记在那一次名下。这里是最近一次
 * 没撤销的合并还没整理完的样子
 */
export type MemoryTidy = {
  /** 哪一次合并，见 MemoryJoin 的 id */
  join: number;
  /** 试过几次，正在试的也算 */
  attempts: number;
  /** 合并后的那份此刻有几条，往事也算 */
  memories: number;
};

/** 撤销一次合并的结果；不成时什么都没动：none 是没有没撤过的合并，expired 是太久了，原样已经清掉或者早于 since */
export type MemoryJoinUndo = { undone: MemoryJoin } | { failed: 'none' | 'expired' };

/** 图片的种类（写描述用哪一份提示词）：image 是照片和图片，sticker 是贴纸 */
export type CaptionKind = 'image' | 'sticker';

/**
 * 一张图的描述，对应 image_captions 的一行：另一个模型看过原图写的文字，按图的内容存一份，所有会话共用（见
 * captions.ts）。状态：
 * - done：写好了，有 text；
 * - pending：失败过（出错、超时、写出来是空的），还不到 3 次，下次有人要它时再写；
 * - failed：连着 3 次写不出，以后不再写；
 * - unreadable：模型服务拒收这张图（400、413、422），读不了，以后不再写。
 * 还没写过的图没有这一行
 */
export type ImageCaption = {
  /** 图的内容的 SHA-256（64 位小写十六进制）：文件存储里的文件名去掉扩展名 */
  hash: string;
  /** 第一次写时的种类，之后不变 */
  kind: CaptionKind;
  status: 'done' | 'pending' | 'failed' | 'unreadable';
  /** 描述的文字（去掉了首尾空白）：写好了的才有 */
  text?: string;
  /** 连着失败了几次（出错、超时、写出来是空的；拒收不算）；写好时清零 */
  failures: number;
  /** 最后一次写用的模型 id */
  model?: string;
  /** 最后一次写完的时间（ISO，UTC） */
  updatedAt: string;
};

/**
 * 一张图上传到模型服务的 Files API 以后的文件 id（见 file-refs.ts）：按图的内容哈希和账号，账号是 base URL 加 API key
 * 的哈希（不存 key），换了地址或 key 旧的就不用了
 */
export type FileUpload = {
  /** 账号的标识（base URL 加 API key 的 SHA-256） */
  account: string;
  /** 图的内容的 SHA-256（64 位小写十六进制）：文件存储里的文件名去掉扩展名 */
  hash: string;
  /** 模型服务给的文件 id */
  fileId: string;
  /** 过期的时间（ISO，UTC）：上传开始的时间加上保留时间 */
  expiresAt: string;
};

/** 打开存储时的选项 */
export type StorageOptions = {
  /**
   * 生成随机编号的函数（任务、记忆；SQLite 迁移时给已有的任务生成编号也用它），默认为核心的
   * newRef。kind 说明是给什么生成的：测试里可以换成可控的，任务和记忆各数各的，互不影响
   */
  newRef?: (kind: 'task' | 'memory') => string;
  /**
   * 一个会话该不该用合并后的那份记忆（ADR-0042），owner 是那一次合并时的 owner（没有填写时为 undefined）。平台的判断在
   * 核心服务，核心只在这几处问它：合并时哪些会话参加、合并以后新建的会话、撤销以后还剩更早的一次合并时，和
   * leaveSharedMemory。在写库的事务里调用，须马上返回。不给时哪个会话都不用
   */
  sharesMemory?: (
    conversation: Omit<StoredConversation, 'title'>,
    owner: string | undefined,
  ) => boolean;
};

/** 一个数据库：多个会话 */
export type Storage = {
  /**
   * 新建会话，同时写入它的第一段，返回会话 id。记忆合并过、sharesMemory 说该用时，建好就用合并后的那份
   */
  createConversation(conversation: NewConversation): Promise<string>;
  /** 打开已有的会话；会话不存在时抛错 */
  openConversation(id: string): Promise<ConversationStore>;
  /** 按平台与平台会话 id 找会话；没有时为 undefined */
  findConversation(
    platform: string,
    platformConversationId: string,
  ): Promise<ConversationInfo | undefined>;
  /** 某平台的全部会话，按创建先后 */
  listConversations(platform: string): Promise<ConversationInfo[]>;
  /**
   * 某平台的全部会话里，符合条件的发言人最近一条人发的消息（见 SpeakerActivity）上存的发言人（id、显示名、用户名照
   * 那一条）。最近按写入的先后（消息按到达的先后写入，和消息的时间一致；这样找到就能停，不用看遍）；没有时为
   * undefined。读出的是副本
   */
  latestSpeaker(platform: string, query: SpeakerQuery): Promise<Author | undefined>;
  /** 某平台的全部会话里的全部发言人，每人一条，最近发言的在前。每次看遍整张消息表 */
  speakers(platform: string): Promise<SpeakerSummary[]>;
  /** 改会话标题；已有的段保留各自开始时的快照，新段用新标题 */
  updateTitle(id: string, title: string | undefined): Promise<void>;
  /**
   * 全部会话（不分平台）的概览，按建立先后。textChars：最后一条消息的文字取开头多少个字符，默认 200
   */
  overviews(options?: { textChars?: number }): Promise<ConversationOverview[]>;
  /** 一个会话的概览；会话不存在时为 undefined */
  overview(id: string, options?: { textChars?: number }): Promise<ConversationOverview | undefined>;
  /** since（ISO 时间）及以后开始的模型调用的汇总 */
  callSummary(since: string): Promise<ModelCallSummary>;
  /**
   * 几段时间各自的模型调用的汇总，和 ranges 一一对应；各段可以重叠。一次读完，中间不会插进这个进程里别的写入
   */
  callTotals(ranges: readonly TimeRange[]): Promise<CallTotals[]>;
  /** 最早开始的那次模型调用的开始时刻（ISO）；一次都没有时为 undefined */
  firstCallAt(): Promise<string | undefined>;
  /**
   * since（ISO 时间）及以后开始的工具调用，按工具名汇总（ADR-0023）：几次、其中结果不是 completed 的几次。
   * 没有调用的工具不列；按工具名排
   */
  toolCallTotals(since: string): Promise<ToolCallTotals[]>;
  /**
   * 最近一次正常完成的回复（模型调用里用途为回复、结果为 completed、结束得最晚的一次，
   * 结束时间是开始时间加耗时）；还没有时为 undefined
   */
  lastReply(): Promise<RecentReply | undefined>;
  /** 记下各家来源此刻的名称，统计时显示用。同一个 id 照新的改；不在里面的不动，删掉的来源留着最后的名称 */
  saveSourceNames(sources: ReadonlyArray<{ id: string; name: string }>): Promise<void>;
  // 以下是任务的存取（ADR-0010）。核心只存取，不调度、不检查限额与平台、不计算下次到点。
  // 读出的都是副本
  /** 新建任务，返回带 id 的任务；会话不存在时抛错 */
  createTask(task: NewTask): Promise<Task>;
  /** 按 id 取；没有时为 undefined */
  getTask(id: number): Promise<Task | undefined>;
  /** 按编号取（6 位小写、不带 `#` 的写法，不认旧编号）；没有时为 undefined */
  getTaskByRef(ref: string): Promise<Task | undefined>;
  /** 按条件列出，按建立先后 */
  listTasks(filter?: TaskFilter): Promise<Task[]>;
  /** 修改任务，返回改过的；没有这个任务时抛错 */
  updateTask(id: number, changes: TaskChanges): Promise<Task>;
  /** 下次到点不晚于 at 的进行中任务，按下次到点先后（同一时刻按建立先后） */
  dueTasks(at: string): Promise<Task[]>;
  /** 进行中任务里最早的下次到点；没有时为 undefined */
  nextDueAt(): Promise<string | undefined>;
  // 以下是写进了会话、还没有回复的事件（ADR-0050）。核心只存取，不定什么算回复了、什么时候再触发
  /** 全部还没有回复的事件，按会话、序号先后 */
  unansweredEvents(): Promise<UnansweredEvent[]>;
  /** 一个会话里序号在 before 之前的都回复过了 */
  markAnswered(conversationId: string, before: number): Promise<void>;
  /** 这一条不用再回复了；没有时什么也不做 */
  dropUnanswered(messageId: string): Promise<void>;
  // 以下是记忆和留底的存取（ADR-0019）。核心只存取，不检查条数、长度、空的内容、重复的内容，
  // 也不定什么时候留底（那些在洛璃服务里）。读出的都是副本；会话不存在时抛错；
  // 给的时间不合法时抛错，什么都不改。往事（Memory 的 digest）不算普通记忆：列出、条数、按编号更新和删除都不含它，
  // 另有 memoryDigest 读它，updateMemory、deleteMemories 打开 digest 时才动它。
  // 会话用的是合并后的那份时（ADR-0042），下面按会话的操作读写的都是那一份的全部，不只是在这个会话里新增的几条
  /** 一个会话的全部普通记忆，按新增的先后（同一时刻按写入的先后）；不含往事 */
  listMemories(conversationId: string): Promise<Memory[]>;
  /** 一个会话有几条普通记忆（不含往事） */
  countMemories(conversationId: string): Promise<number>;
  /** 一个会话的往事；没有时为 undefined */
  memoryDigest(conversationId: string): Promise<Memory | undefined>;
  /**
   * 新增一条，返回新增的那一条。编号由存储生成：这个会话的记忆和留底里都没用过的才用；
   * 不留底
   */
  addMemory(memory: NewMemory): Promise<Memory>;
  /**
   * 更新一条：内容整条替换，改动的时间、谁最后改的跟着变；backup 时同一个事务里记一条留底。
   * 返回更新以后的那一条；没有这一条时为 undefined，什么都不改
   */
  updateMemory(update: MemoryUpdate): Promise<Memory | undefined>;
  /**
   * 删除几条（重复的编号算一个），全有或全无；backup 时同一个事务里每一条记一条留底。
   * 有不存在的编号时什么都不删，结果里列出是哪几个
   */
  deleteMemories(deletion: MemoryDeletion): Promise<MemoryDeleteResult>;
  /**
   * 清空一个会话的记忆，连同往事，返回被删的全部（普通的按记忆的先后，往事在最后）。不留底，已有的留底不动
   */
  clearMemories(conversationId: string): Promise<Memory[]>;
  /**
   * 原样放回几条（面板撤销删除、撤销清空用，给的是 deleteMemories、clearMemories 返回的）：
   * 编号、内容、时间、是谁写的、谁最后改的都照原样，往事放回成往事。编号已被这个会话的记忆占用的那一条不放回，
   * 往事放回时已经有了往事的也不放回，其余照常放回，一个事务。不留底
   */
  putBackMemories(
    conversationId: string,
    memories: readonly Memory[],
  ): Promise<MemoryPutBackResult>;
  /** 一个会话的留底，由新到旧（同一时刻后写的在前）；给了 since 时只要不早于它的（含） */
  listMemoryBackups(conversationId: string, options?: { since?: string }): Promise<MemoryBackup[]>;
  /**
   * 恢复一条留底，一个事务。删除的：那条记忆照原样放回；更新的：那条记忆的内容、改动的时间、
   * 谁最后改的换回留底里的。往事的留底照样，动的是往事（更新的要这个会话的往事还是那一条，删除的要这个会话还没有
   * 往事）。成功以后这一条留底删掉；不成功时什么都不动，结果里写原因。不检查条数的上限
   */
  restoreMemoryBackup(conversationId: string, backupId: number): Promise<MemoryBackupRestore>;
  /**
   * 清掉早于 before 的留底（所有会话的），返回清了几条。撤销过的、早于 before 的合并存着的原样一起清掉（不计入条数）
   */
  pruneMemoryBackups(before: string): Promise<number>;
  /** 合并往事的一次写入（见 MemoryMerge），一个事务，全有或全无 */
  mergeMemories(merge: MemoryMerge): Promise<MemoryMergeWriteResult>;
  // 以下是几个会话的记忆合并成一份（ADR-0042，做法见 memory-joins.ts）
  /**
   * 这个会话用的是合并后的那份时，是最近一次没撤销的合并的 id；用自己的时为 undefined。前后两次一样，说明这期间没有
   * 合并、撤销过，用的还是同一份
   */
  sharedMemoryJoin(conversationId: string): Promise<number | undefined>;
  /** 每一次合并，由旧到新，撤销过的也在 */
  memoryJoins(): Promise<MemoryJoin[]>;
  /** 照这个 owner 现在合并的话会是什么数，不写库；没有要合并的（见 joinMemories）时为 undefined */
  previewMemoryJoin(owner: string | undefined): Promise<MemoryJoinCounts | undefined>;
  /**
   * 合并一次，一个事务：sharesMemory 说该用、还在用自己那份的会话，连同合并后的那份原有的，合成一份，之后都用它。合并
   * 之前先存原样。已经合并过、没有会话要参加、owner 也没有换成别人时没有要合并的，什么都不写，返回 undefined
   */
  joinMemories(join: {
    owner: string | undefined;
    by: MemoryJoin['by'];
    /** 默认为写入时间 */
    at?: string;
  }): Promise<MemoryJoin | undefined>;
  /**
   * 撤销最近的、没有撤过的那一次合并，一个事务：参加的会话、合并后的那份都恢复成存着的原样，合并以后新增的留在新增它
   * 的会话，在别处动过的是别处动它之前的那一版。早于 since 的不能撤
   */
  undoMemoryJoin(undo: { since: string; at?: string }): Promise<MemoryJoinUndo>;
  /**
   * 正在用合并后的那份、按 sharesMemory 不该再用的会话（owner 清空、换了人），改用自己的那份，返回它们的 id。合并后的
   * 那份不动
   */
  leaveSharedMemory(): Promise<string[]>;
  /** 最近一次没撤销的合并还没整理完时（见 MemoryTidy）；整理完了、没有合并着时为 undefined */
  pendingMemoryTidy(): Promise<MemoryTidy | undefined>;
  /**
   * 开始整理这一次合并，请求模型之前记：试过的次数加一。先记，做到一半被强行结束的也算试过一次，不会一启动就崩、没完没了地
   * 请求。已经整理完、撤销了、又合并过时不记，返回 false
   */
  startMemoryTidy(join: number): Promise<boolean>;
  /** 这一次不算试过（被退出中止、整理期间撤销了等）：次数减回去 */
  cancelMemoryTidy(join: number): Promise<void>;
  /** 这一次合并整理完了，没有要改的（有改动时由 mergeMemories 一起记）。撤销了、又合并过时不记，返回 false */
  finishMemoryTidy(join: number, at?: string): Promise<boolean>;
  /** 上一次定时合并往事开始的时间（ISO，UTC）；从没做过时为 undefined */
  lastScheduledMerge(): Promise<string | undefined>;
  /** 记下这一次定时合并往事开始的时间。时间不合法时抛错 */
  setLastScheduledMerge(at: string): Promise<void>;
  // 以下是图片的描述的存取（见 captions.ts）：按图的内容哈希，所有会话共用。核心的描述队列决定什么时候写、写成什么
  /** 这几张图（按内容哈希）存着的描述；没有的不在结果里，次序不定。读出的是副本 */
  imageCaptions(hashes: readonly string[]): Promise<ImageCaption[]>;
  /**
   * 写一张图的描述：还没有这一行时照给的新增；已经有时改状态、文字、失败次数、模型、时间，种类不变（以第一次写的
   * 为准）。时间不合法时抛错，什么都不改
   */
  putImageCaption(caption: ImageCaption): Promise<void>;
  // 以下是上传到 Files API 的图的文件 id（见 file-refs.ts）：按账号和图的内容哈希一行。核心的上传决定什么时候写、删
  /** 这个账号下这张图（内容哈希）的文件 id；没有时为 undefined。读出的是副本 */
  fileUpload(account: string, hash: string): Promise<FileUpload | undefined>;
  /** 记下一张图的文件 id：没有这一行时新增，有时换成新的 id 和过期时间。时间不合法时抛错，什么都不改 */
  putFileUpload(upload: FileUpload): Promise<void>;
  /** 这个账号下的这几个文件 id 不再用了（模型服务说不存在、过期）：删掉那几行；没有的不管 */
  deleteFileUploads(account: string, fileIds: readonly string[]): Promise<void>;
  close(): void;
};
