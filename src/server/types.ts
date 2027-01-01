// 洛璃服务对外的数据类型：接口的返回、请求体、SSE 的事件。网页面板 import type 这个文件。
// 这里只引用纯类型的模块（core 的消息类型，它只引用 ai 的类型），网页的 tsconfig 也能检查：
// 不要在这里引用带 Node 类型或服务端代码的模块

import type { InferUIMessageChunk, UIMessage } from 'ai';
import type { FailureKind } from '../core/failure.js';
import type {
  Author,
  ConversationEvent,
  Message,
  MessageData,
  MessageMetadata,
  Usage,
} from '../core/message.js';
import type {
  Memory,
  MemoryActor,
  MemoryBackup,
  ModelCall,
  ReplyTimingTotals,
  SegmentReason,
  TaskSchedule,
  TaskStatus,
  TokenTotals,
} from '../core/storage/types.js';

/**
 * 她发出的文件（发送文件的两个工具，ADR-0024）给面板的数据：在工具结果的 `ui` 里，`ui.type` 是
 * `'luoli-sent-files'`。工具调用的段是 `tool-send_file`、`tool-send_text_file`，state 是 output-available 时
 * output 是带图片的结果（`{ type: 'luoli-content', parts, transient?, ui }`），`output.ui` 就是 SentFilesUi。
 * 三处是同一个样子，面板只认这一种：
 * - 数据接口（GET /api/conversations/:id/messages）的 ApiMessage.message.parts；
 * - SSE 的 message 事件（MessageEvent.message.message.parts，和数据接口同一份）；
 * - 对话接口的流里这个调用的 tool-output-available 段的 output（发起请求的那个标签页）。
 * 结果的文字超过 2000 个字符时，前两处只把文字截短，`ui`、`transient` 原样留着；流里的文字不截。
 * 文件的地址是 SentFile.file，写法是 `luoli-file:<文件名>`（和消息里图片的地址一样），取文件的路径是把
 * `luoli-file:` 换成 `/api/files/`；下载时加 `?download=<SentFile.name 编码后>`（见 GET /api/files/:name）。
 * Telegram 会话里文件不存，没有 file（面板显示「未保存」）。实时事件（「此刻」）里不带这份数据
 */
export type {
  FileKind,
  SentFile,
  SentFileFailure,
  SentFileGroup,
  SentFilesUi,
  TelegramSend,
} from './send-files/ui.js';

/**
 * 洛璃服务此刻的状态：GET /api/health 返回它，SSE 的 hello 带着它（另加现场），
 * Telegram 连上、断开或拿到 bot 的用户名时推 status 事件
 */
export type ServiceStatus = {
  /** 服务启动的时间，ISO */
  startedAt: string;
  /** 服务启动了多少秒 */
  uptimeSeconds: number;
  telegram: {
    /** 设了 token、启动了 Telegram 前端。false 时面板显示「空闲」 */
    enabled: boolean;
    /** 连得上 Telegram（最近一次拉取更新成功）；没启动时为 false。启动了但为 false 时显示「离线」 */
    connected: boolean;
    /**
     * 最近一次确认连得上 Telegram 的时间（最近一次拉取更新成功），ISO：离线时显示「上次在线 HH:MM」。
     * 这次启动后还没连上过时没有。连着的时候它不随时更新，只在连接状态变了时准确
     */
    lastOnlineAt?: string;
  };
  /** 助手：面板上显示的名字，以及消息里提到她时要高亮的几样 */
  assistant: {
    /** 显示名：LUOLI_NAME，默认「洛璃」。只用于面板显示，与人设、发给模型的内容无关 */
    name: string;
    /** 唤醒词（LUOLI_WAKE_WORDS，不分大小写）；没启动 Telegram 时为空数组 */
    wakeWords: string[];
    /** bot 在 Telegram 里的用户名，不带 @；没启动 Telegram、还没拿到（没连上过）时没有 */
    username?: string;
  };
  /**
   * 网页会话：面板的「对话」里自己发的消息显示的名字（还没写进历史的那条用它；写进历史的消息各自存着发言人，
   * 显示那个）。LUOLI_WEB_NAME（去掉首尾空白，空的按没设），默认系统用户名；和发给模型的发言人名字是同一个
   */
  web: {
    author: string;
  };
  /** 上次回复：最近一次正常完成的回复（口径同数据统计的回复数）；还没有过时没有 */
  lastReply?: LastReply;
};

/** 最近一次正常完成的回复 */
export type LastReply = {
  conversationId: string;
  /** 回复结束的时间，ISO */
  at: string;
};

// ─── 会话 ───────────────────────────────────────────────────────────────

/**
 * 会话的种类，由服务按平台推出来：Telegram 的群（平台会话 id 是负数）、Telegram 的私聊、
 * CLI、网页。other：不认识的平台（现在没有）
 */
export type ConversationKind = 'group' | 'private' | 'cli' | 'web' | 'other';

/**
 * 会话列表里的一行。GET /api/conversations 返回全部，SSE 的 conversation 事件推一行。
 * 列表按 lastAt 倒序
 */
export type ConversationRow = {
  id: string;
  /** 'telegram' | 'cli' | 'web' */
  platform: string;
  kind: ConversationKind;
  /**
   * 群名；私聊为「与 某人 的私聊」；网页、CLI 会话先是第一句的开头，生成好了换成生成的标题（存在 web.db，
   * 只给人看，不进 prompt）。早期建的 CLI 会话没有
   */
  title?: string;
  /** 平台里的会话 id（Telegram 的 chat id）；CLI、网页没有 */
  platformConversationId?: string;
  /** 会话建立的时间，ISO */
  createdAt: string;
  /** 最后一条消息的时间；没有消息时为 createdAt。列表按它倒序排 */
  lastAt: string;
  /** 最后一条消息（按序号）的预览；没有消息时没有 */
  last?: MessagePreview;
  /** 消息条数（全屏头部「N 条消息」） */
  messages: number;
  /** 段数（「M 段」）。变了说明切了新段，要显示段的分隔线就重新取 GET /api/conversations/:id */
  segments: number;
  /**
   * 未读数：已读位置之后、对方说的消息条数。Telegram 的群和私聊算用户（别人）发的，洛璃的回复不算；网页会话算洛璃
   * 说的（中止、出错留下的半截也算），自己发的不算。事件都不算；CLI 会话是 0
   */
  unread: number;
  /**
   * 已读位置：看到了第几条（序号）；没看过时为 0。第一条未读是序号大于它的第一条用户消息，网页会话是第一条洛璃的消息。
   * 打开会话时要取到第一条未读：取 limit = 最后一条的序号 − readSeq + 1 条（至少 200，至多 1000）
   * 一定包含它
   */
  readSeq: number;
  /** 这个会话有几条记忆（ADR-0019） */
  memories: number;
  /** 这个会话用的是合并后的那份记忆（ADR-0042），memories 是那一份的条数；用自己的时没有 */
  sharedMemory?: true;
  /**
   * 会话的头像（取文件的地址 /api/files/<文件名>）：Telegram 群是群的头像，私聊是对方的头像。网页、CLI 会话，
   * 还没取到、没设、对 bot 隐藏了、取失败的都没有（面板用首字）。变了时推这一行的 conversation 事件
   */
  avatar?: string;
};

/** 一条消息的预览 */
export type MessagePreview = {
  seq: number;
  /** 消息的时间，ISO */
  createdAt: string;
  role: 'user' | 'assistant';
  /** 用户消息的发言人显示名；助手的消息、事件没有（助手显示「洛璃」） */
  author?: string;
  /** 这一条是事件（洛璃服务写的，如任务到点）时它的类型；不是人说的话 */
  event?: ConversationEvent['type'];
  /**
   * 正文开头的一截（去掉首尾空白，最多 80 个字符）；换行留着，压成一行由面板做（洛璃的回复先去掉
   * Markdown 的符号）。事件只有正文的第一行，空白合成一个空格。只有图片时为「[图片]」，只有一张贴纸时为
   * 「[贴纸 😂]」（没有 emoji 时「[贴纸]」）；都没有时为空
   */
  text: string;
  /** 事件说的那个任务、第一个 worker 的标题（见 TaskBrief、WorkerRow 的 title）；没有标题的、别的消息没有 */
  title?: string;
};

/** 会话里的一段 */
export type ApiSegment = {
  /** 本段从这个序号的消息开始：分隔线画在这条消息前面 */
  startSeq: number;
  /**
   * first：会话开始；idle：空闲太久后开始新的一段；compress：上下文太长，压缩后开始新的一段；
   * content-filter：有模型来源连着以内容过滤拒收，压缩后开始新的一段；manual：有人手动压缩；clear：有人清空了上下文
   */
  startReason: SegmentReason;
  /** 本段开始时的会话标题 */
  conversationTitle?: string;
  /** 本段开始之前全部内容的滚动摘要；第一段、清空的段没有 */
  priorSummary?: string;
  /** 谁开始的这一段（显示名，平台有不变的 id 时连同 id）：手动压缩、清空的段才有 */
  startedBy?: Author;
  /** 这一段开始的时间，ISO */
  createdAt: string;
};

/** GET /api/conversations 的返回 */
export type ConversationsResponse = { conversations: ConversationRow[] };

/** GET /api/conversations/:id 的返回：列表里的那一行，加上全部段（按 startSeq 升序） */
export type ConversationResponse = { conversation: ConversationRow; segments: ApiSegment[] };

// ─── 消息 ───────────────────────────────────────────────────────────────

/**
 * 接口里的一条消息：整条 UI 消息（与存在核心里的相同），只有工具结果的文字太长时截短。
 * GET /api/conversations/:id/messages 返回一批，SSE 的 message 事件推一条
 */
export type ApiMessage = {
  /** 会话内的顺序 */
  seq: number;
  id: string;
  role: 'user' | 'assistant';
  /** 消息的时间，ISO：用户消息是平台上的发送时间 */
  createdAt: string;
  /**
   * 整条 UI 消息（parts 与 metadata，与 ai 的 UIMessage 同一种结构）。parts 里可能有：
   * - text；reasoning（思考）；file（图片，url 是 luoli-file: 地址，宽高见 images）；
   * - 工具调用：type 是 `tool-<工具名>`，有 toolCallId、state、input，
   *   output-available 时有 output，output-error 时有 errorText；
   * - step-start 等其他段，不认识的不显示即可。
   * 工具的 output：字符串；或能转成 JSON 的值；或带图片的结果
   * `{ type: 'luoli-content', parts: [{ type: 'text', text }, { type: 'image', url, mediaType, width?, height?, bytes }], transient?, ui? }`
   * （ui 是给界面的数据，照它的 type 认，如发出的文件，见 SentFilesUi；transient 是只在当次回复交给模型的部分的描述）。
   * 结果的文字超过 2000 个字符时截成开头 2000 个字符（不是字符串的值截成 JSON 文字的开头，
   * 变成字符串；带图片的结果只截文字，图片、ui、transient 照留），errorText 先抹掉 API key 等秘密（写成 ***）再同样截。
   * 截没截、原来多长见 tools。
   * 助手消息的 metadata 里：reasoningMs 是每段思考用了多少毫秒（按 reasoning 段的顺序一一对应，
   * 中止时还在想的那段为 null；以前的消息没有，就不显示秒数）；aborted、failed、usage 等见 core。
   * 用户消息的 metadata 里：forward 是转发的来源，replyTo 是被回复的消息（ADR-0020，形状见 core 的
   * ForwardOrigin、ReplyTarget；以前的消息没有）。
   * 两种消息的 metadata 里都可能有 dismissed：移出了上下文，什么时候、谁做的（见 core）；消息照样给出整条
   */
  message: Message;
  /** 每个有结果的工具调用：toolCallId → 结果的长度 */
  tools: Record<string, ToolResultInfo>;
  /**
   * 消息里的图片（file 段，以及工具结果里的图片）：luoli-file: 地址 → 图片信息；
   * 文件已经不在了为 null（显示「图片已丢失」）
   */
  images: Record<string, ImageInfo | null>;
  /**
   * 事件（message.metadata.event，没有发言人的用户消息）说的那个任务：时间线里显示成一行灰字，如
   * 「任务到点 · 提醒小明交周报」「任务超时 · 每天 08:00 说说天气」（task-missed 给人看的说法一律叫
   * 「任务超时」）。任务已经不在表里时没有，
   * 只显示事件的正文
   */
  task?: TaskBrief;
  /** 事件说的是 worker 时，其中第一个的编号，同 WorkerRow 的 ref：标题晚到时照推来的那一行显示 */
  workerRef?: string;
  /** 它此刻的标题（见 WorkerRow 的 title）；没有标题、记录已经清理掉的没有 */
  workerTitle?: string;
};

/** 一个任务的要点 */
export type TaskBrief = {
  id: number;
  /** 任务的编号，给模型、给人看的写法，如 #a3f9c2 */
  ref: string;
  /** 做什么 */
  action: string;
  /** 生成的标题，给人看的；还没生成、没生成出来、任务内容本来就短的没有，显示 action */
  title?: string;
  /** 一句人话的周期，如「一次性」「每个工作日 08:00，到 12-31 为止」 */
  scheduleText: string;
};

export type ToolResultInfo = {
  /**
   * 结果文字原来的总长度（字符串原样，其他值转成 JSON；带图片的只算文字）；
   * 出错时是错误说明抹掉秘密以后的长度
   */
  chars: number;
  /** 接口里截短了 */
  truncated: boolean;
  /**
   * 工具的显示名（工具定义里的 title，如 fetch 为「抓取网页」，ADR-0019）：界面显示它代替工具名。
   * 工具没写显示名、已经不在装上的工具里时没有，界面照旧显示工具名
   */
  title?: string;
  /**
   * 给界面看的一句话（工具定义里的摘要，如 fetch 为「网址 · 页面标题」）；工具没写摘要、摘要出错时
   * 没有，界面显示工具名加参数的前一截
   */
  summary?: string;
  /** 用了多少毫秒，取自工具调用表；对不上时没有。参数不对、调了不存在的工具（没有执行）为 0 */
  durationMs?: number;
  /** 这次调用派出的 worker 此刻的样子；不是分派 worker、没派成、记录已经清理掉的没有。之后的变化见 worker 事件 */
  worker?: WorkerRow;
  /** 这次没有执行，也不算出错，见 ToolSkipped */
  skipped?: ToolSkipped;
};

/**
 * 没有执行、也不算出错的工具调用：她在一次回复里自己搜索、读网页最多 limit 次，已经满了、或者一步里发出的会超出，这一步的
 * 就都不执行，只换回一句话让她分派。带着它的，summary 只按参数给（没有结果可说），界面在后面写「未执行（超出 limit 次
 * 上限）」，不画成功、失败的标记，不写耗时
 */
export type ToolSkipped = { limit: number };

export type ImageInfo = {
  /** 取图片的地址：/api/files/<文件名> */
  src: string;
  /** 宽高（像素），读不出时没有 */
  width?: number;
  height?: number;
  /**
   * 这张图是动态、视频贴纸的缩略图时：贴纸原文件的地址（/api/files/<文件名>）和种类。video 是 WebM；lottie 是
   * .tgs（gzip 压缩的 Lottie JSON）。原文件没存到、已经不在时没有，界面只显示这张图
   */
  motion?: { src: string; kind: 'video' | 'lottie' };
};

/**
 * GET /api/conversations/:id/messages 的返回。查询参数：
 * - before：只取序号小于它的（往前翻时传当前最早一条的序号）；不传时从最新的取；
 * - limit：最多几条，默认 200，最多 1000。
 */
export type MessagesResponse = {
  /** 按序号升序 */
  messages: ApiMessage[];
  /** 这批之前还有更早的消息；false 时到了会话开头 */
  hasMore: boolean;
};

/**
 * POST /api/conversations/:id/read 的请求体：已经看到了第几条（序号），一般是最后一条的序号。
 * 已读位置只往前走：比现在的小时不变；比最后一条大时按最后一条算。
 * 返回更新后的那一行（ConversationRow），同时推给所有连着的面板
 */
export type MarkReadRequest = { seq: number };

// ─── 数据统计 ───────────────────────────────────────────────────────────

/**
 * 今天的汇总：核心服务的时区（设置里的时区，未填写时是系统时区，ADR-0034）今天 0 点以来开始的模型调用。只有今天的，
 * 今天以前的在 StatsHistory。GET /api/today 返回，有模型调用写入、改了时区时 SSE 的 today 事件推新的一份
 */
export type TodaySummary = {
  /** 「今天」是哪一天（核心服务的时区），YYYY-MM-DD。日期变了（过了 0 点）要重新取 */
  date: string;
  /** 核心服务的时区，如 Asia/Singapore */
  timeZone: string;
  /** 今天 0 点，ISO（UTC） */
  since: string;
  /** 回复数：用途为回复、正常完成的 */
  replies: number;
  /** 失败的回复数 */
  failedReplies: number;
  /** 以下三项：全部模型调用（回复、摘要、整理记忆、描述图片、合并往事、worker、生成标题和摘要，不论结果）之和 */
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  /**
   * 同上面三项，按用途分开：reply 回复、summary 摘要、curate 整理记忆、caption 描述图片、merge 合并往事、worker、
   * title 生成标题和摘要。七种总是都给，没有调用的全是 0；七种加起来等于上面三项。
   */
  tokensByPurpose: Record<ModelCall['purpose'], TokenTotals>;
  /**
   * 回复的耗时，毫秒，口径同 replies（正常完成的回复；失败、中止的不算）。今天没有回复时没有。给的是合计，
   * 能和过去各天的（StatsDay）再合；平均由面板除
   */
  replyTiming?: ReplyTimingTotals;
  /**
   * 各会话今天的回复数（口径同 replies）和 token（七种用途都算，口径同 tokensByPurpose），回复多的在前。没有回复、
   * 只有 token 的也列（replies 是 0）；两样都没有的不列，库里已经没有的会话也不列。各会话加起来等于总数（库里已经
   * 没有的会话的除外）
   */
  conversations: Array<{ id: string; title?: string; replies: number } & TokenTotals>;
  /**
   * 今天每 5 分钟的回复数（口径同 replies），固定 288 项：第 i 项是开始时刻在核心服务的时区的钟面时间落在
   * [i × 5 分, (i + 1) × 5 分) 的回复数，各项之和等于 replies。夏令时结束、钟面时间出现两次的那一段并进同一项；
   * 夏令时开始时被跳过的那一段是 0
   */
  slots: number[];
  /**
   * 今天每个钟点的 token（口径同 inputTokens 等三项：全部模型调用，不论结果，没记到数的按 0 计），固定 24 项：
   * 第 h 项是开始时刻在核心服务的时区的钟面小时为 h 的调用之和，各项加起来等于那三项。夏令时的规矩同 slots
   */
  tokenHours: TokenTotals[];
  /**
   * 今天 0 点以前开始的模型调用一共有多少次，不论用途和结果。和手上那份历史（StatsHistory）里的不一样，就是历史
   * 过时了，要重新取：昨天开始的调用可能过了 0 点才写入
   */
  callsBeforeToday: number;
};

/**
 * 过去每一天的汇总：核心服务的时区今天 0 点以前开始的模型调用。GET /api/stats/history 返回。
 * 没有专门的实时事件：手上的 TodaySummary 里 date、timeZone、callsBeforeToday 有一项和这里的不一样时重新取
 */
export type StatsHistory = {
  /** 算的时候「今天」是哪一天、核心服务的时区，同 TodaySummary */
  date: string;
  timeZone: string;
  /** 同 TodaySummary 的 callsBeforeToday，和 days 里的数出自同一次读取 */
  callsBeforeToday: number;
  /** 有记录的第一天（YYYY-MM-DD），即 days 的第一项；今天以前没有调用时没有 */
  firstDate?: string;
  /** days 里引用的会话，每个只写一次；标题同 TodaySummary 的 conversations */
  conversations: Array<{ id: string; title?: string }>;
  /** 从早到晚；没有调用的日子不给 */
  days: StatsDay[];
};

/**
 * 过去的一天：从它的 0 点到下一天的 0 点开始的模型调用（夏令时切换的那天不是 24 小时）。各项的口径同
 * TodaySummary 里同名的
 */
export type StatsDay = {
  /** YYYY-MM-DD */
  date: string;
  replies: number;
  failedReplies: number;
  tokensByPurpose: Record<ModelCall['purpose'], TokenTotals>;
  replyTiming?: ReplyTimingTotals;
  /**
   * 各会话的回复数和 token，列哪些、先后同 TodaySummary 的 conversations。会话写成它在 StatsHistory 的 conversations
   * 里是第几项（从 0 数），后面依次是各项数，不带键名：一年的数才不会太大
   */
  conversations: Array<
    [
      conversation: number,
      replies: number,
      inputTokens: number,
      cacheReadTokens: number,
      outputTokens: number,
    ]
  >;
  /**
   * 只有最近 10 天（昨天往前数）的有：每个钟点的回复数和 token，各 24 项，规矩同 TodaySummary 的 tokenHours
   */
  hours?: { replies: number[]; tokens: TokenTotals[] };
};

// ─── 此刻：进行中的回复 ─────────────────────────────────────────────────

/**
 * 一个进行中的回复此刻在做什么。等待合并（Telegram 被触发后先等一会儿，把接连发来的消息合在一起）；
 * 思考中（回复开始后、模型在想、工具结束后等下一步）；回复中（在输出文字）；调用工具；重试中
 */
export type LiveState = 'waiting' | 'thinking' | 'replying' | 'tool' | 'retry';

/**
 * 现场里的一个进行中的回复（含还在等待合并的）。每个会话同一时间最多一个，按 conversationId 认。
 * 回复结束（完成、出错、中止）或等待被放弃后从现场里去掉
 */
export type LiveReply = {
  conversationId: string;
  /**
   * 回复 id：核心 start 段的 messageId，回复写入历史后就是那条助手消息的 id。还在等待合并时没有；
   * 一开始就失败、没有 start 段的回复（如提示词文件有误）也没有
   */
  replyId?: string;
  state: LiveState;
  /** state 为 tool 时：最近开始、还没结束的那个工具的名字 */
  toolName?: string;
  /**
   * state 为 tool、那个工具有显示名时：它的显示名（见 ToolResultInfo.title，ADR-0019）；规矩同 toolName。
   * 面板显示这个状态时有显示名就用它，没有时用 toolName
   */
  toolTitle?: string;
  /**
   * Telegram：被触发、进入等待合并的时间，ISO。网页、CLI 的回复没有；state 为 waiting 却没有它的，
   * 是上一次回复刚结束、Telegram 还在发最后几条时又被触发，等着「再回复一次」开始
   */
  waitingSince?: string;
  /** 回复开始的时间，ISO；还在等待合并时没有 */
  startedAt?: string;
  /** Telegram：回复中又被触发，这次发出后再回复一次。网页会话：生成中又发了消息（排队），同上 */
  again: boolean;
  /**
   * 网页会话：排队的消息从这个序号起（这次回复开始之后写入、还没被回复看到的），对话里显示
   * 「排队中」。补的那次回复开始（start）、排队被取消（dequeue）或这次回复结束（end，之后紧接着
   * 开始补的那次）时就不再排队。Telegram 没有
   */
  queuedFrom?: number;
  /** 已经推出去的内容，按出现的顺序；事件里的 part 就是这里的下标 */
  parts: LivePart[];
  /** 最近一次重试 */
  retry?: LiveRetry;
  /** 这次回复里换过的模型来源，按先后；没有换过时没有 */
  switches?: LiveSwitch[];
  /**
   * 这次回复是任务到点触发的（或补的那次里有任务到点）：是哪几个任务，按先后。人发消息触发的没有。
   * 「此刻」据此标出，按平台决定是否自动展开
   */
  tasks?: LiveTask[];
};

/** 触发回复的一个任务 */
export type LiveTask = {
  id: number;
  /** 任务的编号，给模型、给人看的写法，如 #a3f9c2 */
  ref: string;
  /** 做什么 */
  action: string;
  /** 任务、第一个 worker 的标题（见 TaskBrief、WorkerRow 的 title）；插件的没有 */
  title?: string;
  /**
   * 监听任务触发的：monitor 是查到了新的东西，monitor-failed 是连续 6 小时查不到（在会话里说一次）。
   * 定时任务到点时没有。plugin：不是任务，是插件写了一条事件、要她回一次（ADR-0030）：id 是负数（这次运行里每条
   * 不同，不会和任务的 id 撞，可以当 key；重启以后从头数），ref 是空的，action 是正文的开头（不带「来自插件 …：」）。
   * worker、worker-voided：不是任务，是她派出的 worker 在后台做完了、核心服务重启而作废了：id 同样是负数，ref 是其中
   * 第一个 worker 的编号，action 是它的工作说明的开头
   */
  event?: 'monitor' | 'monitor-failed' | 'plugin' | 'worker' | 'worker-voided';
  /** event 为 plugin 时才有：是哪个插件写的 */
  plugin?: string;
  /**
   * 这个任务的处理方式是「自行决定」（监听查到了新的、event 为 monitor 的，或者定时任务到点、没有
   * event 的，或者派出这批 worker 的回复是自行决定的；监听失败、插件写的事件不会有）：由洛璃判断值不值得告知，不值得时只回约定的标记，这次
   * 回复不发出、不写入（结束事件带 discarded）。一轮的触发全是这样的任务时才认标记
   */
  decide?: true;
};

/** 工具结果的文字（见 LiveTool.output） */
export type LiveToolOutput = {
  /** 结果的文字，最多 2000 个字符：字符串原样，其他值转成 JSON；带图片的只有文字 */
  text: string;
  /** 原来的总长度 */
  chars: number;
  /** 截短了，text 只是开头 */
  truncated: boolean;
};

/** 回复里的一段：思考、文字、工具调用。step 是第几步（从 1 起，一步是向模型发一次请求） */
export type LivePart = LiveReasoning | LiveText | LiveTool;

export type LiveReasoning = {
  type: 'reasoning';
  step: number;
  /** 思考的内容（全量） */
  text: string;
  /** 开始、结束的时间（服务端），ISO：「思考了 N 秒」= endedAt − startedAt；还在想时没有 endedAt */
  startedAt: string;
  endedAt?: string;
};

export type LiveText = {
  type: 'text';
  step: number;
  /** 已经输出的文字（全量） */
  text: string;
};

export type LiveTool = {
  type: 'tool';
  step: number;
  /** 调用 id（toolCallId） */
  callId: string;
  /** 工具名 */
  name: string;
  /**
   * 参数：JSON，最多 2000 个字符；没有参数时是空字符串。太长时把里面太长的字符串值截短（以「…」结尾），仍能解析；
   * 这样还放不下（字段很多等）时截整串，以「…」结尾，不能解析
   */
  input: string;
  /** 开始、结束的时间（服务端），ISO：耗时 = endedAt − startedAt；还在跑时没有 endedAt */
  startedAt: string;
  endedAt?: string;
  /** 结束后才有：true 成功；false 出错（含超时、被中止、参数不对、没有完成） */
  ok?: boolean;
  /** 出错时：错误的一句话（模型看到的错误说明的第一行，最多 200 个字符） */
  error?: string;
  /** 结果里的图片（取图片的地址与宽高）；没有图片时没有 */
  images?: ImageInfo[];
  /** 工具的显示名（见 ToolResultInfo.title）；没写显示名的工具没有 */
  title?: string;
  /**
   * 给界面看的一句话（见 ToolResultInfo.summary）：开始时按参数给（还没有结果），结束时按参数
   * 和结果重新给；没写摘要的工具没有
   */
  summary?: string;
  /** 成功结束后才有：结果的文字，与历史消息里这次调用的相同（见 ToolResultInfo）。图片在 images 里 */
  output?: LiveToolOutput;
  /** 这次没有执行（ok 照样是 true），见 ToolSkipped */
  skipped?: ToolSkipped;
};

/** 一次重试（核心的 data-retry 段） */
export type LiveRetry = {
  /** request：请求失败后重发；stream：流中途出错后重新生成（之后紧跟一个 reset 事件） */
  phase: 'request' | 'stream';
  /** 第几次重试，共几次 */
  attempt: number;
  maxRetries: number;
  /** HTTP 状态码；网络错误、流中途出错时没有 */
  statusCode?: number;
  /** 什么时候，ISO */
  at: string;
};

/** 换了一次模型来源（核心的 data-switch 段） */
export type LiveSwitch = {
  /** 给人看的一句话，写好了原因和换到哪家，照着显示，如「无法连接「主网关」，已改用「备用」」 */
  text: string;
  /** 什么时候，ISO */
  at: string;
  /** 在 parts 的第几段前面，等于 parts 的长度时在末尾。之后有几段作废了（reset）时，最多是 keep */
  part: number;
};

/**
 * 现场：全部进行中的回复，以及它包含到了第几个 live 事件。hello 里带着，面板据此重建「此刻」，
 * 之后收到的 live 事件都是在它之后发生的（seq 从 seq + 1 起，一个不缺、不重）
 */
export type LiveSnapshot = {
  /** 现场已经包含的最后一个 live 事件的序号；还没有过时为 0 */
  seq: number;
  replies: LiveReply[];
};

/** 每个 live 事件都有的字段 */
type LiveBase = {
  /**
   * 序号：服务每推一个 live 事件加一（所有会话共用）。面板收到的序号总是接着 hello 里 live.seq 往下，
   * 比它小或相等的可以丢掉（不会出现）
   */
  seq: number;
  conversationId: string;
  /** 回复 id，知道时才有（见 LiveReply.replyId） */
  replyId?: string;
  /** 这件事发生的时间（服务端），ISO */
  at: string;
};

/**
 * 回复还在进行的事件带上这次回复此刻的状态（这个事件之后的），与现场里的 state、toolName、toolTitle 相同
 */
type LiveProgress = LiveBase & { state: LiveState; toolName?: string; toolTitle?: string };

/**
 * 「此刻」的实时事件（SSE 的 live 事件），按 type 区分。同一个回复的事件按流里的顺序推；
 * 逐字的文字与思考攒约 50 毫秒合成一个事件，其余的马上推。part 是现场里 parts 的下标
 */
export type LiveEvent =
  /** Telegram 被触发，进入等待合并 */
  | (LiveProgress & { type: 'wait' })
  /**
   * Telegram 回复中又被触发，或网页会话生成中又发了消息（排队）：这次发出后再回复一次。
   * 回复刚结束、下一次还没开始时被触发，现场里新建一条等待中的。网页会话带 queuedFrom
   */
  | (LiveProgress & { type: 'again'; queuedFrom?: number })
  /** 网页会话排队的补回复被取消（发那条消息的请求断开了）：现场里那条的 again、queuedFrom 去掉 */
  | (LiveProgress & { type: 'dequeue' })
  /** 等待合并被放弃，不回复了（如服务退出），现场里去掉这个会话 */
  | (LiveBase & { type: 'cancel' })
  /**
   * 回复开始（at 即开始的时间）。之前在等待合并的，接着用同一条现场（waitingSince 照旧）。
   * again、queuedFrom 是这次回复开始时的「又被触发」与排队（开始之前就又被触发、排了队的接着算；
   * 上一次回复刚结束时又被触发的，这次就是「再回复一次」，不算），面板照它设。服务总会带上
   * again；没有时当作 false
   */
  | (LiveProgress & {
      type: 'start';
      again?: boolean;
      queuedFrom?: number;
      /** 任务到点触发的回复：是哪几个任务（见 LiveReply.tasks）；人发消息触发的没有 */
      tasks?: LiveTask[];
    })
  /** 开始一段思考，在 parts 末尾新加一段（下标 part） */
  | (LiveProgress & { type: 'reasoning-start'; part: number; step: number })
  /** 思考的内容接上 text */
  | (LiveProgress & { type: 'reasoning-delta'; part: number; text: string })
  /** 这段思考结束（at 即结束的时间） */
  | (LiveProgress & { type: 'reasoning-end'; part: number; startedAt: string })
  /** 文字接上 text；part 等于 parts 的长度时在末尾新加一段文字 */
  | (LiveProgress & { type: 'text-delta'; part: number; step: number; text: string })
  /** 开始调用工具，在 parts 末尾新加一段（at 即开始的时间） */
  | (LiveProgress & {
      type: 'tool-start';
      part: number;
      step: number;
      callId: string;
      name: string;
      input: string;
      /** 工具的显示名（见 ToolResultInfo.title）；没写显示名的工具没有 */
      title?: string;
      /** 给界面看的一句话（按参数，还没有结果）；没写摘要的工具没有 */
      summary?: string;
    })
  /** 工具调用结束（at 即结束的时间）。出错、超时、被中止都是 ok: false */
  | (LiveProgress & {
      type: 'tool-end';
      part: number;
      callId: string;
      startedAt: string;
      ok: boolean;
      error?: string;
      images?: ImageInfo[];
      /** 成功时才有，见 LiveTool.output */
      output?: LiveToolOutput;
      /** 工具的显示名（见 ToolResultInfo.title）；没写显示名的工具没有 */
      title?: string;
      /** 给界面看的一句话（按参数和结果）；没写摘要的工具没有 */
      summary?: string;
      /** 这次没有执行（ok 照样是 true），见 ToolSkipped */
      skipped?: ToolSkipped;
    })
  /** 要重试了 */
  | (LiveProgress & { type: 'retry'; retry: LiveRetry })
  /**
   * 换了模型来源，下一次请求发给另一家：接在现场的 switches 后面。前一家重试过的，排在那几个 retry 之后。这一步已经推出过内容时，
   * 之后有一个 reset
   */
  | (LiveProgress & { type: 'switch'; switch: LiveSwitch })
  /**
   * 流中途出错、重新生成：这一步已经推出的内容作废，parts 只留前 keep 段（即这一步之前的）。
   * 在 phase 为 stream 的 retry 或者 switch 之后；几家都失败、换掉图再从前面的一家重新来时，前面没有这两种
   */
  | (LiveProgress & { type: 'reset'; step: number; keep: number })
  /**
   * 回复结束（at 即结束的时间），现场里去掉这个会话。之前还开着的思考、工具调用，先各推一个
   * reasoning-end、tool-end（工具的 error 为「工具调用未完成」）
   */
  | (LiveBase & {
      type: 'end';
      /** completed：正常完成；failed：出错；aborted：被中止（含前端不读了、取消） */
      outcome: 'completed' | 'failed' | 'aborted';
      /** 回复开始的时间：用时 = at − startedAt */
      startedAt: string;
      /** 正常完成时：各步之和；服务端没报的项没有 */
      usage?: Usage;
      /**
       * 出错时：给人看的一句话，核心按失败的种类写的（「请求过于频繁」「请求失败（400）：…」，见 core/failure.ts）；
       * 不是模型服务的错时为错误说明的第一行。最多 200 个字符，抹掉了 key
       */
      error?: string;
      /** 出错且模型服务回了 HTTP 状态码（400～599）时才有 */
      statusCode?: number;
      /** 这次结束之后的「上次回复」：正常完成时就是这一次（丢掉的也算） */
      lastReply?: LastReply;
      /**
       * 正常完成，但这是「自行决定」的回复、洛璃回了约定的标记：什么都没发出、没写入历史。
       * 只在 outcome 为 completed 时可能有
       */
      discarded?: true;
    });

// ─── worker ──────────────────────────────────────────────────────────────

/**
 * 一个 worker 的状态：执行中（派它的那次回复在等）；后台执行中；已完成；执行失败；已中止；已作废（核心服务重启时没做完）
 */
export type WorkerState = 'running' | 'background' | 'completed' | 'failed' | 'aborted' | 'voided';

/**
 * 她派出的一个 worker 此刻的样子。SSE 的 worker 事件推一整行（开始、进到下一步、开始和结束一次工具调用、转到后台、结束时；
 * 同一个 worker 一秒最多推一次，结束的那次马上推），连上时 hello 里带着正在做的，历史消息里分派它的那次调用也带着
 * （ToolResultInfo.worker）。结束满 30 天的清理掉，之后哪里都没有
 */
export type WorkerRow = {
  /** 编号，给人看的写法，如 #a3f9c2。放进接口的路径时带不带 # 都认（带的要编码成 %23） */
  ref: string;
  conversationId: string;
  /** 派它的那次回复（写进历史后就是那条助手消息的 id） */
  replyId: string;
  /** 是那次回复里的哪次工具调用（toolCallId）；这个功能以前派的没有 */
  toolCallId?: string;
  /** 工作说明的开头，一行，最多 100 字（末尾加「…」） */
  excerpt: string;
  /** 生成的标题，给人看的；还没生成、没生成出来的没有，显示 excerpt */
  title?: string;
  /** 结论的摘要，一句话；已完成、生成出来了才有。可能在结束以后几秒才到，到时再推一次这一行 */
  summary?: string;
  status: WorkerState;
  /** 开始、结束的时间，ISO；还在做时没有 endedAt */
  startedAt: string;
  endedAt?: string;
  /** 做到第几步，从 1 数；结束以后是走完的最后一步。还没开始第一步、没有留下过程的没有 */
  step?: number;
  /** 正在执行的工具（最近开始、还没结束的那个）；此刻没有在执行工具时没有。title 见 ToolResultInfo.title */
  tool?: { name: string; title?: string };
  /** 花的 token；已完成、模型服务报了才有 */
  usage?: Usage;
};

/** 过程里的一段，样子同「此刻」现场里的；思考、文字另外最多留 4000 个字符，chars 是原来的总长度，truncated 是截短了 */
export type WorkerPart =
  LiveTool | ((LiveReasoning | LiveText) & { chars: number; truncated: boolean });

/**
 * 过程里的一步（向模型发一次请求）。输出途中出错重来的、断了接着请求的，作废的半截不在里面。整步太大（存成 JSON 超过
 * 100 KB）时，从最后一个工具往前去掉结果的文字（output.text 是空的，truncated 为 true），还不够再去掉参数（input 是「…」）
 */
export type WorkerStep = {
  step: number;
  parts: WorkerPart[];
  /** 去掉结果和参数还是太大，末尾有这么多段没有留下；平时没有 */
  omitted?: number;
};

/** worker 存的一个文件。只列出来，不能从面板下载 */
export type WorkerFile = {
  /** 编号，写法同 WorkerRow.ref */
  ref: string;
  name: string;
  mediaType: string;
  bytes: number;
};

/**
 * GET /api/workers/:ref 的返回：那一行，加上工作说明的全文、结论或失败的原因、过程、存的文件。正在做的，过程的最后一步
 * 可能还没走完；开着详情时收到这个 worker 的 worker 事件就重新取一次。没有这个编号、清理掉了的 404。
 * POST /api/workers/:ref/stop（请求体 {}）中止它，还在等的、在后台的都行，返回中止以后的 WorkerRow；没有的 404，已经
 * 结束的 409
 */
export type WorkerDetail = WorkerRow & {
  instructions: string;
  /** 已完成的才有：结论的全文 */
  conclusion?: string;
  /** 执行失败的才有：原因 */
  error?: string;
  /** 按先后；这个功能以前派的是空的 */
  steps: WorkerStep[];
  /** 按存的先后 */
  files: WorkerFile[];
};

// ─── 对话（网页会话与 CLI 会话）──────────────────────────────────────────

/**
 * POST /api/chat 的请求体：在网页会话或 CLI 会话里发一条消息，或重试（只有网页）。返回回复的
 * UI message stream（`createUIMessageStreamResponse`，网页用 `useChat` 接，CLI 自己读），段的类型
 * 是 ChatChunk；带 detached 时不返回流，见下。
 * - 发消息：platform（哪种会话：'web' 或 'cli'，不写时是 'web'）、conversationId（新会话不带，服务
 *   按 platform 新建）、text、files（先用 POST /api/files 上传得到的 luoli-file: 地址，最多 10 个）；
 *   text 与 files 至少有一样。消息马上写进历史。
 *   - 网页：发言人是 LUOLI_WEB_NAME，请求不带 author（带了 400）。
 *   - CLI：author 必须有（发言人的名字，去掉首尾空白后不能是空的，否则 400）。
 *   - 已有的会话，平台必须和 platform 一样（网页不能往 CLI 会话里发，反过来也不行，Telegram 的会话
 *     都不行），不一样 400。
 *   - 这个会话空闲：开始回复，回复的流就在这个响应里。
 *   - 正在回复（或已有排队的）：消息排队。响应里先有 data-queued，然后等着；当前回复结束后补一次
 *     回复，看到期间所有新消息，补回复的流交给排队的最后一个请求。前一个排队的请求在后一个排进来时
 *     马上以 data-queue-end（merged）结束（一个会话最多只有一个排队的请求连着，省浏览器的连接）。
 *     当前回复出错也照样补。
 * - 重试：{ conversationId, retry: true }，不带消息，只给网页会话（CLI 会话 400）。会话正在回复或有排队时 409。只有上一次回复
 *   出错时才能重试：最后一条是出错的助手回复（metadata.failed），或者出错时一步都没写进历史、最后
 *   一条还是那条用户消息（服务这次运行期间记着；重启后、之后又有新消息时不算）。中止的回复、中止时
 *   取消了补回复留下的用户消息都 409。
 * - 请求断开（关页面、useChat 的 stop）：中止它的那次回复（半截写进历史，标记 aborted）。
 *   接补回复的那个排队请求断开时，按 clientId 看这一轮排队的消息：有别的客户端发的，补回复照常，
 *   只是流没人接（照常写进历史、「此刻」照常显示）；全是这个客户端的（比如网页关掉了发这几条的
 *   标签页、只有一条），取消补回复。发起当前回复的请求断开而回复中止、又有排队时，服务先等 300
 *   毫秒再决定（同一个页面的几个请求是先后几毫秒断开的）。要同时中止当前回复并取消补回复，
 *   用 POST /api/chat/:id/abort。
 * - detached: true（安卓 app 用，发完常常马上锁屏、断线）：只给网页会话（platform 是 'cli' 或 CLI 会话 400），
 *   发消息、重试都能带。消息写进历史、回复开始或排上队以后马上回 202（ChatAcceptedResponse），之后请求断没断开都
 *   不影响回复，内容从实时事件看。排队时它不接补回复的流，也不顶替已经连着的排队请求；这一轮有它的消息，
 *   别的请求断开都不取消补回复。中止仍用 POST /api/chat/:id/abort。
 * 流的第一段是 data-conversation（会话 id、这条消息的序号、新会话的临时标题）；响应头
 * X-Conversation-Id 也是会话 id。流里的错误文字（error 段、工具出错的 errorText）抹掉了 API key 与
 * Telegram token（含它们在 JSON 里转义后的写法），写成 ***。
 * 出错：400 参数不对、图片不在、平台不对，404 会话不存在，409 见上，503 服务正在退出，都是
 * ErrorResponse
 */
export type ChatRequest =
  | {
      platform?: 'web' | 'cli';
      conversationId?: string;
      /** CLI 的发言人名字；网页不带 */
      author?: string;
      /**
       * 客户端 id：每个网页标签页、每个 CLI 进程各一个，随机生成、只在内存里。排队的最后一个请求
       * 断开时，按它判断这一轮里还有没有别人的消息（见上）；不带时这个请求自己算一个客户端。带 detached 时不看它
       */
      clientId?: string;
      text?: string;
      files?: string[];
      /** 断开以后照常回复完（见上）；只给网页会话 */
      detached?: true;
      retry?: undefined;
    }
  | { conversationId: string; retry: true; detached?: true };

/** POST /api/chat 带 detached 时的响应（202）：和流的第一段 data-conversation 是同一份 */
export type ChatAcceptedResponse = ChatData['conversation'];

/** 对话的流里服务自己加的数据段（都是 transient，不进消息）：核心的 retry，加上下面几种 */
export type ChatData = MessageData & {
  /** 流的第一段；带 detached 时没有流，这一份就是响应（ChatAcceptedResponse） */
  conversation: {
    conversationId: string;
    /** 发出的这条消息的序号；重试时没有 */
    seq?: number;
    /** 新建的会话：临时标题（第一句的前 16 个字，超出加「…」；只有图片时为「图片」）；已有的会话、重试时没有 */
    title?: string;
  };
  /** 这条消息在排队：当前回复结束后补一次回复（补回复的流也会接在这个响应里，除非又有新的排进来） */
  queued: { fromSeq: number };
  /**
   * 排队的请求不带回复就结束了，写在结束之前：
   * - merged：后面又排进来一条，补回复交给了后来的请求，那次回复会看到这条；
   * - answered：正在进行的那次回复其实已经看到了这条（它开始读历史之前就写进去了），不用再补；
   * - cancelled：补回复被取消了（POST /api/chat/:id/abort、服务退出），这条留在历史里、没有回复。
   * 自己断开的请求收不到它
   */
  'queue-end': { reason: 'merged' | 'answered' | 'cancelled' };
  /**
   * 工具调用给人看的两样（算法同「此刻」）：写在这个调用的 tool-input-available、tool-output-available、
   * tool-output-error 各段之前，紧挨着它，只管紧接着的那一段。summary 是工具定义里的摘要（调用时按参数，
   * 完成时按参数与结果，出错时按参数），没有摘要时没有；title 是工具的显示名（ADR-0019），没写显示名的
   * 工具没有。skipped 是这次没有执行（见 ToolSkipped），只在 tool-output-available 之前的那一段里。都没有时不写这一段
   */
  'tool-summary': {
    toolCallId: string;
    summary?: string;
    title?: string;
    skipped?: ToolSkipped;
  };
};

/** 对话的流里的消息与段（网页的 useChat 用这个类型） */
export type ChatMessage = UIMessage<MessageMetadata, ChatData>;
export type ChatChunk = InferUIMessageChunk<ChatMessage>;

/**
 * POST /api/chat/:id/abort：中止这个会话进行中的回复，同时取消排队的补回复（排队的消息留在历史里）。
 * 网页按 Esc、点中止都用它，另一个标签页也能中止。请求体用不到，但和别的 POST 一样要带
 * Content-Type: application/json（访问控制的要求，不带的 415），请求体写 {}
 */
export type AbortResponse = {
  /** 有进行中的回复或排队被取消了 */
  aborted: boolean;
};

// ─── 指令（压缩、清空）────────────────────────────────────────────────────

/** 指令：compact 是手动压缩（之前的对话并成摘要），clear 是清空上下文 */
export type CommandKind = 'compact' | 'clear';

/**
 * POST /api/conversations/:id/compact、POST /api/conversations/:id/clear 的请求体：执行人的名字
 * （1～100 个字符，去掉首尾空白后不能是空的），记在新的一段上。现在只收 CLI 会话。
 * 开始之前就能判断的照 ErrorResponse 返回：404 没有这个会话，400 不是 CLI 会话、参数不对，
 * 415 不是 JSON，503 核心服务正在退出。其余情况返回一串 CommandEvent：text/event-stream，
 * 一个事件一行 `data: {JSON}`，事件之间空一行，最后一行是 `data: [DONE]`（和对话接口的流一样）；
 * 每 25 秒插一行注释 `: ping` 作心跳。
 * 会话空着（没有进行中的回复、排队的补回复、前面的指令）时马上执行，否则先发 waiting，等它们全部结束
 * 再执行；同一个会话的指令按到达的先后一个个执行。执行期间往这个会话发的消息照常写进历史、开始回复，
 * 回复等这次指令做完再读上下文。
 * 断开请求就是取消：还在等的不执行；进行中的压缩中止（段不变）；清空很快，已经开始的照常做完
 */
export type CommandRequest = { author: string };

/**
 * 指令的结果。cleared：已清空；already-empty：上下文本来就是空的（没有消息也没有摘要），什么都没做；
 * compacted：已压缩；nothing-to-compact：当前段还没有消息，什么都没做；aborted：被中止（服务退出），
 * 没有执行或者压缩到一半停下，段不变
 */
export type CommandResult =
  'cleared' | 'already-empty' | 'compacted' | 'nothing-to-compact' | 'aborted';

/**
 * 指令的流里的一个事件，按顺序：waiting（要等，不用等时没有）、start（轮到它，开始执行）、
 * 最后 result 或 error 之一，然后流结束。error 是执行出错（如压缩时模型报错），带一句原因，
 * 抹掉了 API key 与 Telegram token
 */
export type CommandEvent =
  | { type: 'waiting' }
  | { type: 'start' }
  | { type: 'result'; result: CommandResult }
  | { type: 'error'; error: string };

/**
 * POST /api/commands/:name（ADR-0030，CLI 用）：执行插件的一条指令。conversationId 是指令所在的会话（CLI 还没发过
 * 第一句时没有），author 是发指令的人，args 是指令后面的文字。没有这条指令时回 404（CLI 照普通消息发出去），
 * 核心服务正在退出时回 503。客户端断开就中止这条指令
 */
export type PluginCommandBody = { conversationId?: string; author: string; args?: string };

/**
 * 插件的指令的结果：text 是要回的文字（插件没回时没有）；执行出错、到时时 error 是那一句；aborted 是被中止了
 * （核心服务开始退出），CLI 照回复被中止时的样子显示
 */
export type PluginCommandResponse =
  { ok: true; text?: string } | { ok: false; error: string; aborted?: true };

/**
 * POST /api/files：上传一张图片。请求体就是图片的原始字节，Content-Type 是图片的类型
 * （image/png、image/jpeg、image/webp、image/gif，不收动图），这是「只收 JSON 请求体」的例外。
 * 每张不超过 20 MB（超过 413，不读完）；内容与声明的类型不符 400；类型不收 415。
 * 按内容存，同样的图片只存一份；上传了没发出去的不清理
 */
export type UploadResponse = {
  /** 文件存储里的地址，发消息时放进 files */
  url: string;
  mediaType: string;
  /** 取图片的地址：/api/files/<文件名> */
  src: string;
  bytes: number;
  /** 宽高（像素），读不出时没有 */
  width?: number;
  height?: number;
};

// GET /api/files/:name（HEAD 也收，只回响应头）：文件存储里的文件本身（ADR-0024，各种类型）。:name 是地址里
// `luoli-file:` 后面的那一段。
// - 名字不是文件存储的格式（哈希加类型表里的扩展名）400，文件不存在 404，都是 ErrorResponse；
// - Content-Type 照类型；文本类（text/*、application/json）带 `; charset=utf-8`；text/html 当
//   `text/plain; charset=utf-8` 给；
// - 图片、视频、音频内联（<img>、<video>、<audio> 直接引用）；别的类型下载（Content-Disposition: attachment）；
// - 查询参数 download（文件名，编码后）：不管什么类型都下载，存成这个名字（去掉路径、控制字符、引号；扩展名
//   不是这种类型常见的就换成、补上标准的，如 PNG 的 evil.exe 存成 evil.png）；面板的下载钮都走这个；
// - 都带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox allow-same-origin`（别的响应的
//   CSP 不盖掉它）；长缓存，但只许浏览器存（`private`：按内容命名，内容不会变；中间的缓存不留）；
// - 视频拖进度：认单个范围的 Range（`bytes=a-b`、`bytes=a-`、`bytes=-n`），回 206 和 Content-Range；范围不成立
//   416（`Content-Range: bytes */<大小>`）；几个范围的、写法不对的照没有 Range 回整个文件；都带
//   `Accept-Ranges: bytes`。

// ─── 任务 ───────────────────────────────────────────────────────────────

/**
 * 一个任务（ADR-0010）。GET /api/tasks 返回进行中的与最近 30 天里结束的，SSE 的 task 事件推一个
 * （新建、到点、完成、取消时，这一行的新样子；改了时区时列表里的每一个都推一次，ADR-0034）。时间都是 ISO（UTC）
 */
export type TaskRow = TaskBrief & {
  /** 任务所在的会话 */
  conversation: {
    id: string;
    platform: string;
    kind: ConversationKind;
    /** 同会话列表的 title */
    title?: string;
  };
  /**
   * 什么时候到点（与核心存的相同）：once 带 at（ISO）；周期的带 time（HH:mm，核心服务的时区），
   * weekly 带 weekday（1 是周一，7 是周日），monthly 带 day（1–31，那个月没有这一天时在最后一天），
   * 可以带 until（截止的时刻，ISO，截止那天本地的 23:59:59.999）。监听任务是 monitor 带描述，
   * 同样可以带 until（ADR-0015）。一句人话见 scheduleText
   */
  schedule: TaskSchedule;
  /** active 进行中；done 已完成（一次性的到点了或任务超时，周期的过了截止）；cancelled 已取消 */
  status: TaskStatus;
  /** 下次到点；进行中的才有 */
  nextDueAt?: string;
  /**
   * 定时任务的处理方式写成的字，只在自行决定时有（「自行决定」，说法同 list_tasks、建任务的结果，由服务给，
   * 面板照它显示）；触发回复的定时任务没有。监听任务也没有：它的处理方式在 monitor 的 facts 里
   */
  modeText?: string;
  /** 上次到点（按约好的时刻）；还没到过点时没有 */
  lastDueAt?: string;
  /** 到点了几次（错过的不算） */
  dueCount: number;
  /** 谁让建的：发言人当时的名字，平台提供时还有 uid */
  requestedBy: { id?: string; name: string };
  /** 由插件经 ctx.tasks 创建（ADR-0030）时是插件名；这时 requestedBy 的名字写「插件 {插件名}」，面板照它显示 */
  plugin?: string;
  createdAt: string;
  /** 完成或取消的时间；进行中的没有 */
  endedAt?: string;
  /** 监听任务才有（ADR-0014）：描述和检查的状态。监听任务没有下次到点 */
  monitor?: TaskMonitor;
};

/** 监听任务在任务列表里的样子 */
export type TaskMonitor = {
  /** 洛璃写的描述，原样 */
  description: Readonly<Record<string, unknown>>;
  /** 写成人话的一行，如「每 10 分钟执行一次 · 和风天气 · 天气预警」（和 scheduleText 相同） */
  line: string;
  /**
   * 写成人话的几行（展开以后看），按这个次序：监听对象、参数（有参数时）、监听间隔、触发规则、监听范围、
   * 事件内容、处理方式、截止日期（有截止日期时）。说法同 list_tasks 和建、改任务的结果，每项最多 2000 个字，超出的
   * 用「……」收尾
   */
  facts: Array<{ label: string; text: string }>;
  /** 上次检查（成功、失败都算）；还没查过时没有 */
  lastCheckedAt?: string;
  /** 上次查通 */
  lastSuccessAt?: string;
  /** 现在查不到：从什么时候起、最近一次的原因；查得通时没有 */
  failing?: { since: string; reason: string };
  /**
   * 最近一次查通时 items 的路径在返回数据中不存在（或为 null），按 0 条处理；路径在时没有。
   * 执行失败时不动这个标志，所以它会和 failing 同时出现（说的是失败之前最后一次查通的情况）：用的地方要先看 failing
   */
  itemsMissing?: true;
  /** 触发规则（ADR-0015）：new 出现新条目时触发，match 条件成立时触发 */
  trigger: 'new' | 'match';
  /** 条件成立的任务当前的状态；新条目的任务、状态还没定下来（对账补上、待下次执行）时没有 */
  match?: {
    /** 最近一次查通时条件成立没有 */
    matching: boolean;
    /** matching 上一次变化的时刻（ISO） */
    since: string;
    /** 待命：下一次成立时触发 */
    armed: boolean;
    /** 描述里的 rearm_minutes（填了时） */
    rearmMinutes?: number;
    /** 最近一次查通时取到几条、几条符合 where */
    total: number;
    matched: number;
    /**
     * 写成人话的状态，同 list_tasks 里的那一段：「条件当前成立，自 11-20 10:10 起」「条件当前不成立，
     * 自 11-20 12:00 起，连续不成立满 60 分钟后重新待命」
     */
    text: string;
  };
};

/** GET /api/tasks 的返回：按建立先后 */
export type TasksResponse = { tasks: TaskRow[] };

// ─── 设置（ADR-0016）──────────────────────────────────────────────────────

/** 设置的分组：通用、模型、回复、Telegram、账号（ADR-0034），插件的项都在 tools（工具与服务，ADR-0023） */
export type SettingGroup = 'general' | 'model' | 'reply' | 'telegram' | 'account' | 'tools';

/**
 * 插件的一项属于谁（ADR-0023）：插件名；属于某个服务的凭据（出现在那个服务的 env 里）和服务自动有的三项带
 * 服务名。role：credential 凭据、setting 插件的设置项、enabled 服务的开关、max-requests 服务的每日请求上限、
 * min-interval 服务的监听最短间隔、tool 工具的开关（每个工具都有，插件的、核心服务自己的都是）
 */
export type SettingOwner =
  | {
      plugin: string;
      service?: string;
      /** installed 是插件的「已安装」（LUOLI_PLUGIN_<插件名转大写>，ADR-0030） */
      role: 'credential' | 'setting' | 'enabled' | 'max-requests' | 'min-interval' | 'installed';
    }
  | {
      /** 工具的开关（LUOLI_TOOL_<工具名转大写>）：哪个工具；插件的工具另带插件名 */
      role: 'tool';
      tool: string;
      plugin?: string;
    };

/**
 * 设置的类型：text 文字；url 地址（http、https）；secret 密钥（不给值，只给有没有设置）；int 整数；
 * switch 开关；ids 数字 id 的列表（白名单）；words 词的列表（唤醒词，已转小写）
 */
export type SettingKind = 'text' | 'url' | 'secret' | 'int' | 'switch' | 'ids' | 'words';

/** 值的来历：设置文件（在面板中修改过）、环境变量、默认值 */
export type SettingSource = 'file' | 'env' | 'default';

/**
 * 一项设置的值：int 是数字（环境变量的单位：秒、分钟，不换算），switch 是布尔，ids、words 是字符串数组，
 * text、url 是字符串
 */
export type SettingValue = string | number | boolean | string[];

type SettingItemCommon = {
  /** 名字，就是环境变量名，如 LUOLI_MAX_STEPS */
  name: string;
  group: SettingGroup;
  source: SettingSource;
  /** 合并以后必须有值；现在没有这样的项（接口地址、模型在模型来源里，见 ModelSource） */
  required: boolean;
  /**
   * 插件的项才有（ADR-0023）：插件声明的名称；服务的两项限制的名称由服务端给（「每日请求上限」
   * 「监听最短间隔」）
   */
  title?: string;
  /** 插件的项才有：属于哪个插件、哪个服务，是哪一种 */
  owner?: SettingOwner;
  /** 插件的项有说明时才有：一句说明（服务的「监听最短间隔」也有） */
  desc?: string;
  /** 显示用的单位：插件的设置项声明了时才有；服务的两项限制是「次」「分钟」 */
  unit?: string;
  /** 插件的整数设置项声明了步长时才有：数字框的加减钮一次加减多少（不写时是 1；不参与校验） */
  step?: number;
  /** 多行的项（私钥的 PEM 这样的凭据）才有：值可以有换行 */
  multiline?: true;
  /**
   * 能由文件给出的凭据才有：那个环境变量（启动项）的名字、设没设。自己没有值、那个环境变量设了时，
   * 值是那个文件的内容（接口里不给路径）
   */
  file?: { env: string; set: boolean };
  /**
   * 插件的设置项才可能有（ADR-0025）：插件安装时报的一行状态（给人看的字，最多 100 个字符），如「浏览器渲染」
   * 开关下面的「obscura 0.2.8」「未找到 obscura」。插件卸载时撤掉（ADR-0030）；没报时没有
   */
  status?: string;
};

/**
 * GET /api/settings 里的一项设置。密钥（secret）不给值，只给有没有设置；其余给当前的值。地址（url）的值、
 * 默认值、退回的值都是抹过的：用户名、密码和查询参数的值（没有 = 的整项算值）换成 ***（ADR-0034；PATCH 时原样
 * 送回抹过的样子算没改）。
 * fallback 只在来历是 file 时有：从设置文件里拿掉（恢复）以后是什么
 */
export type SettingItem =
  | (SettingItemCommon & {
      kind: 'secret';
      set: boolean;
      fallback?: { source: 'env' | 'default'; set: boolean };
    })
  | (SettingItemCommon & {
      kind: Exclude<SettingKind, 'secret'>;
      /**
       * 当前的值；没有值时（必填的项恢复以后、没填的可选项）没有。向量服务的两个前缀（keepEmpty）：来历是设置文件、
       * 值是空字符串时是「不加前缀」；没设时来历是默认值（或环境变量），值是默认的前缀
       */
      value?: SettingValue;
      /** 默认值；没有默认值的项没有。LUOLI_WEB_NAME 是实际的系统用户名 */
      default?: SettingValue;
      /** 整数项的下限、上限（有的才给） */
      min?: number;
      max?: number;
      /** 只许这几个值的整数项才有（Files API 文件保留时间的 1、7、30 天）：面板上是几个选项 */
      options?: number[];
      /**
       * 两个白名单（LUOLI_TELEGRAM_CHATS、LUOLI_TELEGRAM_USERS）：当前值里核心服务认得的 id → 名称（Telegram
       * 会话的标题：群是群名，私聊是对方的显示名）。没有会话、会话没有标题的 id 不列；读会话出错时没有这一样。
       * 名称不是设置的一部分，不存、不参与校验
       */
      names?: Record<string, string>;
      /** 恢复以后的来历和值（没有默认值、环境变量也没设时没有 value） */
      fallback?: { source: 'env' | 'default'; value?: SettingValue };
    });

/**
 * 只读的启动项（只来自环境变量，改了要重启）：名字加一个显示用的值，路径都是绝对路径，Bot API 地址里的用户名、
 * 密码和查询值换成 ***（ADR-0034）。Bot token 不给值，只给有没有设置
 */
export type StartupItem =
  { name: string; value: string } | { name: string; secret: true; set: boolean };

/**
 * 一个工具（ADR-0023）：全部可能出现的工具都列（插件的、核心服务自己的，不管此刻装没装上），照发给模型的次序
 */
export type SettingsTool = {
  name: string;
  /** 显示名；没有显示名的是工具名 */
  title: string;
  /** 来自哪个插件；核心服务自己的工具没有 */
  plugin?: string;
  /** 它的开关（LUOLI_TOOL_<工具名转大写>）开没开；关着时不发给模型 */
  enabled: boolean;
  /** 此刻装没装上：凭据齐了，要服务的有服务安装着；不看开关 */
  installed: boolean;
  /** 没装上时：缺的凭据名（缺凭据的插件工具） */
  missing?: string[];
  /** 没装上的原因是一个服务都没安装（读取文档、调用服务、测试监听、查看动态四个工具） */
  needsService?: true;
  /** 能不能测试凭据（插件声明了它的测试方法，见 POST /api/settings/probe） */
  testable: boolean;
  /**
   * 今天（核心服务的时区）被调用了几次、其中没成功的几次（工具调用表里结果不是 completed 的）。只在
   * GET /api/settings 里有（取的时候现算），settings 事件里没有
   */
  callsToday?: { total: number; failed: number };
  /**
   * 插件声明了每天上限的工具（ADR-0023）：名称（如「今日搜索」）、今天的数、此刻的上限。只在 GET 里有
   */
  quota?: { title: string; today: number; max: number };
  /**
   * 此刻发给模型的那一份工具说明的原文（只有工具的说明，不带参数的说明）。装着的取这次回复会用的那一份定义
   * （「测试监听」关着时任务工具是不带监听部分的那一份），没装上的取全部工具清单里的那一份。能分派 worker 时是她自己
   * 用的那一份；只归 worker 的工具是 worker 的那一份。只在 GET 里有
   */
  description?: string;
  /** 能分派 worker、worker 也有这个工具、两份说明不一样时才有：worker 用的那一份。只在 GET 里有 */
  workerDescription?: string;
  /**
   * 用合并后的那份记忆的会话（ADR-0042），发给模型的是这一份说明，上面的是给其他会话的。只有合并着时，记忆的三个工具有；
   * 只在 GET 里有
   */
  sharedDescription?: string;
};

/**
 * 一组工具（ADR-0023）：每个正在运行、带工具的插件一组（照插件名，ADR-0030），然后是核心服务自己的几组（外部服务、任务、
 * 监听、记忆），落不进哪一组的工具各自成一组。启动时定下来。组没有自己的开关：拨组的开关就是一次送这一组
 * 全部工具的开关
 */
export type SettingsToolGroup = {
  /** 插件的组是插件名；核心服务的组是 services、tasks、monitors、memory、history、files、captions、worker；单独成组的是 tool:<工具名> */
  id: string;
  title: string;
  desc?: string;
  /** 插件的组：插件名 */
  plugin?: string;
  /** 组里的工具名，照发给模型的次序 */
  tools: string[];
  /** 这一组的总开关是哪一项设置（记忆：LUOLI_MEMORY；图像描述生成：LUOLI_IMAGE_CAPTIONS；worker：LUOLI_WORKER） */
  master?: string;
  /** 至少安装一个服务才有的组（外部服务、监听） */
  needsService?: true;
  /**
   * 这次运行用不了（不管开关）：历史消息这一组在 search.db 打不开时（两个工具这次运行都不给）。面板这一组的状态写
   * 「不可用」，右栏的状态一行写「检索历史消息不可用：索引库无法打开」
   */
  unavailable?: true;
};

/** 插件注册的一个服务（装上的、没装上的都列，照插件名的先后） */
export type SettingsService = {
  name: string;
  /** 给人看的名称，如「和风天气」 */
  title: string;
  /** 一句话的简介 */
  summary: string;
  /** 来自哪个插件 */
  plugin: string;
  /** 开关（<服务名>_ENABLED）开没开；关着时是停用，当作没安装（ADR-0023） */
  enabled: boolean;
  /** 能不能测试凭据（服务声明了测试用的接口，见 POST /api/settings/probe） */
  testable: boolean;
  /** 此刻装没装上：开关开着、必需的凭据都齐、检查通过 */
  installed: boolean;
  /** 必需的凭据里此刻缺的（停用的也照凭据算）；不缺时没有 */
  missing?: string[];
  /** 接口数 */
  endpoints: number;
  /** 声明的接口：id 和名称，照声明的次序 */
  endpointList?: Array<{ id: string; title: string }>;
  /**
   * 进行中的监听任务里，描述的 service 是这个服务的个数（全部会话的）。只在 GET 里有（取的时候现算）；
   * 读任务表出错时没有
   */
  monitorTasks?: number;
  /** 监听的最短间隔（秒）：设置里的值（<服务名>_MIN_INTERVAL_MINUTES）换成秒 */
  minIntervalSeconds: number;
  /**
   * 必需的凭据，各自设没设（不给值），照合并以后的设置算；能由文件给出的凭据，那个环境变量设了也算设了
   */
  env: Array<{ name: string; set: boolean }>;
  /** 每天最多发多少次请求（设置里的值，<服务名>_MAX_REQUESTS_PER_DAY）。核心服务总是给（没安装的也给） */
  maxRequestsPerDay?: number;
  /** 今天（核心服务的时区）已经发了多少次。核心服务总是给（没安装的也给） */
  requestsToday?: number;
};

/**
 * 插件此刻的状态（ADR-0030）：running 运行中；installing 安装中（正在安装、按新的配置重新安装、重新加载）；
 * not-installed 未安装（「已安装」关着，或开着但还没装）；load-failed 加载失败（代码没载入，「已安装」拨了也装不上）；
 * install-failed 安装失败（「已安装」开着，上一次安装失败或超时）
 */
export type SettingsPluginStatus =
  'running' | 'installing' | 'not-installed' | 'load-failed' | 'install-failed';

/** 一个插件（ADR-0030）：找到的和加载失败的都列 */
export type SettingsPlugin = {
  /** 插件名；加载失败、读不到插件名的是目录名 */
  name: string;
  /**
   * 清单里唯一的 id：来源和目录名，如 repo/fetch、data/demo。加载失败的插件可能和别的插件同名（如数据目录里放了
   * 一个和仓库里同名的），用它当 key
   */
  id: string;
  /** 仓库的 plugins/，或数据目录的 plugins/ */
  source: 'repo' | 'data';
  /** 「已安装」那一项的名字（LUOLI_PLUGIN_<插件名转大写>，值在 items 里）；加载失败的没有（不在设置的表里） */
  installedSetting?: string;
  status: SettingsPluginStatus;
  /**
   * 加载失败、安装失败时的原因：同核心服务的终端那一行冒号后面的部分（如「未找到入口文件」「插件名与仓库中
   * plugins/fetch 的插件冲突」）；超时是「安装超时（1 分钟）」。和终端一样抹掉了密钥
   */
  reason?: string;
  /** Config 顶层的 .meta() 里的名称、说明；没写的不给，加载失败的没有 */
  title?: string;
  description?: string;
  /** Config 推出的凭据和设置项的名字，照声明的次序（值在 items 里）；加载失败的是空的 */
  settings: string[];
  /** 运行中才有：此刻注册着的 */
  registered?: {
    /** 工具名（工具的情况在 tools 里） */
    tools: string[];
    /** 服务名（服务的情况在 services 里） */
    services: string[];
    /** 生效的指令（和内置的、别的插件的重名而没生效的不在里面）：名字（不带 /）和说明 */
    commands: Array<{ name: string; description: string }>;
    /** inject 里写的核心服务的模块（conversations、sessions、tasks、memories、feeds、settings、http、telegram） */
    modules: string[];
  };
};

/**
 * 设置文件里原样留着的一处（ADR-0030）：不校验、不生效、接口的 items 里没有，写文件时原样写回。只给键名，不给值
 * （里面可能有密钥）
 */
export type SettingsKept = {
  /** 块名（设置文件里 plugins 下的键，就是插件名）；最外层的（reason 是 unclaimed）没有 */
  block?: string;
  /**
   * 为什么留着：missing 插件不存在（插件删掉了，整块留着）；load-failed 插件加载失败（整块留着）；undefined 插件
   * 未定义此项（找到的插件的块里它此刻没有的键：去掉了某一项、某个工具没了）；unclaimed 无法归入插件（老的写法写在
   * 最外层的工具开关、服务的三项，没有插件认领）。
   * 没在运行的插件的块里，像是工具开关、服务三项的键不算：它装上以后才定义这些项，值要留着
   */
  reason: 'missing' | 'load-failed' | 'undefined' | 'unclaimed';
  /** 留着的键名，照设置文件里的次序 */
  keys: string[];
};

/**
 * GET /api/settings 的返回：各项设置（原有的 37 项照定义表的次序，后面是插件的项，ADR-0023）、模型来源、只读的启动项、
 * 工具、服务、插件、留着的设置、系统时区。任何密钥的值、文件的路径都不在里面（API key、附加请求头、Bot token、标了密钥的凭据）；不是密钥的
 * 凭据给值。模型的接口那七项（LUOLI_BASE_URL、LUOLI_API_KEY、LUOLI_MODEL_HEADERS、LUOLI_MODEL、LUOLI_SESSION_HEADER、
 * LUOLI_FILES_API、LUOLI_FILES_API_DAYS）不在 items 里，PATCH 它们回 400（unknown）：看、改都经 modelSources
 */
export type SettingsResponse = {
  items: SettingItem[];
  /** 模型来源和各用途选的模型 */
  modelSources: ModelSourcesState;
  startup: StartupItem[];
  tools: SettingsTool[];
  /** 工具的组（启动时定下来，不在 settings 事件里） */
  toolGroups: SettingsToolGroup[];
  services: SettingsService[];
  /**
   * 插件（ADR-0030）：照插件的次序（仓库的在前、数据目录的在后，各自照插件名）。核心服务总是给；类型上可选，是为了
   * 不带插件的测试和面板的假数据不用跟着改
   */
  plugins?: SettingsPlugin[];
  /**
   * 设置文件里原样留着的（ADR-0030）：找到的插件的块里未定义的键（照插件的次序），然后是整块留着的（照设置文件里的
   * 次序），最后是最外层的；没有时是空的。核心服务总是给（同 plugins）
   */
  kept?: SettingsKept[];
  /**
   * 系统时区（ADR-0034）：核心服务启动时进程的时区的名字（启动时环境里有 TZ 就是它），如 Asia/Singapore。时区
   * （LUOLI_TIMEZONE）未填写时用它，填写了又恢复时退回它；运行中不变，只在 GET 里有（settings 事件、PATCH 的返回里
   * 没有）。核心服务总是给（同 plugins）
   */
  systemTimeZone?: string;
};

/**
 * PATCH /api/settings 的请求体：要改的几项，名字 → 新的值，或 null（恢复：从设置文件里拿掉，退回环境变量
 * 里的值或默认值）。值的写法同 SettingItem 的 value：int 给数字（环境变量的单位），switch 给布尔，ids、words
 * 给字符串数组（项里不能有逗号；存进设置文件的是规范的写法：id 去掉前导零、去重，唤醒词转小写、去掉空的），
 * text、url、secret 给字符串。空字符串、空数组：设置文件里写成 ""，算未设置、用默认值，不退回环境变量。
 * 请求体最多 64 KB。
 * 几项一起成败：都过了才写设置文件、生效（下一次回复起）、推 settings 事件（两个名称、启动了 Telegram 时的
 * 唤醒词变了另推 status），回 200 和
 * SettingsPatchResponse；没有让任何一项变时同样回 200，什么都不做。有不过的回 400 和 SettingsPatchError
 * （带 problems），什么都不存。请求体不是 { values: { … } }、values 是空的：400，只有 error。写设置文件失败、
 * 要打开请求记录却打不开：500，什么都不存。核心服务正在退出：503
 */
export type SettingsPatchRequest = { values: Record<string, SettingValue | null> };

/** PATCH /api/settings 成功：改完以后的各项（同 GET 的 items） */
export type SettingsPatchResponse = { items: SettingItem[] };

// ─── 模型来源 ────────────────────────────────────────────────────────────

/** 来源里的一个模型 */
export type SourceModel = {
  /** 交给接口的模型名，如 org/model-a：里面可能有斜杠，所以只放在请求体里 */
  id: string;
  /** 上下文上限，单位是 token：1000 的整数倍，最少 1000；null 是不限 */
  contextLimit: number | null;
  /** 支持图片 */
  images: boolean;
};

/** 上传到 Files API 的文件保留几天 */
export type FilesApiDays = 1 | 7 | 30;

/** 一个来源不久前失败过，暂停使用着：until（ISO）之前先用别家 */
export type ModelSourcePause = { until: string; failure: FailureKind };

/**
 * 各来源此刻的状态（model-sources 事件），照使用的先后。只有这几样：不带地址、key，也不带模型服务说的原文
 */
export type ModelSourcesStatus = {
  /** 同 ModelSourcesState 的 using */
  using: string;
  sources: Array<Pick<ModelSource, 'id' | 'name' | 'paused'>>;
};

/** 一个模型来源：一个接口地址，和那里能用的几个模型 */
export type ModelSource = {
  /** 不变、不重用。原来的那一个是 default */
  id: string;
  /** 不和别的来源重名（不分大小写） */
  name: string;
  /** 抹过的：用户名、密码和查询参数的值换成 ***，同 SettingItem 的地址 */
  baseURL: string;
  /** API key、附加请求头是密钥，只说设没设 */
  apiKeySet: boolean;
  headersSet: boolean;
  /** 照添加的先后，至少一个 */
  models: SourceModel[];
  /** 当前的模型：models 里一个的 id */
  currentModel: string;
  /** 当前的模型暂停使用着；没有暂停时没有。运行中变了推 model-sources 事件 */
  paused?: ModelSourcePause;
  /** 附加会话请求头 */
  sessionHeader: boolean;
  /** 通过 Files API 发送图片 */
  filesApi: boolean;
  /** 文件保留时间；filesApi 关着时照样有 */
  filesApiDays: FilesApiDays;
};

/**
 * 能另选模型的用途：caption 图片描述；title 标题与 worker 摘要；merge 合并往事；worker；summary 整理记忆与摘要。
 * 名字和模型调用记录里的 purpose 一致（那里 curate 和 summary 分开记，这里合成一项）
 */
export type ModelPurpose = 'caption' | 'title' | 'merge' | 'worker' | 'summary';

/** 选了哪个来源（id）的哪个模型（id） */
export type ModelChoice = { source: string; model: string };

/** 各来源和各用途选的模型 */
export type ModelSourcesState = {
  /** 照使用的先后，1 到 20 个 */
  sources: ModelSource[];
  /** 没有的用途是「与回复相同」 */
  purposes: Partial<Record<ModelPurpose, ModelChoice>>;
  /** 此刻回复会先用哪个来源（id）：第一个没有暂停的，都暂停着时是第一个。核心服务总会给 */
  using?: string;
};

/**
 * 改来源的几个接口，都在 /api/settings/ 下，请求体是 JSON：
 * - POST   model-sources                  ModelSourceAddRequest → ModelSourceAddResponse     添加一个，排在最后
 * - PATCH  model-sources/:id              ModelSourcePatchRequest → ModelSourcesResponse     改一个的几项
 * - DELETE model-sources/:id              （没有请求体，仍须带 JSON 的 Content-Type）→ ModelSourcesResponse  删除
 * - PUT    model-sources/order            ModelSourceOrderRequest → ModelSourcesResponse     调整先后
 * - POST   model-sources/:id/models       SourceModelsAddRequest → SourceModelsAddResponse   加几个模型
 * - PATCH  model-sources/:id/models       SourceModelPatchRequest → ModelSourcesResponse     改一个模型
 * - DELETE model-sources/:id/models       SourceModelsRemoveRequest → ModelSourcesResponse   移除几个模型
 * - PUT    model-purposes/:purpose        ModelPurposeRequest → ModelSourcesResponse         改一个用途选的模型
 * 成功回 200，带改完以后的整份样子，下一次回复起生效，推一次 settings 事件；没有让任何东西变时同样回 200，不写文件、不推
 * 事件。来源、模型没有了，或者图片描述选的模型改成了不支持图片时，指着它的用途一起改回「与回复相同」。
 * 不合规的回 400 和 SettingsPatchError，problems 里 name 是请求体里的字段名，一次列全，什么都不存；说的是来源本身的
 * （没有这个来源、是最后一个、来源太多）name 是 id。请求体的形状不对时只有 error。
 * 地址里的来源没有了（别处刚删了）是 404，也带 problems（source-missing）；请求体里写的来源、模型没有时仍是 400。没有
 * 这个用途是 404，只有 error。写设置文件失败 500，什么都不存；核心服务正在退出 503；请求体超过 256 KB 是 413
 */
export type ModelSourcesResponse = { modelSources: ModelSourcesState };

/** 要加的一个模型：没写上限是不限，没写支不支持图片是支持 */
export type NewSourceModel = { id: string; contextLimit?: number | null; images?: boolean };

/**
 * 添加来源。name、baseURL 必填；models 至少一个，第一个是当前的模型，重复的只留前面的；没写 apiKey、headers 或写空
 * 字符串是没有。三个开关类的项不收，用默认的：不附加会话请求头，不用 Files API，保留 7 天。已经有 20 个时是 too-many
 */
export type ModelSourceAddRequest = {
  name: string;
  baseURL: string;
  apiKey?: string;
  /** 每行一个「名称: 值」 */
  headers?: string;
  models: NewSourceModel[];
};

/** 添加来源成功：id 是新来源的 */
export type ModelSourceAddResponse = ModelSourcesResponse & { id: string };

/**
 * 改一个来源：只写要改的几项，一起成败。apiKey、headers 写空字符串是清除。baseURL 送回抹过的样子（和读到的一样）算没改；
 * 照着它改了别处、还留着 *** 的是 masked-url。currentModel 须是这个来源里的模型，不是时是 model-missing
 */
export type ModelSourcePatchRequest = {
  name?: string;
  baseURL?: string;
  apiKey?: string;
  headers?: string;
  currentModel?: string;
  sessionHeader?: boolean;
  filesApi?: boolean;
  filesApiDays?: FilesApiDays;
};

/** 调整先后：全部来源的 id，照新的次序。和现有的对不上（别处刚加了、删了）时是 order-stale */
export type ModelSourceOrderRequest = { ids: string[] };

/** 给一个来源加模型，接在后面。已经有的跳过，不改它的上限和支不支持图片。加完超过 200 个时是 too-many，一个都不加 */
export type SourceModelsAddRequest = { models: NewSourceModel[] };

/** 加模型成功：added 是这次真的加了的（跳过的不在里面），撤销时照它移除 */
export type SourceModelsAddResponse = ModelSourcesResponse & { added: string[] };

/** 改一个模型：model 是哪一个，另外两项写要改的 */
export type SourceModelPatchRequest = {
  model: string;
  contextLimit?: number | null;
  images?: boolean;
};

/** 移除几个模型。里面有当前的模型时是 model-in-use，一个都不移除；已经没有的不管 */
export type SourceModelsRemoveRequest = { models: string[] };

/**
 * 改一个用途选的模型；null 是「与回复相同」。图片描述选了不支持图片的是 no-images；三种不合规的 name 都是 choice
 */
export type ModelPurposeRequest = { choice: ModelChoice | null };

/**
 * 测试连接、获取模型列表用哪个接口。给了 source（来源的 id）时，没写的几项用它存着的，写了的用这里的（空字符串是没有，
 * 就是草稿里的「清除」）；没给时是还没保存的新来源，baseURL 必填。校验同改来源，不合规的回 400 和
 * SettingsPatchError
 */
export type ModelEndpointDraft = {
  source?: string;
  baseURL?: string;
  apiKey?: string;
  headers?: string;
};

/**
 * POST /api/settings/model-sources/test 的请求体（测试连接）。model 没写时用这个来源当前的模型；没给 source 时必填。
 * 发一次最小的请求（流式，一条用户消息，没有 system、工具，不重试，最长 30 秒，客户端断开就中止），回 200 和
 * SettingsTestResponse。会话请求头照这个来源存着的开关，新来源不带。不保存任何东西，不推事件。核心服务正在退出：503
 */
export type SettingsTestRequest = ModelEndpointDraft & { model?: string };

/**
 * 测试连接的结果：通了时 model 是服务端回的模型名（没回时是请求的那个）；不通时 error 是一句话（认出状态码时
 * 带上它，服务说了原因时带上原因，密钥抹成 ***）。durationMs 是从发出到结束的毫秒数
 */
export type SettingsTestResponse =
  | { ok: true; model: string; durationMs: number }
  | { ok: false; durationMs: number; error: string };

/**
 * POST /api/settings/model-sources/fetch-models 的请求体（获取模型列表）：核心服务请求一次 GET <地址>/models，不带会话
 * 请求头，不重试，不跟随重定向，最长 30 秒，客户端断开就中止。请求发出去了就回 200 和 ModelListResponse，不管成没成。
 * 不保存任何东西，不推事件。核心服务正在退出：503
 */
export type ModelListRequest = ModelEndpointDraft;

/** 接口给的一个模型。上下文长度（往下取到 1000 的整数倍）、支不支持图片，对方给了才有 */
export type ListedModel = { id: string; contextLimit?: number; images?: boolean };

/**
 * 获取模型列表的结果：
 * - ok：models 照对方给的次序，去掉重复的，1 到 5000 个；已经在来源里的也在里面；
 * - unsupported：这个接口没有模型列表（404、405、501，或者回的不是认得的写法、太大）；
 * - empty：列表是空的；
 * - failed：别的失败。error 是原因（「API key 无效或无权限」「30 秒内未完成」等，密钥抹成 ***），前面的「无法获取模型列表：」
 *   由面板写
 */
export type ModelListResponse =
  | { result: 'ok'; models: ListedModel[] }
  | { result: 'unsupported' }
  | { result: 'empty' }
  | { result: 'failed'; error: string };

/**
 * 语义检索的向量此刻的情况（检索历史消息，docs/behavior/history.md「向量」）：
 * - disabled：向量服务的地址、模型没填全，什么都不算；
 * - computing：正在切或算，done 是已算的块数，total 是共多少块（启动时、刚切了新段时还在切，total 还会变）；
 * - ready：都算好了，共 total 块；
 * - failed：最近一次算失败了（请求失败、读写库出错），等着再试（从 1 分钟起翻倍，最长 30 分钟）；或者算的没有失败，
 *   片段切失败了（某个会话的，或者会话列表读不出来），等着再切（间隔一样）。error 是原因（一句话，写法同测试连接，
 *   密钥抹成 ***），另带已算、共多少块。
 * 块数都只算当前的配置（地址、模型、文档前缀）的。服务拒了内容、跳过的块不算在 total 里，有跳过的时另带 skipped
 * （几块）
 */
export type HistoryVectorStatus =
  | { state: 'disabled' }
  | { state: 'computing'; done: number; total: number; skipped?: number }
  | { state: 'ready'; total: number; skipped?: number }
  | { state: 'failed'; error: string; done: number; total: number; skipped?: number };

/**
 * GET /api/settings/history 的返回（面板「工具与服务」里「历史消息」那一组的状态一行）：这次运行有没有检索的索引
 * （search.db 打不开时没有：两个工具也不给）；有时另带已索引了多少条消息、向量的情况。不推实时事件，面板打开时重取
 */
export type HistoryStatusResponse =
  { available: false } | { available: true; messages: number; vectors: HistoryVectorStatus };

/**
 * POST /api/settings/history/test 的请求体（向量服务的测试连接）：写法同 PATCH，只收 LUOLI_EMBEDDING_BASE_URL、
 * LUOLI_EMBEDDING_MODEL、LUOLI_EMBEDDING_API_KEY；没送的用当前的值，values 可以是空的。照 PATCH 的规矩校验（叠到
 * 当前的设置上看；送了别的名字是 not-testable），合起来地址、模型有一项没有时那一项是 required；不过的回 400 和
 * SettingsPatchError。然后拿这三样发一次最小的 embedding 请求（一段很短的文字，不重试，最长 10 秒，客户端断开就
 * 中止），回 200 和 EmbeddingTestResponse。不保存任何东西，不写请求记录，不推事件；通了时后台的计算（等着再试的）
 * 立刻重来。核心服务正在退出：503
 */
export type EmbeddingTestRequest = { values: Record<string, SettingValue | null> };

/** 向量服务的测试连接的结果：通了给返回的向量的维数；不通给一句原因（写法同 SettingsTestResponse） */
export type EmbeddingTestResponse =
  | { ok: true; dimensions: number; durationMs: number }
  | { ok: false; durationMs: number; error: string };

/**
 * POST /api/settings/probe 的请求体（测试凭据，ADR-0023）：service、tool 给且只给一个（服务名、插件工具的名字）；
 * values 写法同 PATCH，只收属于这个目标的凭据（它 env 里的），没送的用当前的值，null、空字符串照 PATCH 的意思；
 * 可以不给。请求体最多 64 KB。
 * 先照 PATCH 的规矩校验送来的项（别的项是 not-testable），合起来的凭据不齐时缺的每一项一个 required，再照
 * 「一个服务的凭据一起检查」的那一套检查（不过是 config）；没有这个服务、工具（unknown）或它没有声明测试方法
 * （not-testable）时，problems 里那一条的 name 是请求里的服务名、工具名。这些都回 400 和 SettingsPatchError。
 * 都过了就测（服务：照这份凭据临时准备一个，请求它声明的测试接口，计入当天的请求数；工具：调它声明的 run），
 * 回 200 和 SettingsProbeResponse。最长 30 秒，客户端断开就中止。不保存任何东西，不改安装情况，不推事件。
 * 核心服务正在退出：503
 */
export type SettingsProbeRequest = {
  service?: string;
  tool?: string;
  values?: Record<string, SettingValue | null>;
};

/**
 * 测试凭据的结果：durationMs 是测了多少毫秒；不通时 error 是一句话：「请求失败（401）」「网络错误」「请求超时」
 * 「今日额度已用完」、工具自己说的原因，别的是「测试失败」（抹掉凭据，不带地址和正文）
 */
export type SettingsProbeResponse =
  { ok: true; durationMs: number } | { ok: false; durationMs: number; error: string };

/**
 * 一项设置校验不过的原因的代号。面板认得的换成自己的说法，不认得的显示 text。
 * 启动时也用：required、url、url-scheme、int-range、int-min、int-options、switch、words、ids、too-long、control、wait-order；
 * 只在修改时出现：unknown（不认识的名字）、startup（启动项）、type（值的类型不对）、
 * comma（列表的项里有逗号）、max-wait-order（改了最长等待，比等待合并还小）、masked-url（送来的地址里有写成 *** 的
 * 用户名、密码或查询值，又不是原样送回的抹过的样子，ADR-0034；测试连接时也会有）；只在向量服务的测试连接、测试凭据时出现：
 * not-testable（送了向量服务那三项以外的名字；测试凭据时是送了不属于这个目标的凭据，或者目标没有声明测试方法）。config：一个服务的凭据一起检查没过（只在修改时，ADR-0023；text 是检查给的那句话，
 * 不带值、路径）；control-multiline：多行的项里有换行以外的控制字符（启动时也用）；header-line、header-escape、
 * header-ascii、header-reserved、header-duplicate：附加请求头的一行不是「名称: 值」、值里有
 * 字面的 \n、值里有可见的 ASCII 以外的字、写了程序自己会带的请求头、请求头重复（启动时也用）；timezone：时区
 * （LUOLI_TIMEZONE）不是 Intl.DateTimeFormat 当 timeZone 认的名字，或者是 UTC 偏移量（+08:00 这样的，ADR-0034；
 * 启动时也用）。
 * 只有模型来源的接口有的：name-taken（名称和别的来源重复）、context-limit（上下文上限不是 1000 的整数倍，或者小于
 * 1000）、too-many（来源、模型超过上限）、no-images（图片描述选了不支持图片的模型）、last-source（删最后一个来源）、
 * model-in-use（移除当前的模型）、order-stale（调整先后时给的名单和现有的对不上）、source-missing、model-missing（没有
 * 这个来源、模型）
 */
export type SettingProblemCode =
  | 'required'
  | 'url'
  | 'url-scheme'
  | 'int-range'
  | 'int-min'
  | 'int-options'
  | 'switch'
  | 'words'
  | 'ids'
  | 'too-long'
  | 'control'
  | 'control-multiline'
  | 'header-line'
  | 'header-escape'
  | 'header-ascii'
  | 'header-reserved'
  | 'header-duplicate'
  | 'wait-order'
  | 'unknown'
  | 'startup'
  | 'not-testable'
  | 'type'
  | 'comma'
  | 'max-wait-order'
  | 'not-private-user'
  | 'timezone'
  | 'masked-url'
  | 'config'
  | 'name-taken'
  | 'context-limit'
  | 'too-many'
  | 'no-images'
  | 'last-source'
  | 'model-in-use'
  | 'order-stale'
  | 'source-missing'
  | 'model-missing';

/**
 * 一项不过：名字（请求里的原样；模型来源的接口是请求体里的字段名）、代号、一句说法（不带名字、不带值），以及代号带的
 * 数：int-range 有 min、max，int-min 有 min，int-options 有 options（只许的几个值），too-long 有 max（最多几个字符），
 * too-many 有 max（最多几个），ids 有 item（第几项），models 里的一个不过时也有 item（从 1 数），
 * header-line、header-escape、header-ascii 有 line（输入里的第几行，空行也算），header-reserved、header-duplicate 有
 * header（请求头的名称，照写的原样）
 */
export type SettingProblemItem = {
  name: string;
  code: SettingProblemCode;
  text: string;
  min?: number;
  max?: number;
  options?: number[];
  item?: number;
  line?: number;
  header?: string;
};

/** PATCH /api/settings 出错：error 是一句说明；有项不合规时（400）带 problems，一项一条 */
export type SettingsPatchError = ErrorResponse & { problems?: SettingProblemItem[] };

/**
 * SSE 的 settings 事件：一次成功的修改之后，各项的新样子（整份，同 GET 的 items）。插件安装、卸载、重新安装、
 * 重新加载、加载失败以后（ADR-0030），删了留着的设置以后，也推一次。有插件进入安装中时（开始安装、按新的配置重新
 * 安装、重新加载）也推一次，只带 items、plugins、kept
 */
export type SettingsEvent = {
  items: SettingItem[];
  /** 模型来源此刻的样子（同 GET 的 modelSources）：核心服务每次都给 */
  modelSources: ModelSourcesState;
  /** 这次修改动了插件的项时（ADR-0023）、插件变了以后：工具此刻的情况（同 GET 的 tools） */
  tools?: SettingsTool[];
  /** 这次修改动了插件的项时、插件变了以后：服务此刻的情况（同 GET 的 services） */
  services?: SettingsService[];
  /** 插件此刻的情况（同 GET 的 plugins）：核心服务每次都给 */
  plugins?: SettingsPlugin[];
  /** 留着的设置此刻的样子（同 GET 的 kept）：核心服务每次都给 */
  kept?: SettingsKept[];
};

/**
 * DELETE /api/settings/kept 的请求体（ADR-0030，删留着的设置）：block 是 kept 里那一处的块名（最外层的那一处不写），
 * keys 是要删的键（都要在那一处的 keys 里；不写时那一处列出的全删）。请求体最多 64 KB。
 * 删成了：从设置文件里拿掉、整份写回，推一次 settings 事件，回 200 和 SettingsKeptDeleteResponse。只删列出来的，
 * 生效的项删不了。请求体不对 400；没有这一处、给的键不在那一处 404（都是 ErrorResponse）；写设置文件失败 500，
 * 什么都没删；核心服务正在退出 503
 */
export type SettingsKeptDeleteRequest = { block?: string; keys?: string[] };

/** 删留着的设置成了：删完以后留着的（同 GET 的 kept） */
export type SettingsKeptDeleteResponse = { kept: SettingsKept[] };

// ─── 提示词（ADR-0016）────────────────────────────────────────────────────

/**
 * 一个提示词：人设或三十一个内置提示词之一。
 * id：人设是 persona，其余是文件名去掉 .md（message-format、image-caption-note、reply-caption-note、
 * reply-format-markdown-math、reply-format-markdown、reply-format-plain、conversation、prior-summary、cleared、
 * summary、summary-memory、summary-scope-idle、summary-scope-before、summary-scope-recent、tool-limit、memory、
 * memory-shared、memory-groups、memory-digest、memory-off、memory-curate、memory-curate-shared、memory-merge、
 * memory-merge-input、memory-join、image-caption、sticker-caption、sticker-emoji、worker、worker-input、title）。
 * file：显示用的路径，内置的（含没设 LUOLI_PROMPT 时的人设）写 prompts/文件名，设了 LUOLI_PROMPT 的人设
 * 写绝对路径。text：现在生效的内容（去掉了首尾空白）。variables：必需的、可选的变量名（人设都是空的，
 * 不查变量）。modified：在面板中改过（数据目录的 prompts/ 里有覆盖的文件）。restorable：能不能恢复默认
 * 内容（设了 LUOLI_PROMPT 的人设不能）
 */
export type PromptItem = {
  id: string;
  file: string;
  text: string;
  variables: { required: string[]; optional: string[] };
  modified: boolean;
  restorable: boolean;
};

/** GET /api/prompts：三十二个提示词，人设在最前。某一个读不了时 500，error 写明是哪个文件、什么原因 */
export type PromptsResponse = { prompts: PromptItem[] };

/**
 * PUT /api/prompts/:id 的请求体：新的内容，最多 256 KB。去掉首尾空白以后存（写进文件时结尾加一个换行）。
 * 检查不过回 400 和 PromptSaveError；和现在生效的相同时回 200，什么都不做；存了回 200 和新样子（PromptItem），
 * 推 prompts 事件。没有这个 id：404；写文件失败：500，原来的不动；正在退出：503。
 * POST /api/prompts/:id/restore（请求体 {}）：恢复默认内容（删掉覆盖的文件），回 200 和新样子；本来就没改过
 * 时什么都不做；设了 LUOLI_PROMPT 的人设回 409
 */
export type PromptSaveRequest = { text: string };

/**
 * 保存时一个不过的地方：missing 缺少必需的变量、unknown 有清单里没有的变量（variables 列出有关的变量名）、
 * empty 内容是空的。text 是一句说法
 */
export type PromptProblem = {
  code: 'missing' | 'unknown' | 'empty';
  variables?: string[];
  text: string;
};

/** PUT /api/prompts/:id 出错：error 是一句说明；检查不过时（400）带 problems */
export type PromptSaveError = ErrorResponse & { problems?: PromptProblem[] };

/** SSE 的 hello：服务此刻的状态，加上现场 */
export type Hello = ServiceStatus & {
  live: LiveSnapshot;
  /** 正在做的 worker，按派出的先后。核心服务总会给 */
  workers?: WorkerRow[];
};

// ─── 记忆（ADR-0019）──────────────────────────────────────────────────────

/**
 * 一条记忆、一条留底：就是核心的类型（面板从这里引）。是谁写的、谁最后改的、留底的「谁动的」（changedBy）
 * 是 MemoryActor：assistant 洛璃在回复里、curate 切段时的整理（ADR-0026）、merge 合并往事、panel 面板、
 * `plugin:<插件名>` 插件经 ctx.memories 新增的（ADR-0030；插件只能新增，所以不会是留底的 changedBy）。
 * 往事（合并成的较早事件的概要，每个会话至多一条）也是一条 Memory，带 digest: true；留底里往事的旧版同样带着
 */
export type { Memory, MemoryActor, MemoryBackup };

/**
 * 记忆的接口（挂在 /api 下，访问控制同别的接口；记忆的开关关着时照常用）。请求体都是 JSON，最多 16 KB；
 * 没有内容要带的也写 {}。:ref 是记忆的编号（不带 `#`，大小写都认），认不出的当作没有这一条。
 * 面板的操作不留底、不受一次回复的上限管；改成了推 memory 事件。
 * 往事：PUT、DELETE 填往事的编号时改、删的是往事（PUT 的上限是 limits.digestMaxChars；删了能撤销）；POST 新增的
 * 总是普通记忆；清空连往事一起清，撤销时原样放回。
 * - GET    /conversations/:id/memories                         MemoriesResponse
 * - POST   /conversations/:id/memories  MemoryContentRequest   MemoryResponse（新增的那一条）
 * - PUT    /conversations/:id/memories/:ref  MemoryContentRequest  MemoryResponse（更新以后的那一条）
 * - DELETE /conversations/:id/memories/:ref  {}               MemoryDeleteResponse
 * - DELETE /conversations/:id/memories  {}                    MemoryClearResponse（清空）
 * - POST   /conversations/:id/memories/undo  MemoryUndoRequest  MemoryUndoResponse
 * - POST   /conversations/:id/memory-backups/:backupId/restore  {}  MemoryResponse（恢复以后的那一条）
 * - POST   /conversations/:id/memories/merge  {}               MemoryMergeStartResponse（手动合并，202）
 * 出错是 MemoryErrorResponse（有代号的那些），或 ErrorResponse（参数不对 400、请求体太大 413、
 * 核心服务正在退出 503：写的那几个）
 */
export type MemoriesResponse = {
  /** 全部普通记忆，按新增的先后（不含往事） */
  memories: Memory[];
  /** 往事（带 digest: true）；没有时没有这一项 */
  digest?: Memory;
  /**
   * 这个会话此刻正在合并（推过 merge_start、还没推 merge_end；定时的、手动的都算），或者用的是合并后的那份、它正在整理；
   * 都不是时没有这一项。刷新以后的页面靠它知道要等 merge_end，整理的等 memory_sharing
   */
  merging?: true;
  /**
   * 最近 backupDays 天的留底（洛璃更新、删除之前的样子，changedBy 是回复里的工具还是切段时的整理），由新到旧；
   * 满 backupDays 天的不给
   */
  backups: MemoryBackup[];
  /** 列的是合并后的那份（ADR-0042），这时每一条带 origin：在哪个会话里新增的（会话 id） */
  shared?: true;
  /**
   * 群聊的记忆里和 owner 有关的几条，按最后改动的先后，附在合并后的那份后面发给模型。不算在 memories 和上限里，只能在
   * 那个群的记忆里改、删。只有 shared 时才会有，一条都没有、读不出来时没有这一项。它跟着变的时候没有另外的事件，重新取这个列表：
   * 收到 memory 事件而 conversationId 是群聊的会话、conversation 事件里群名变了、settings 事件里
   * LUOLI_TELEGRAM_CHATS 或 LUOLI_TELEGRAM_OWNER 变了、memory_sharing 事件
   */
  groups?: GroupMemory[];
  /** 这一份最多几条（不算往事；合并后的那份另有上限）、每条最多几个字（按码点数）、往事最多几个字、留底留几天 */
  limits: { perConversation: number; maxChars: number; digestMaxChars: number; backupDays: number };
};

/** 群聊的记忆里和 owner 有关的一条：conversationId 是那个群的会话，title 是此刻的群名（没有记过时是群的 chat id） */
export type GroupMemory = {
  conversationId: string;
  title: string;
  content: string;
  /** 最后改动的时间（ISO） */
  updatedAt: string;
};

/**
 * 手动合并（POST /conversations/:id/memories/merge，请求体 {}）：对这个会话合并一次，规矩同定时的那次（同样按
 * 14 天算，没有够格的记忆时不发请求），不看记忆的开关和定期合并的开关。马上回，不等合并做完：
 * - 202 MemoryMergeStartResponse：开始了。随即推 merge_start，做完推 merge_end（带结果）；没有够格的记忆时也是这样，
 *   merge_end 是 nothing、no-candidates；
 * - 409 MemoryErrorResponse（code 为 merging）：这个会话已经有一次合并在跑（定时的、别的面板点的），不排队，不推事件
 */
export type MemoryMergeStartResponse = { result: 'started' };

/**
 * 一次合并的结果（merge_end 事件里的）：
 * - merged：写了；digest 往事变没变，updated、deleted 更新、删除了几条；
 * - nothing：不用合并（reason：no-candidates 没有新增日期早于 14 天前的记忆，declined 她回了文字，unchanged
 *   她交来的和现在一样）；
 * - failed：没合并成（reason：error 出错或超时，exhausted 请求了 3 次都没交成，conflict 合并期间要动的记忆被改了，
 *   aborted 核心服务退出时中止了），详情只进日志
 */
export type MemoryMergeResult =
  | { result: 'merged'; digest: boolean; updated: number; deleted: number }
  | { result: 'nothing'; reason: 'no-candidates' | 'declined' | 'unchanged' }
  | { result: 'failed'; reason: 'error' | 'exhausted' | 'conflict' | 'aborted' };

/**
 * SSE 的 merge_start 事件：一个会话开始合并往事。by 是谁发起的：panel 手动合并（接口回 202 的同时推），schedule
 * 每天的定时合并（取过快照、有够格的记忆才推；没有的会话不推）
 */
export type MemoryMergeStartEvent = {
  conversationId: string;
  by: 'panel' | 'schedule';
  /** 合并的是合并后的那份（ADR-0042）：用它的每个会话都算正在合并，conversationId 是请求记在谁名下 */
  shared?: true;
};

/** SSE 的 merge_end 事件：推过 merge_start 的那次合并做完了，带结果。合并改了记忆时另推 memory 事件 */
export type MemoryMergeEndEvent = MemoryMergeStartEvent & MemoryMergeResult;

/** 新增、更新一条记忆的请求体 */
export type MemoryContentRequest = { content: string };

/** 新增、更新、恢复的返回：那一条此刻的样子 */
export type MemoryResponse = { memory: Memory };

/** 删除一条的返回：被删的那一条和撤销的凭据（只能用一次，只对这个会话有效，60 秒后作废） */
export type MemoryDeleteResponse = { deleted: Memory; undo: string };

/** 清空的返回：被删的全部（按新增的先后）；一条都没有时没有撤销的凭据 */
export type MemoryClearResponse = { deleted: Memory[]; undo?: string };

/** 撤销删除、清空的请求体：删除、清空时拿到的凭据 */
export type MemoryUndoRequest = { undo: string };

/** 撤销的返回：放回的那几条（编号、内容、时间、是谁写的都照原样） */
export type MemoryUndoResponse = { memories: Memory[] };

/**
 * 记忆接口出错的代号（面板按代号换成自己的字，不认得时显示 error）：
 * - no-conversation（404）：没有这个会话；
 * - empty（400）：内容整理以后是空的；too-long（400）：整理以后超过上限（往事的另算），带 chars（整理以后的码点数）；
 * - full（409）：已有上限那么多条（新增、撤销、恢复删除的留底）；
 * - duplicate（409）：已有内容相同的记忆（新增、更新），带 ref（那一条的编号，不带 `#`）；
 * - missing（404）：没有这一条（更新、删除）；
 * - undo-expired（409）：撤销的凭据不对、用过了、过期了；
 * - ref-taken（409）：编号已被占用（撤销、恢复删除的留底；要放回往事时已经有了另一条往事也算；error 撤销时是
 *   「…无法撤销」，恢复时是「…无法恢复」）；
 * - backup-missing（404）：没有这条留底（别的会话的、满 backupDays 天的也算）；
 * - memory-missing（409）：更新的留底，那条记忆已经不在了（往事的，往事已经不在了）；
 * - merging（409）：手动合并时这个会话已经有一次合并在跑
 */
export type MemoryErrorCode =
  | 'no-conversation'
  | 'empty'
  | 'too-long'
  | 'full'
  | 'duplicate'
  | 'missing'
  | 'undo-expired'
  | 'ref-taken'
  | 'backup-missing'
  | 'memory-missing'
  | 'merging';

/** 记忆接口出错：error 是一句说法，code 是代号，另带用得上的数 */
export type MemoryErrorResponse = ErrorResponse & {
  code: MemoryErrorCode;
  chars?: number;
  ref?: string;
};

/**
 * SSE 的 memory 事件：一个会话的记忆变了，count 是它此刻有几条。shared 时变的是合并后的那份（ADR-0042），不管几个会话在
 * 用都只推这一个：对 sharedMemory 的每一行都算，conversationId 是在哪个会话里动的
 */
export type MemoryEvent = { conversationId: string; count: number; shared?: true };

/**
 * SSE 的 memory_sharing 事件：哪些会话用合并后的那份变了（合并、撤销、owner 换了人，ADR-0042），或者合并以后的整理开始、
 * 结束了，不带内容。会话列表的 sharedMemory、memories，开着的记忆列表，合并的状态、工具发给模型的说明都要重新取
 */
export type MemorySharingEvent = Record<string, never>;

/**
 * 几个会话的记忆合并成一份（ADR-0042）的接口。写的那两个要带上用户看到、核对过的是什么，和此刻的对不上就不做（409
 * changed）：确认框开着时，别的标签页可能换了 owner、合并或撤销过。做成了推 memory_sharing 事件。
 * - GET  /memory-sharing           MemorySharingResponse
 * - GET  /memory-sharing/preview   MemorySharingPreview    现在合并会是什么数，不写库
 * - POST /memory-sharing/join      MemorySharingResponse   合并一次，回合并以后的状态。请求体 MemorySharingJoinRequest
 * - POST /memory-sharing/undo      MemorySharingResponse   撤销最近的那一次，回撤销以后的状态。请求体 MemorySharingUndoRequest
 * 出错是 MemorySharingErrorResponse（有代号的那些），或 ErrorResponse（同记忆的接口）
 */
export type MemorySharingResponse = {
  /** 此刻合并着时有；从来没有合并、都撤销了时没有 */
  joined?: {
    /** 最近一次合并的时间（ISO） */
    at: string;
    /** 合并了哪几处，各取把它带进来的那一次的数。原来的私聊不再使用时不列（owner 清空、换了人） */
    places: MemorySharingPlace[];
    /** 去掉内容相同的几条、合并后是几条，都是合并那一刻的。只合并过一次、places 的条数加得出这两个数时才有 */
    duplicates?: number;
    total?: number;
    /**
     * 最近的那一次还能撤销时有：id 是哪一次，撤销时带上；until 是最晚到什么时候（ISO）；private 是撤的只是私聊的合并，
     * 撤完更早的那一次仍合并着
     */
    undo?: { id: number; until: string; private?: true };
  };
  /**
   * 设置里填好的 owner，没有填写、不是用户 id 时没有。title 是私聊的名称，还没有私聊时没有。joined 是他的私聊在用合并后的
   * 那份（还没有私聊时是建好以后就用）；合并着而它是 false 时，replaced 是以前合并时填过别的 owner（或者清空过又填回来），
   * 没有是合并以后才填的
   */
  owner?: { userId: string; title?: string; joined: boolean; replaced?: true };
  /** 现在不能合并的原因：memory-off 记忆的总开关关着，joined 没有要合并的（都合并了）。能合并时没有 */
  blocked?: 'memory-off' | 'joined';
  /** 合并以后正在请求模型整理重复的；不在整理时没有。这期间合并后的那份的记忆列表里 merging 也是 true */
  tidying?: true;
};

/** 合并了的一处，数都是合并那一刻的，只数普通记忆：私聊带对方的用户 id 和此刻的名称。没有会话参加的那一处不列 */
export type MemorySharingPlace =
  | {
      place: 'private';
      conversations: number;
      memories: number;
      userId: string;
      title?: string;
    }
  | { place: 'web' | 'cli'; conversations: number; memories: number };

/**
 * 先算的结果。数只数普通记忆：各处的加上 existing（合并后的那份里原有的），减去 duplicates（内容相同去掉的），就是 total
 */
export type MemorySharingPreview = {
  /**
   * 设置里填好的 owner，给用户核对，没有填写时没有。title 是私聊的名称。chat 是有没有私聊：还没有时 places 里没有私聊那一处，
   * 但合并以后他的私聊一建好就用这一份
   */
  owner?: { userId: string; title?: string; chat: boolean };
  places: MemorySharingPlace[];
  existing: number;
  duplicates: number;
  total: number;
  /** 合并以后另附几个群聊里和 owner 有关的几条（见 MemoriesResponse 的 groups），不算在上面的数里；没有、读不出来时没有这一项 */
  fromGroups?: { groups: number; memories: number };
};

/** 合并：owner 是先算的结果里 owner 的 userId，结果里没有 owner 时写 null。不能不写 */
export type MemorySharingJoinRequest = { owner: string | null };

/** 撤销：id 是状态里 joined.undo 的。不能不写 */
export type MemorySharingUndoRequest = { id: number };

/**
 * 合并、撤销不成的代号（都是 409，什么都没变）：memory-off 总开关关着（先算、合并），joined 没有要合并的（先算、合并），
 * none 没有能撤销的，changed 请求里带的和此刻的对不上（合并、撤销），expired 最近的那一次已满 backupDays 天
 */
export type MemorySharingErrorCode = 'memory-off' | 'joined' | 'none' | 'changed' | 'expired';

export type MemorySharingErrorResponse = ErrorResponse & { code: MemorySharingErrorCode };

// ─── 头像 ───────────────────────────────────────────────────────────────

/**
 * GET /api/avatars：取到了头像的全部对象，平台 → 平台里的 id → 取文件的地址（/api/files/<文件名>）。
 * 发言人的头像按会话的 platform 和消息的发言人 id（metadata.author.id）找：同一个人在不同的群里是同一个头像。
 * 群也在里面（id 是群的 chat id），所以以群的身份发的消息（匿名管理员）用的是群的头像。找不到的用首字。
 * 只有 Telegram 的；变了时推 avatar 事件。连上（含重连）以后自己取一次
 */
export type AvatarsResponse = { avatars: Record<string, Record<string, string>> };

/** SSE 的 avatar 事件：一个对象显示的头像变了。有 src 是新的地址（有了、换了），没有 src 是没了 */
export type AvatarEvent = { platform: string; id: string; src?: string };

// ─── 点开看详情：图片的详情、人和群的资料 ─────────────────────────────────

/**
 * GET /api/images/:name：看图层要的一张图的详情。:name 同 GET /api/files/:name（`luoli-file:` 后面的那一段）；
 * 名字不是文件存储的格式 400，文件不存在 404，都是 ErrorResponse
 */
export type ImageDetail = {
  /** 文件大小（字节） */
  bytes: number;
  /** 宽高（像素），读不出时没有 */
  width?: number;
  height?: number;
  /** 描述；没有这一项是此刻没有描述（不在写描述的范围里的、失败过还不到 3 次而此刻没在排的），看图层不出描述那一块 */
  description?: ImageDescription;
};

/** 一张图的描述：写好了有原文；还排着或正在写时是 pending（面板写「描述生成中」）；写不出是 failed（「无法生成描述」） */
export type ImageDescription =
  { state: 'done'; text: string } | { state: 'pending' } | { state: 'failed' };

/**
 * SSE 的 image-description 事件：一张图离开了写描述的队列，description 是它此刻的样子（同 ImageDetail 的 description）：
 * 写好了、写不出时有；没有这一项是此刻没有描述（失败了还不到 3 次、排着时开关关了、读不到文件等），看图层收起描述
 * 那一块。name 同 ImageDetail 的 :name
 */
export type ImageDescriptionEvent = { name: string; description?: ImageDescription };

/**
 * 人的资料卡。GET /api/conversations/:id/people/:personId（personId 是平台里的 id，同消息里发言人的 id）；
 * GET /api/conversations/:id/people?username=xiaoming 按用户名找（带不带 @ 都认、不分大小写，在和 :id 同一个平台的
 * 会话里找，取最近一次用这个用户名发过言的人；返回里的 here 仍是 :id 这个会话里的）。找不到 404（ErrorResponse）。
 * 按 id 取时这个人在同一个平台的哪条消息里都没有：404；只有一个例外，:id 是私聊、personId 就是对方（这段私聊在平台里
 * 的编号）时给一张卡：name 取这个会话存着的标题（Telegram 存的是「与 {显示名} 的私聊」），没有 username，here.messages 为 0
 */
export type PersonCard = {
  /** 平台里的 id */
  id: string;
  /** 最近一次发言时的显示名 */
  name: string;
  /** 最近一次发言时的用户名（带 @，同消息里存的）；没有时不给 */
  username?: string;
  /** 在这个会话里：消息条数、首次和最近发言（ISO）；没说过话时 messages 为 0、没有两个时间 */
  here: { messages: number; firstAt?: string; lastAt?: string };
};

/**
 * GET /api/telegram/users：在 Telegram 里发过言的全部用户，和白名单外私聊过 bot 的（ADR-0043），一次给全部，最近的在前。
 * 以群、频道的身份发的不在里面。头像按 id 从 GET /api/avatars 找；私聊过的，头像取了这份名单以后才去取，取到一个推一个
 * avatar 事件
 */
export type TelegramUsersResponse = { users: TelegramUser[] };

/** 一个在 Telegram 里发过言、或私聊过 bot 的用户；id、name、username 同 PersonCard */
export type TelegramUser = {
  id: string;
  name: string;
  username?: string;
  /** 最近一次发言的时间（ISO），全部会话里的，私聊过的含没有记录的私聊 */
  lastAt: string;
  /** 发过言的会话（ConversationRow 的 id），最近写入的在前；只私聊过、消息没有记录的为空 */
  conversationIds: string[];
  /** 不在白名单里时私聊过 bot。后来加进了白名单的也有 */
  contacted?: true;
};

/**
 * GET /api/telegram/groups：bot 在里面的 Telegram 群，一次给全部，最近有动静的在前（ADR-0043）：有会话的，和收集到的
 * 白名单外的。在不在白名单里都给；已经知道 bot 被移出的不给。头像同 GET /api/telegram/users
 */
export type TelegramGroupsResponse = { groups: TelegramGroup[] };

export type TelegramGroup = {
  /** 群的 chat id */
  id: string;
  /** 群名；没有记过时是 id */
  name: string;
  /** 最近一次有动静的时间（ISO）：来了消息，或 bot 被拉进去 */
  lastAt: string;
  /** 有会话时，会话（ConversationRow）的 id */
  conversationId?: string;
};

/** 群的资料卡：GET /api/conversations/:id/card（只有群，别的种类 404） */
export type GroupCard = {
  /** 这个群里的消息条数 */
  messages: number;
  /** 说过话的人数（按发言人的 id） */
  speakers: number;
  /** 最早一条消息的时间（ISO）；一条都没有时不给 */
  firstAt?: string;
};

// ─── 位置（ADR-0041）─────────────────────────────────────────────────────
// 给安卓 app 用，都要登录。坐标一律是 WGS-84（手机给的就是），接高德时再换算。
// - GET    /api/location               LocationResponse
// - POST   /api/location/points        LocationPointsRequest → LocationPointsResponse
// - DELETE /api/location/points        清空上报过的点和全部历史，地点和间隔不动，204
// - DELETE /api/location/interval      恢复默认的间隔，204
// - POST   /api/location/places        LocationPlaceRequest → LocationPlace
// - PUT    /api/location/places/:id    LocationPlaceRequest → LocationPlace，整个换掉
// - DELETE /api/location/places/:id    记着它的点、历史留着，只是不再指向它，204
// 增、改、删地点不成时是 LocationPlaceErrorResponse，别的出错是 ErrorResponse；正在退出时写的几个回 503

/** 为什么上报：scheduled 到时间了，enter 进入、leave 离开标记的地点，requested 现取 */
export type LocationReason = 'scheduled' | 'enter' | 'leave' | 'requested';

/** 上报的一个点 */
export type LocationPoint = {
  /** 手机生成的，最多 100 个字符。见过的不再记，所以没收到回应时能整批重发 */
  id: string;
  /** 手机取得位置的时间（ISO，带时差或 Z），不是发出的时间 */
  at: string;
  latitude: number;
  longitude: number;
  /** 精度（米） */
  accuracy: number;
} & (
  | { reason: Exclude<LocationReason, 'enter' | 'leave'> }
  | {
      reason: Extract<LocationReason, 'enter' | 'leave'>;
      /** 进入、离开的是哪个地点（LocationPlace 的 id）。已经删掉的也收，记下时不指向它 */
      placeId: string;
    }
);

/** 一批 1 到 500 个，先后不限。有一个比现在晚 5 分钟以上就整批不收，400 */
export type LocationPointsRequest = { points: LocationPoint[] };

/** 收下了几个：这一批的全部，含见过的，和早于 30 天、没有存的。手机可以把它们从待发的里去掉 */
export type LocationPointsResponse = { received: number };

/** 一个标记的地点 */
export type LocationPlace = {
  id: string;
  /** 1 到 30 个字，首尾没有空白，不和别的地点重名 */
  name: string;
  latitude: number;
  longitude: number;
  /** 半径（米），100 到 1000 */
  radius: number;
  /** 那里的 Wi-Fi 的名字，可以没有 */
  wifi: string[];
  /** 是常住的地点（可以有几个） */
  resident: boolean;
};

/** 增、改一个地点。没给的：半径 150 米，没有 Wi-Fi，不是常住的；改的时候也这样，不沿用原来的 */
export type LocationPlaceRequest = Pick<LocationPlace, 'name' | 'latitude' | 'longitude'> &
  Partial<Pick<LocationPlace, 'radius' | 'wifi' | 'resident'>>;

/** duplicate 重名（409）；full 已有 100 个（409）；missing 没有这个地点（404） */
export type LocationPlaceErrorCode = 'duplicate' | 'full' | 'missing';
export type LocationPlaceErrorResponse = { code: LocationPlaceErrorCode; error: string };

export type LocationResponse = {
  /** 现在多少分钟上报一次。until（ISO）、by（谁改的）改过、还没到恢复的时候才有 */
  interval: { minutes: number; until?: string; by?: 'assistant' | 'user' };
  /** 按标记的先后 */
  places: LocationPlace[];
  /**
   * 最近一个点，照取得的时间算；一个都没有时为 null。placeId 是那时在哪个标记的地点里，不在时为 null。不带坐标
   */
  last: { at: string; accuracy: number; placeId: string | null } | null;
};

/**
 * SSE 的 location-request 事件：向手机现取一次位置。只推给声明了能报位置的连接（GET /api/events?location=1），面板收不到。
 * 手机取到以后照旧经 POST /api/location/points 上报，reason 是 requested；最多等 3 秒，晚到的照收。id 是这一次的编号，
 * 上报时不用带回来
 */
export type LocationRequestEvent = { id: string };

/** SSE 的 location 事件：间隔（含到时恢复的那一刻）、标记的地点变了，不带内容，收到的重新取。来了新的点不推 */
export type LocationEvent = Record<string, never>;

// ─── SSE ────────────────────────────────────────────────────────────────

/** SSE 的 message 事件 */
export type MessageEvent = {
  conversationId: string;
  message: ApiMessage;
  /** true：已有的消息被编辑（就地更新）；false：新写入的消息（按序号插入） */
  edited: boolean;
};

/**
 * 经 SSE（GET /api/events）推给面板的事件：事件名 → data 的类型。
 * 每个事件是一条 `event: 名字` 加一行 `data: JSON`；面板不认识的事件名直接忽略，
 * 以后加事件只在这里加一项，旧的不改。
 * 读得太慢的连接（待发的事件攒到上限）会被服务断开，面板重连后从 hello 重新开始
 */
export type ServerEvents = {
  /**
   * 连上时的第一个事件：服务此刻的状态与现场。之后的事件都是增量；连上（含重连）后自己取一次
   * 会话列表、数据统计与头像（GET /api/avatars）
   */
  hello: Hello;
  /** 会话列表里的一行变了：新建、改名、切段、来了新消息、消息被编辑、未读数变了。整行替换 */
  conversation: ConversationRow;
  /** 一条消息写入或被编辑；之后紧跟着这个会话的 conversation 事件 */
  message: MessageEvent;
  /** 有模型调用写入（回复或摘要结束）、改了时区（ADR-0034）：今天的新汇总 */
  today: TodaySummary;
  /** 服务的状态变了：Telegram 连上、断开，拿到了 bot 的用户名。整份替换 */
  status: ServiceStatus;
  /** 「此刻」：进行中的回复的一步进展，见 LiveEvent */
  live: LiveEvent;
  /**
   * 一个任务新建或变了（到点、完成、取消；改了时区时任务列表里的每一个，ADR-0034）：这一行的新样子，按 id 整行替换
   */
  task: TaskRow;
  /** 一个 worker 开始、有了进展、转到后台、结束：这一行的新样子，按 ref 整行替换，见 WorkerRow */
  worker: WorkerRow;
  /**
   * 设置改了（ADR-0016）：各项的新样子，整份替换。hello 不带设置，连上（含重连）以后自己 GET 一次
   * /api/settings
   */
  settings: SettingsEvent;
  /**
   * 有模型来源开始暂停、恢复、到时间，或者又失败、重新算了：各来源此刻的状态，照 id 换掉 modelSources 里的 paused 和 using。改了
   * 设置而恢复的只推 settings
   */
  'model-sources': ModelSourcesStatus;
  /**
   * 一个提示词经接口保存、恢复了（ADR-0016）：它的新样子，按 id 替换。手改文件不推。hello 不带提示词，
   * 连上（含重连）以后自己 GET 一次 /api/prompts
   */
  prompts: PromptItem;
  /**
   * 一个会话的记忆变了（ADR-0019）：洛璃的工具、面板的接口新增、更新、删除、清空、放回、恢复都推；
   * 没改成的、清留底不推。hello 不带记忆，开着记忆列表时收到以后自己再取一次
   */
  memory: MemoryEvent;
  /** 哪些会话用合并后的那份记忆变了，或者整理开始、结束了，见 MemorySharingEvent */
  memory_sharing: MemorySharingEvent;
  /** 一个会话开始合并往事（手动的、定时的），见 MemoryMergeStartEvent */
  merge_start: MemoryMergeStartEvent;
  /** 推过 merge_start 的那次合并做完了，带结果，见 MemoryMergeEndEvent */
  merge_end: MemoryMergeEndEvent;
  /**
   * 一个对象（群、人）显示的头像变了：按 platform、id 替换或去掉。对得上某个会话的（群自己、私聊的对方），
   * 另推那个会话的 conversation 事件
   */
  avatar: AvatarEvent;
  /**
   * 一张图离开了写描述的队列（写好了、写不出，或没有结果就离开了）：它此刻的描述，没有时不带；看图层开着这张图时当场
   * 换上。hello 不带，看图层打开时取的 ImageDetail 里有当时的状态
   */
  'image-description': ImageDescriptionEvent;
  /** 上报的间隔、标记的地点变了，见 LocationEvent */
  location: LocationEvent;
  /** 向手机现取一次位置，只推给能报位置的连接，见 LocationRequestEvent */
  'location-request': LocationRequestEvent;
};

/**
 * POST /api/tasks/:id/cancel：取消一个任务（任何会话的都行），请求体写 {}（和别的 POST 一样要带
 * Content-Type: application/json）。成功返回取消后的 TaskRow，同时推 task 事件；没有这个任务 404，
 * 已经结束（完成、取消）的 409，都是 ErrorResponse
 */
export type CancelTaskResponse = TaskRow;

/** 接口出错时的返回（400、403、404、409、415、500） */
export type ErrorResponse = { error: string };

// ---- 登录（ADR-0034）：接口都在 /api/auth 下 ----

/**
 * GET /api/auth：此刻登录着没有、设过密码没有（不要登录）。面板据此显示登录页、「尚未设置密码」。带着的 cookie
 * 有效时照常顺延（见 POST /api/auth/login）
 */
export type AuthStatus = {
  /** 带着有效的登录 cookie（或 CLI 的令牌） */
  loggedIn: boolean;
  /** 设过密码（pnpm passwd） */
  passwordSet: boolean;
  /**
   * 这个地址能用通行密钥：Host 是公网地址（主机名不是 IP）或 localhost:端口 时能；127.0.0.1:端口 不能（IP 不能当
   * 通行密钥绑的域名），这时通行密钥的接口都回 400 passkey-unavailable
   */
  passkeyAvailable: boolean;
  /** 添加过通行密钥（至少有一把） */
  passkeyAdded: boolean;
};

/**
 * POST /api/auth/login：用密码登录（不要登录）。成功 204 加 Set-Cookie（HttpOnly、SameSite=Strict、Path=/、
 * Max-Age 30 天；经公网地址来的名字带 __Host-、带 Secure）。不成时是 AuthErrorResponse：没设过密码 409
 * no-password；请求体不对 400；密码错 401 wrong-password；被锁 429 locked、合计那一道停了 429 paused（带
 * Retry-After，秒）。这一次输错正好让 IP 被锁、让合计那一道停下时，回的就是 429
 */
export type LoginRequest = { password: string };

/**
 * POST /api/auth/password：改密码（要登录）。成功 200 PasswordChangeResponse：别的登录都删掉，当前这个浏览器换一个
 * 新的登录（响应里重发 cookie，旧的作废）；用 CLI 的令牌改时全部删掉。用旧令牌开着的实时事件（连同这个浏览器自己的）
 * 马上断开，面板带着新 cookie 重连；同一时刻在路上的别的请求可能 401，面板先查 GET /api/auth 再定是不是回登录页。
 * 不成时是 AuthErrorResponse：新密码太短 400 too-short；当前密码错 403 wrong-password（算一次失败，进限速；不用
 * 401，免得面板当成登录失效）；被锁 429 locked、paused；没设过密码 409 no-password。「两次输入的新密码不一致」由
 * 面板自己查
 */
export type PasswordChangeRequest = { currentPassword: string; newPassword: string };

/** 改密码成功：给面板显示的那一句 */
export type PasswordChangeResponse = { message: string };

/**
 * 登录的接口不成时的代号：no-password 没设过密码；wrong-password 密码（改密码、添加通行密钥时是当前密码）错；
 * locked 这个 IP 被锁；paused 密码登录整个停了；too-short 新密码太短；passkey-unavailable 这个地址用不了通行密钥
 * （见 AuthStatus）；passkey-failed 通行密钥的核对没过（添加时 400，登录时 401）；invalid-name 通行密钥的名称不合规；
 * not-found 没有这一把通行密钥
 */
export type AuthErrorCode =
  | 'no-password'
  | 'wrong-password'
  | 'locked'
  | 'paused'
  | 'too-short'
  | 'passkey-unavailable'
  | 'passkey-failed'
  | 'invalid-name'
  | 'not-found';

export type AuthErrorResponse = ErrorResponse & { code: AuthErrorCode };

/** 一个通行密钥的凭据（交给浏览器的选项里的写法），id 是 base64url */
export type PasskeyDescriptor = { type: 'public-key'; id: string };

/**
 * POST /api/auth/passkeys/options：添加通行密钥的第一步（要登录），请求体 PasskeyAddOptionsRequest。先验当前密码，
 * 规矩同改密码（错了 403 wrong-password，算一次失败、进限速；被锁 429；没设过密码 409）；这个地址用不了通行密钥时
 * 400 passkey-unavailable。对了 200 PasskeyCreationOptions，交给浏览器的
 * PublicKeyCredential.parseCreationOptionsFromJSON。challenge 绑这个登录和站点，5 分钟内有效、只能用一次；再要一次
 * 时前一个照样有效。核心服务重启以后发过的都作废
 */
export type PasskeyAddOptionsRequest = { currentPassword: string };

/** 浏览器的 PublicKeyCredentialCreationOptionsJSON：二进制的字段是 base64url */
export type PasskeyCreationOptions = {
  challenge: string;
  /** 通行密钥绑的域名，name 是助手此刻的名字（LUOLI_NAME） */
  rp: { id: string; name: string };
  /**
   * id 是固定的用户句柄（只有一个账号）；name、displayName 是此刻网页会话的发言人名称（LUOLI_WEB_NAME），存在设备上，
   * 以后改了也不跟着变
   */
  user: { id: string; name: string; displayName: string };
  /** 收的三种算法（COSE 的编号）：-8 EdDSA、-7 ES256、-257 RS256 */
  pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
  /** 毫秒 */
  timeout: number;
  /** 已有的全部：这台设备已经有了时浏览器报 InvalidStateError */
  excludeCredentials: PasskeyDescriptor[];
  authenticatorSelection: {
    residentKey: 'required';
    requireResidentKey: true;
    userVerification: 'required';
  };
  attestation: 'none';
};

/**
 * POST /api/auth/passkeys：添加通行密钥的第二步（要登录），请求体是浏览器的 credential.toJSON()。核对没过 400
 * passkey-failed「通行密钥添加失败」（原因只进日志）；这个地址用不了通行密钥 400 passkey-unavailable。成功 201
 * PasskeyItem（名字取这个浏览器的「浏览器 · 系统」）
 */

/**
 * POST /api/auth/login/passkey/options：用通行密钥登录的第一步（不要登录），请求体写 {}。200 PasskeyRequestOptions，
 * 交给浏览器的 PublicKeyCredential.parseRequestOptionsFromJSON。challenge 绑站点，5 分钟内有效、只能用一次（服务端
 * 不记发出去的，要多少次都不影响别人的）。这个地址用不了通行密钥时 400 passkey-unavailable
 */
export type PasskeyRequestOptions = {
  challenge: string;
  rpId: string;
  /** 空的：用可发现的凭据，不用用户名 */
  allowCredentials: PasskeyDescriptor[];
  userVerification: 'required';
  /** 毫秒 */
  timeout: number;
};

/**
 * POST /api/auth/login/passkey：用通行密钥登录的第二步（不要登录），请求体是浏览器的 credential.toJSON()。成功 204
 * 加 Set-Cookie（同密码登录）；核对没过 401 passkey-failed「通行密钥验证失败」（原因只进日志）。不进密码的限速，
 * 密码登录停了也照常
 */

/** 一把通行密钥（GET /api/auth/passkeys 的一项，添加、改名的结果） */
export type PasskeyItem = {
  /** 凭据 id（base64url）：改名、删除的地址里用它 */
  id: string;
  name: string;
  createdAt: string;
  /** 最近一次用它登录；没用过时没有 */
  usedAt?: string;
};

/** GET /api/auth/passkeys（要登录）：全部通行密钥，按添加的先后 */
export type PasskeysResponse = { passkeys: PasskeyItem[] };

/**
 * PATCH /api/auth/passkeys/:id：改名（要登录）。名称去掉首尾空白后 1–64 个字符，不许换行等控制字符，不合规 400
 * invalid-name；没有这一把 404 not-found。成功 200 PasskeyItem。
 * DELETE /api/auth/passkeys/:id：删除（要登录），连同用它建的登录（开着的实时事件马上断开）。成功 204；当前这个登录
 * 正是用它建的时也撤，照常 204 并清掉 cookie（面板随后回登录页）；没有这一把 404 not-found。请求体可以不带，但要带
 * JSON 的 Content-Type
 */
export type PasskeyRenameRequest = { name: string };

// POST /api/auth/logout：退出登录（要登录），请求体写 {}。删掉当前这个登录、清掉 cookie，204。用 CLI 的令牌时
// 什么都不删。没登录的请求（接口都一样）：401 ErrorResponse

/** 日志里的一行：at 是它在文件里的起始位置（字节），line 是原文（一行 JSON，密钥已抹） */
export type LogLine = { at: number; line: string };
export type LogsResponse = {
  /** 按时间从早到晚 */
  lines: LogLine[];
  /** 还有更早的：下次把它当 before 送回来；没有时 null。可能 lines 不满、甚至是空的而它不是 null（这一次找过的范围里没有），接着取就行 */
  before: number | null;
  /** 已经看到文件的哪里：下次把它当 after 送回来取新的 */
  end: number;
  /** 文件里第一条的时间（ISO），选日期用；文件是空的时没有 */
  first?: string;
  /** 送来的 after 比文件还大（日志被截断过）：手上的作废，重新取 */
  reset?: true;
};
/**
 * LogsQuery 的 q 最多几个字：接口按它校验，面板的搜索框按它限长。网页只能引类型，两边的数都照这个类型写，
 * 改这里时哪边没跟着改都编译不过
 */
export type LogsSearchMax = 200;
/** 取日志的条件（GET /api/logs 的查询参数），一次最多 200 条 */
export type LogsQuery = {
  /** before、after 二选一，都不给是取最新的 */
  before?: number;
  after?: number;
  /** ISO：只要这个时刻之前的 */
  until?: string;
  /** warn 是警告和错误，error 是仅错误 */
  level?: 'warn' | 'error';
  conversationId?: string;
  /** 这次回复的，连同它派的 worker 的 */
  replyId?: string;
  /** 不分大小写，在原文里找 */
  q?: string;
  /** 带上常规事件（失败的不带它也给） */
  routine?: boolean;
};
