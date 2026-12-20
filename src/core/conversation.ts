import {
  convertToModelMessages,
  createUIMessageStream,
  generateId,
  isStepCount,
  isToolUIPart,
  streamText,
  toUIMessageStream,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import { trackAttempts } from './attempts.js';
import {
  describeImages,
  describeReply,
  originalsOf,
  repliesOf,
  storedView,
  viewImages,
  type ImageView,
  type ViewedImages,
} from './caption-view.js';
import { captionImagesOf, replyImagesOf, type Captioner, type CaptionTarget } from './captions.js';
import {
  estimateTokens,
  messageCharsByKind,
  requestChars,
  toolSpecChars,
  toolSpecs,
  type ContextParts,
  type ContextUsage,
  type ToolSpec,
} from './context-size.js';
import { errorKind, summarizeError } from './errors.js';
import { fileRefsMiddleware, type FileUploads } from './file-refs.js';
import {
  assertImage,
  createMemoryFileStore,
  inlineFiles,
  type FileRef,
  type FileStore,
  type NewFile,
} from './files.js';
import {
  isRejectedRequest,
  suspectImages,
  toolImageFallback,
  withFallback,
  withUnreadable,
} from './image-fallback.js';
import { silentLogger, type Logger } from './logger.js';
import { addUsage, combineSteps, toCallTokens, toUsage } from './model.js';
import type {
  AlbumImage,
  Author,
  ConversationEvent,
  ForwardOrigin,
  Message,
  MessageChunk,
  MessageMetadata,
  ReplyImage,
  ReplyTarget,
  StickerMark,
  Trigger,
} from './message.js';
import {
  curateInstruction,
  formatForModel,
  memoryPrompt,
  summaryInstruction,
  systemParts,
  systemPrompt,
  type PriorNotes,
  type ReplyFormat,
  type SummaryScope,
  type SystemOptions,
} from './prompt.js';
import { PromptFileError, type PromptSource, type PromptTexts } from './prompt-files.js';
import { findRepliedImages } from './replied.js';
import {
  createSegmenter,
  segmentDefaults,
  type ClearOptions,
  type ClearOutcome,
  type CompactOptions,
  type CompactOutcome,
  type ContextSize,
  type MemoryChanges,
  type SegmentOptions,
  type Summarize,
} from './segments.js';
import { createMemoryStore } from './storage/memory.js';
import type { ConversationStore, Memory, ModelCall, StoredSegment } from './storage/types.js';
import {
  createTransientImages,
  isStoredToolContent,
  isTransientImageKey,
  toolContentImages,
  toolContentOutput,
} from './tool-content.js';
import { hasToolCalls, settleToolParts, toolHistory } from './tool-history.js';
import {
  runTool,
  toToolSet,
  ToolError,
  watchToolCalls,
  type InstalledTool,
  type RecordToolCall,
} from './tools.js';

export type Conversation = {
  /**
   * 记录一条用户消息，不产生回复。可以附带图片（先存进文件存储，消息里只存地址），
   * 有图片时可以没有文字。写入前发现会话已空闲太久时，在后台切段，这条消息归入新段。
   * 给 EventInput 时记录的是一条事件（ADR-0010）：按用户消息存，没有发言人与平台消息 id，
   * metadata 的 event 带类型与任务 id（给了编号时连同编号），只有文字；写入前的空闲检查同上
   */
  append(input: AppendInput | EventInput): Promise<Message>;
  /**
   * 根据当前历史生成回复。错误以 error chunk 出现在流中，不会抛出；
   * 每次重试前流中出现一个 transient 的 `data-retry` 段；流中途重新生成时随后还有
   * 一个 `reset-step`，失败那次已输出的内容不会写入历史。
   * 流读完时回复已写入历史；被取消、一步都没完成就出错、没有任何文字也没有执行过工具时不写入。
   * 后台正在空闲切段、或手动压缩与清空还没结束时，等它们结束再读当前段；自动压缩进行中不等，
   * 照常用当前段。等的时候被中止，马上以中止结束（不发请求、不写入、不记模型调用），不等它们做完。
   * 开始时读一次提示词，这次的重试与拒收图片后的恢复都用这一份；提示词文件有误时按失败处理
   * （流里一个 error 段，不发请求，不记模型调用）。
   * 请求还没有输出就被拒收（400、413、422），且上一条助手消息之后有新图片时，把这些图片换成
   * 「[图片无法读取]」重试一次，流里只出现重试的输出；重试没有失败时把标记写进那些消息。开着图片的描述时（见
   * ConversationOptions 的 captions）可疑的换成这一次真的以原图发出去的历史里的图，不管在最后一条助手消息前后；
   * 描述是文字，不算。
   * 开着图片的描述时，拼请求之前定下历史里的图怎么给（触发的消息和它们回复的那条给原图，别的换成描述，还没写好的
   * 最多等 30 秒），这一次的每一步、每次重试、拒收后的重发都用这一份；等的时候被中止，同等切段时被中止。
   * 工具结果可以带图片（TextAndImages）：图片存进文件存储，当次回复里交给模型看，以后的回复里
   * 照样发。某一步的请求因为这次回复工具结果里的图片被拒收时，换成占位重试这一步，余下的步也用
   * 占位，回复写入历史时把这些图片记进 metadata 的 unreadableFiles，以后的请求都用占位。
   * 带图片的结果另带的只在这一次回复交给模型的部分（TextAndImages 的 transient）只在这次回复里交给模型，
   * 图片不存、回复结束就放掉，以后的回复与摘要里没有；给界面的数据（ui）存进历史、出现在流里，从不发给模型。
   * 正常完成且输入超过压缩阈值时，在后台压缩。
   * 装了工具时一次回复可以有多步：模型调了工具，执行完把结果交回模型再请求一次，直到不再调工具
   * 或碰到上限（步数、总时长）。工具出错、超时、参数不对都以错误结果交给模型，循环照常继续，
   * 不算回复失败。重试与首段、段间超时按每一步的请求计。
   * 中途出错时，已完成的步（流里收到 finish-step 的步）写入历史并标记 failed，失败那一步自己的
   * 输出不写；没有完成的步时不写入。写入前没有结果的工具调用都以「工具调用未完成」结束。
   * 给了 discard 时，正常完成的回复拿最后一步的文字问它一次，它说丢掉就不写入（见 ReplyOptions）。
   * 模型、重试、超时、步数、工具结果的保留长度在返回之前取一份（给了设置来源时向它要），这次回复
   * 从头到尾用它。上一个回复的流还没结束时调用会立即抛错；设置来源抛错时同样抛出。
   */
  reply(options?: ReplyOptions): ReadableStream<MessageChunk>;
  /**
   * 手动压缩：当前段的消息连同之前的摘要并成新摘要（请求与空闲切段的相同：沿用这一段的前缀，
   * 末尾追加摘要指令），成功后新开一段，原因 manual，记下执行人。以调用那一刻为界：摘要到那时的
   * 最后一条消息为止，新段从它的下一个序号开始，之后写入的消息归入新段、不进这次摘要。
   * 当前段在界线之前没有消息时不请求模型，结果是 nothing-to-compact。失败（请求出错、超时、摘要为空、提示词文件有误）时不切段、抛出；
   * abortSignal 中止或会话被关闭时不切段，结果是 aborted。进行中的自动摘要先中止。
   * 压缩期间写入的消息归入新段，期间开始的回复等它结束。
   * 回复进行中、另一次手动压缩还没结束时以 ConversationBusyError 拒绝，什么都不改。
   * 成功时另给摘要了几条消息、摘要的 token、压缩前后上下文的大小和阈值（见 CompactOutcome）：压缩前是
   * 这一段界线之前最近一条带 contextTokens 的助手消息的值，压缩后按字数比例估算下一次回复的前缀（带着
   * 新摘要的 system、工具定义、请求末尾的记忆；见 contextOf）。估算出错时记一行 warn
   * （context.estimate_failed），这次没有前后的大小，压缩照样算成功。
   * 写摘要之前先整理一次记忆（ADR-0026，空闲切段、自动压缩同样；条件见 ConversationSettings.curateTools）：
   * 和摘要请求相同的前缀，末尾是记忆那一块和整理的指令，只执行 curateTools 里的工具，最多 3 步、2 分钟，什么都
   * 不写进历史；失败、超时只记日志、照常写摘要，被中止时摘要也不做。摘要请求在摘要指令前面带整理之后的记忆。
   * 整理做了、成功结束时结果里另有它新增、更新、删除了几条（CompactOutcome 的 memory）
   */
  compact(options: CompactOptions): Promise<CompactOutcome>;
  /**
   * 清空：之后的回复看不到之前的原文与摘要，system 里写一句更早的对话已在何时被清空。不请求模型，
   * 不删任何消息。以调用那一刻为界：那时的最后一条消息及之前的看不到了，之后写入的消息归入清空
   * 之后的一段。当前段有消息时新开一段清空的段；没有消息、带着摘要时把这一段改成清空的段；
   * 都没有时结果是 already-empty。进行中的自动摘要、手动压缩先中止。
   * 回复进行中时以 ConversationBusyError 拒绝，会话已关闭时以普通的错误拒绝，都什么都不改。
   * 成功时另给清掉了几条消息、清空前后上下文的大小和阈值（见 ClearOutcome），取法同 compact：清空后的
   * 前缀是带着「已被清空」那一句的 system、工具定义、记忆。估算出错时同 compact
   */
  clear(options: ClearOptions): Promise<ClearOutcome>;
  messages(): Promise<Message[]>;
  /**
   * 现在的上下文占了多少（Telegram 的 /usage，ADR-0026；见 ContextUsage）：取当前段里最近一条带 contextTokens
   * 的助手消息，按它那次请求的字数得出每个字约多少 token，照这个比例估算下一次回复的前缀里各部分（人设、内置
   * 说明、会话摘要、工具定义、记忆、对话、工具调用）；当前段还没有这样的回复时不估算（no-reply）。图片不算字数。
   * 只读：不写任何东西、不请求模型；出错时抛出。回复进行中时由调用方保证不调；手动压缩、清空、切段进行中时照
   * 存储里此刻的当前段算
   */
  contextUsage(): Promise<ContextUsage>;
  /** 停止后台的空闲检查，中止进行中的摘要并等它结束。之后不再使用这个会话 */
  close(): Promise<void>;
};

export type AppendInput = {
  author: Author;
  text?: string;
  /**
   * 图片：新的（带数据，先存进文件存储），或已经在文件存储里的（只有地址，直接引用，
   * 调用方保证文件在）。平台标明是贴纸的带 sticker（贴纸自带的 emoji，平台给了才有），存进 metadata 的 stickers
   */
  files?: AppendFile[];
  /** 消息发出的时间（ISO），平台给出时用它；默认为写入时间 */
  createdAt?: string;
  /** 平台里的消息 id，存进 metadata 与 platform_message_id 列 */
  platformMessageId?: string;
  /** 转发的消息：原消息的来源，存进 metadata（ADR-0020） */
  forward?: ForwardOrigin;
  /**
   * 回复了某条消息：被回复的那一条，存进 metadata（ADR-0020）。内容（text）存的时候整理成一行、
   * 最多 100 个字，见 ReplyTarget。images 由核心记下（开着图片的描述时，见 ReplyTarget），给了也不用
   */
  replyTo?: Omit<ReplyTarget, 'images'>;
  /**
   * 被回复的那条在会话里找不到时（如加入以前的消息），取它的图（平台现下载；下载失败的不给，不抛错）。开着图片的
   * 描述、被回复的不是助手自己的消息、不是外部回复、记了平台消息 id 时核心才调用，取到的存进文件存储，记进
   * ReplyTarget 的 images，放进描述的队列。没有时不取
   */
  downloadReplied?: () => Promise<AppendFile[]>;
};

/**
 * 用户消息附带的一张图（见 AppendInput 的 files）：sticker 标明它是贴纸，连同贴纸自带的 emoji（可以没有）；
 * platformMessageId 是几条平台消息合成一条时（Telegram 的相册）它来自哪一条，记进 metadata 的 albumImages
 */
export type AppendFile = (NewFile | FileRef) & {
  sticker?: { emoji?: string };
  platformMessageId?: string;
};

/** 一条事件：由洛璃服务写，正文原样放进 `<event>` 标签（照样转义） */
export type EventInput = {
  /** 类型与相关的任务，存进 metadata 的 event */
  event: ConversationEvent;
  text: string;
  /** 事件的时间（ISO）；默认为写入时间 */
  createdAt?: string;
};

export type ReplyOptions = {
  /** 中止当前回复。调用时已中止的信号照常走中止路径 */
  abortSignal?: AbortSignal;
  /**
   * 触发这次回复的消息，一项一条；合并回复时可能有几项，按先后排。不给时为空。
   * 原样交给工具（ctx.triggers）；开着图片的描述时，核心按其中的消息 id 认出触发的消息，它们和它们回复的那条里的图
   * 在这次回复里给原图（见 caption-view.ts）
   */
  triggers?: readonly Trigger[];
  /**
   * 这次回复要不要丢掉：回复正常完成时，拿最后一步的文字（这一步的各段文字用换行连起来）问一次，
   * 返回 true 时这条回复不写入历史（连同前面几步说的话、调过的工具），流的 finish 段的
   * messageMetadata 带上 discarded: true。出错、中止、最后一步没有文字时不问；它抛错时当作不丢。
   * 模型调用表、工具调用表、请求记录照常（请求确实发了）；按最后一步的输入看要不要压缩也照常。
   * 核心不认识问的是什么（洛璃服务拿它认「自行决定」的回复里约定的标记）
   */
  discard?: (text: string) => boolean;
  /**
   * 回复前问一次（ADR-0030）：读完历史、取了记忆之后、发第一步之前调用，给它这一次清单里的工具名（去掉设置里
   * 不给的以后）和中止信号，拿到这一次的两样要求（见 ReplyPreparation）。这一次从头到尾照它（多步、重试都是）。
   * 抛错时当作没有要求，记一行日志；中止时不等它。核心不认识这些要求从哪里来（洛璃服务问插件）
   */
  prepare?: (context: {
    tools: readonly string[];
    abortSignal?: AbortSignal;
  }) => Promise<ReplyPreparation | undefined>;
};

/**
 * 回复前问到的要求（见 ReplyOptions.prepare）：
 * - removeTools：这一次不发给模型的工具（按名字），同设置里的 disabledTools，只能去掉这一次清单里有的；
 * - tail：请求末尾另加的几块文字，各是一条 user 消息，按给的先后排在记忆那一块后面。和记忆那一块一样：
 *   不进历史、不进给前端的流、不改 system，这一次的每一步、每次重试内容和位置都不变。核心原样放进去，不加标签、
 *   不转义（由调用方做）
 */
export type ReplyPreparation = {
  removeTools?: readonly string[];
  tail?: readonly string[];
};

/** 装了工具时传给 streamText 的几项：工具集与多步的控制 */
type ToolLoop = Pick<
  Parameters<typeof streamText<ToolSet>>[0],
  'tools' | 'toolChoice' | 'stopWhen' | 'prepareStep'
>;

/**
 * 创建会话时没给的几项用的默认值：重试次数、四个超时（毫秒）、步数上限、工具结果在历史里的截短长度、
 * 记忆的开关。洛璃服务的设置表（ADR-0016）引用它们，默认值只写这一处
 */
export const conversationDefaults = {
  maxRetries: 2,
  firstChunkMs: 60_000,
  chunkMs: 30_000,
  replyMs: 600_000,
  toolMs: 60_000,
  maxSteps: 50,
  toolHistoryChars: 2000,
  memory: true,
} as const;

/**
 * 一次回复、一次摘要用的设置（ADR-0016）：模型对象、重试次数、四个超时（毫秒）、最多步数、工具结果在
 * 历史里的保留长度、分段的四项，以及记忆的开关。见 createConversation 的 settings
 */
export type ConversationSettings = {
  /** 不接受字符串形式的模型 id：`wrapLanguageModel` 需要模型实例 */
  model: Exclude<LanguageModel, string>;
  maxRetries: number;
  timeouts: { firstChunkMs: number; chunkMs: number; replyMs: number; toolMs: number };
  maxSteps: number;
  toolHistoryChars: number;
  segments: Required<SegmentOptions>;
  /**
   * 记忆的开关（ADR-0019）：开着、会话有 id、有记忆时，回复的请求末尾带上这个会话的全部记忆（见
   * memoryPrompt）。关着时不带记忆；会话有 id、有记忆时在同一个位置带上记忆已关闭的说明
   * （prompts/memory-off.md），一条记忆都没有时什么都不带，请求和没有记忆时一样。
   * 摘要请求（ADR-0026）：开着、会话有 id、有记忆时在摘要指令前面带记忆那一块（摘要指令多一句）；关着时什么都
   * 不带（也不带关闭的说明）。关着时也不整理记忆（见 curateTools）
   */
  memory: boolean;
  /**
   * 这次回复不发给模型的工具（按名字）：装上的工具里去掉这几个，其余照原来的次序发出；去掉以后一个
   * 都不剩时请求里没有工具定义。历史里以前对它们的调用照旧按工具的声明呈现。摘要请求同样去掉（前缀与
   * 回复一致）。不在装上的工具里的名字不起作用。核心不认识这些名字是什么工具，由调用方决定（如洛璃服务
   * 在记忆的开关关着时去掉记忆的三个工具）
   */
  disabledTools: readonly string[];
  /**
   * 切段时写摘要之前整理记忆（ADR-0026）时允许执行的工具（按名字）。会话有 id、memory 开着、它和这次发给模型的
   * 工具（去掉 disabledTools 以后的）有交集时，空闲切段、自动压缩、手动压缩写摘要之前先发一次整理的请求
   * （见 createConversation 的说明）；空的就不整理。整理的请求照全发这次的工具定义，只执行这里列的，调别的以
   * 错误结束。核心不认识这些名字是什么工具（洛璃服务给记忆的三个工具里没关的）
   */
  curateTools: readonly string[];
  /**
   * 这次用的工具清单（ADR-0023）：给了时这次回复、摘要发给模型的是它（再去掉 disabledTools），不给时是创建
   * 会话时的 tools。回复、摘要开始时随设置一起取一次，这一次从头到尾用它（重试、多步都是）。历史里以前的
   * 工具调用怎么呈现不看它：创建时的 tools 和它里面的工具都认（同名的以它为准），一个工具这次不在清单里，
   * 历史里它的调用照旧按它的声明呈现。核心不认识这些工具从哪里来，由调用方决定（如洛璃服务按此刻安装着的
   * 服务、凭据齐了的插件工具给）
   */
  tools?: readonly InstalledTool[];
  /**
   * 会话请求头（见 SessionHeaders）：不给时请求不附加 session id。和模型对象在同一份设置里给，两者总是一致（调用方
   * 据此决定模型对象自带的请求头里要不要去掉同名的一项）
   */
  sessionHeaders?: SessionHeaders;
  /**
   * 通过 Files API 发送图片（见 file-refs.ts）：给了时回复、摘要、整理记忆的请求里以原图发出的图先上传，请求里只引用
   * 文件 id。和模型对象在同一份设置里给（同一个账号）。不给时照发图片的数据，请求和以前逐字节相同
   */
  fileUploads?: FileUploads;
  /**
   * system 里「之前的对话」那一节的附注（见 PriorNotes）。随设置在回复、摘要（整理记忆沿用摘要的 system）、估算上下文
   * （/usage、压缩和清空前后的大小）开始时取一次，所以同一时刻几者的 system 相同，也和这次的工具清单取自同一份
   * 设置。不给、是空的时 system 和以前逐字节相同
   */
  priorNotes?: PriorNotes;
};

/**
 * 拿 session id 换出一次模型调用要附加的请求头（和模型对象自带的请求头一起发）；给出 undefined 时不附加。
 * 回复、摘要、整理记忆各在拿到所用的那一段时换一次，这一次的每一步、每次重试（含拒收图片后重发的那次）都用它：
 * 回复用读历史时的当前段，摘要、整理记忆用被总结的那一段（它们沿用那一段的前缀）。
 * 核心不认识请求头的名称和开关，由调用方定（如洛璃服务按设置给 X-Session-Id 或不给）
 */
export type SessionHeaders = (sessionId: string) => Readonly<Record<string, string>> | undefined;

/** 设置来源：同步地给出当时的设置（核心不认识设置从哪里来） */
export type ConversationSettingsSource = () => ConversationSettings;

/**
 * 拼 system 的几项，都是这一次开始时取好的：设置里的附注、回复的排版、图片的描述开没开（captioner 是这一次用的
 * 描述队列，关着时没有）
 */
function systemOptions(
  settings: ConversationSettings,
  replyFormat: ReplyFormat | undefined,
  captioner: unknown,
): SystemOptions {
  return { replyFormat, imageCaptions: captioner !== undefined, priorNotes: settings.priorNotes };
}

/** 创建会话时给的工具：一份定下的，或者取值函数（见 createConversation 的 tools） */
export type ToolsSource = readonly InstalledTool[] | (() => readonly InstalledTool[]);

/**
 * 回复的排版说明的来源（ADR-0020）：同步地给出这个会话此刻用哪一种，undefined 是不带。
 * 核心不认识平台，用哪一种由调用方定。见 createConversation 的 replyFormat
 */
export type ReplyFormatSource = () => ReplyFormat | undefined;

/** createConversation 的参数里，模型与设置以外的几项 */
type ConversationOptions = {
  /**
   * 提示词来源：人设与内置提示（消息格式说明等），每次回复、每次摘要开始时取一次当前的文字。
   * 几个会话可以共用一个来源
   */
  prompts: PromptSource;
  store?: ConversationStore;
  /** 消息附带的图片、工具结果里的图片存在这里 */
  fileStore?: FileStore;
  logger?: Logger;
  /** 存储里的会话 id，只写进日志，便于多会话排查 */
  conversationId?: string;
  /**
   * 装好的工具（installTools 的结果），按这个顺序发给模型。没有工具时请求里没有工具定义，
   * 与不传这一项时逐字相同。设置来源给了这次的工具清单（ConversationSettings.tools）时，发给模型的是那一份，
   * 这里的只用来呈现历史里的工具调用（可以包括此刻没装上的工具）。
   * 可以是取值函数：跟着设置走，设置来源每给出一份设置（一次回复、一次摘要开始时）取一次，这一次从头到尾用它
   * （设置来源给的是同一个对象时用上次取的；设置是定死的、没给设置来源时只取一次）；给出的数组换了（不是同一个）
   * 才重建呈现历史的函数。调用方的工具会在运行中变时用它（如插件运行中安装、卸载）
   */
  tools?: ToolsSource;
  /**
   * 创建时按现在的时间检查一次空闲，补做停机期间漏掉的切段（默认）。
   * 前端还有离线积压要写入时传 false：积压的消息带着平台时间，写入时按消息之间的间隔判断
   */
  checkIdleOnCreate?: boolean;
  /**
   * 图片的描述的队列（见 captions.ts，所有会话共用一个）：给了时，记下的用户消息里的图、回复里工具结果存进文件存储的
   * 图放进它的队列（不等），记在这个会话下。
   * 一次回复、一次摘要开始时（和设置同时）看一次它的开关：开着时请求里的图换成描述（见 caption-view.ts，触发这次
   * 回复的消息和它回复的那条里的图给原图），拼请求之前等还没写好的描述最多 30 秒，格式说明里多两句（见
   * systemPrompt）；估算上下文（/usage、压缩和清空前后的大小）照此刻存着的描述算字数。
   * 不给、开关关着时不写描述（关着时队列自己不收），请求和以前逐字节相同
   */
  captions?: Pick<Captioner, 'enabled' | 'request' | 'lookup' | 'wait'>;
  /**
   * 回复的排版说明（ADR-0020）：system 里格式说明之后、会话标题之前的那一节用哪一种。一次回复在 reply()
   * 同步的那一段（和设置来源同时）、一次摘要在开始时（第一个 await 之前）各取一次，这一次从头到尾用它：
   * 每一步、每次重试、拒收图片后的重试都是。抛错时和设置来源一样：reply() 照样抛出，摘要按失败处理。
   * 不给、或给出 undefined 时没有这一节，system 和没有这一项时逐字相同
   */
  replyFormat?: ReplyFormatSource;
};

/** 不给设置来源时：模型与各项设置在创建时给定，之后不变 */
type FixedSettings = {
  /** 不接受字符串形式的模型 id：`wrapLanguageModel` 需要模型实例 */
  model: Exclude<LanguageModel, string>;
  /** 重试次数：请求阶段（maxRetries）与流中错误事件（streamRetries）各自最多这么多次 */
  maxRetries?: number;
  /**
   * 超时（毫秒）。firstChunkMs、chunkMs：等第一段输出、两段输出之间，按每一步的每次请求计，
   * 工具执行期间不计；超时按失败处理。replyMs：一次回复的总时长（默认 10 分钟），每一步开始前
   * 检查，已经超过时这一步就是收尾步。toolMs：一次工具调用的默认时限（默认 60 秒），
   * 工具自己声明了 timeoutMs 时用它的；到时这次调用以错误结束，回复继续
   */
  timeouts?: { firstChunkMs?: number; chunkMs?: number; replyMs?: number; toolMs?: number };
  /**
   * 一次回复最多几步（默认 50，至少为 2：为 1 时第一步就是收尾步；这里不校验，由前端的配置保证），
   * 装了工具时才起作用。第 maxSteps 步（或总时长已超过时的那一步）
   * 是收尾步：工具定义照旧发出，但不许调用，请求末尾加一条收尾提示（prompts/tool-limit.md）
   */
  maxSteps?: number;
  /**
   * 以后的回复（和摘要）里，没有声明 history 的工具结果截短到这么多字符（默认 2000）；
   * 不在这次装上的工具里的、工具出错的说明也按它截短
   */
  toolHistoryChars?: number;
  /** 分段：空闲切段、压缩与摘要（ADR-0004） */
  segments?: SegmentOptions;
  /** 记忆的开关（ADR-0019），默认开，见 ConversationSettings.memory */
  memory?: boolean;
  /** 不发给模型的工具（按名字），默认没有，见 ConversationSettings.disabledTools */
  disabledTools?: readonly string[];
  /** 整理记忆时允许执行的工具（按名字），默认没有（不整理），见 ConversationSettings.curateTools */
  curateTools?: readonly string[];
  /** 会话请求头，默认没有（不附加），见 ConversationSettings.sessionHeaders */
  sessionHeaders?: SessionHeaders;
  /** 通过 Files API 发送图片，默认没有（照发数据），见 ConversationSettings.fileUploads */
  fileUploads?: FileUploads;
  /** 「之前的对话」那一节的附注，默认没有，见 ConversationSettings.priorNotes */
  priorNotes?: PriorNotes;
  settings?: undefined;
};

/**
 * 给设置来源时（ADR-0016）：模型与各项设置都由它给，运行中可以变。
 * - 一次回复在 reply() 同步的那一段（返回之前、建重试计数器之前）向它要一份，这次回复从头到尾用它：
 *   每一步、每次重试、工具的默认时限、收尾步的判断、超时的说明、日志与模型调用表里的模型；
 * - 一次摘要在开始时（第一个 await 之前）同样要一份；
 * - 分段的四项（空闲切段、压缩阈值、压缩时保留的消息、摘要长度上限）由切段器用到时现取。已经排好的
 *   空闲检查不重排，到时按当时的值核对。
 * 抛错时 reply() 照样抛出（还没开始回复）
 */
type SourcedSettings = {
  settings: ConversationSettingsSource;
  model?: undefined;
  maxRetries?: undefined;
  timeouts?: undefined;
  maxSteps?: undefined;
  toolHistoryChars?: undefined;
  segments?: undefined;
  memory?: undefined;
  disabledTools?: undefined;
  curateTools?: undefined;
  sessionHeaders?: undefined;
  fileUploads?: undefined;
  priorNotes?: undefined;
};

export function createConversation(options: ConversationOptions & SourcedSettings): Conversation;
export function createConversation(options: ConversationOptions & FixedSettings): Conversation;
export function createConversation({
  model,
  settings,
  prompts,
  store = createMemoryStore(),
  fileStore = createMemoryFileStore(),
  logger = silentLogger,
  maxRetries = conversationDefaults.maxRetries,
  conversationId,
  timeouts = {},
  tools = [],
  maxSteps = conversationDefaults.maxSteps,
  toolHistoryChars = conversationDefaults.toolHistoryChars,
  segments = {},
  memory = conversationDefaults.memory,
  disabledTools = [],
  curateTools = [],
  sessionHeaders,
  fileUploads,
  priorNotes,
  checkIdleOnCreate = true,
  replyFormat,
  captions,
}: ConversationOptions &
  (Omit<FixedSettings, 'model' | 'settings'> & {
    model?: Exclude<LanguageModel, string>;
    settings?: ConversationSettingsSource;
  })): Conversation {
  // 设置来源：给了就用它；没给时是创建时定下的一份，之后不变（没给的项用默认值）
  let current: ConversationSettingsSource;
  if (settings) {
    current = settings;
  } else {
    if (!model) throw new TypeError('createConversation 须给 model 或 settings');
    const fixed: ConversationSettings = {
      model,
      maxRetries,
      timeouts: {
        firstChunkMs: timeouts.firstChunkMs ?? conversationDefaults.firstChunkMs,
        chunkMs: timeouts.chunkMs ?? conversationDefaults.chunkMs,
        replyMs: timeouts.replyMs ?? conversationDefaults.replyMs,
        toolMs: timeouts.toolMs ?? conversationDefaults.toolMs,
      },
      maxSteps,
      toolHistoryChars,
      segments: {
        idleMs: segments.idleMs ?? segmentDefaults.idleMs,
        compressTokens: segments.compressTokens ?? segmentDefaults.compressTokens,
        keepMessages: segments.keepMessages ?? segmentDefaults.keepMessages,
        summaryMaxChars: segments.summaryMaxChars ?? segmentDefaults.summaryMaxChars,
      },
      memory,
      disabledTools,
      curateTools,
      ...(sessionHeaders ? { sessionHeaders } : {}),
      ...(fileUploads ? { fileUploads } : {}),
      ...(priorNotes ? { priorNotes } : {}),
    };
    current = () => fixed;
  }
  let replying = false;

  // 图片的描述：记在这个会话下
  const captionTarget: CaptionTarget = {
    ...(conversationId === undefined ? {} : { conversationId }),
    store,
  };
  /** 工具结果里存进文件存储的图放进描述的队列（只在这一次回复交给模型的不放）；原样交回结果 */
  const captionToolImages = (output: unknown): unknown => {
    if (captions && isStoredToolContent(output)) {
      const images = toolContentImages(output).map(({ url }) => ({ url, kind: 'image' as const }));
      if (images.length > 0) captions.request(images, captionTarget);
    }
    return output;
  };

  // 工具结果在历史里的呈现：保留长度由每次回复、摘要取到的设置给。用创建时给的全部工具（给的是取值函数时取
  // 此刻的），再加上这次的工具清单（设置来源给了时，同名的以它为准），不看这次去掉了哪些：历史里以前的调用
  // 照旧按工具的声明呈现
  const readTools = typeof tools === 'function' ? tools : () => tools;
  const createdFor = new WeakMap<ConversationSettings, readonly InstalledTool[]>();
  /** 这一份设置对应的创建时的工具：同一份设置（同一次回复、摘要）里只取一次 */
  function createdTools(settings: ConversationSettings): readonly InstalledTool[] {
    let created = createdFor.get(settings);
    if (!created) {
      created = readTools();
      createdFor.set(settings, created);
    }
    return created;
  }
  let presentCached:
    | {
        created: readonly InstalledTool[];
        current: readonly InstalledTool[] | undefined;
        present: ReturnType<typeof toolHistory>;
      }
    | undefined;

  /**
   * 这次的呈现函数：照创建时给的工具（此刻的）和设置来源给的工具清单建一个；两份都没换时用上次建的
   */
  function presenterFor(settings: ConversationSettings): ReturnType<typeof toolHistory> {
    const created = createdTools(settings);
    if (presentCached?.created !== created || presentCached.current !== settings.tools) {
      presentCached = {
        created,
        current: settings.tools,
        present: toolHistory(settings.tools ? [...created, ...settings.tools] : created),
      };
    }
    return presentCached.present;
  }

  /**
   * 这次回复、摘要发给模型的工具：这次的工具清单（设置来源没给时是创建时给的工具，取值函数取此刻的）去掉
   * 设置里的 disabledTools，次序不变
   */
  function toolsFor(settings: ConversationSettings): readonly InstalledTool[] {
    const base = settings.tools ?? createdTools(settings);
    if (settings.disabledTools.length === 0) return base;
    const disabled = new Set(settings.disabledTools);
    return base.filter((tool) => !disabled.has(tool.definition.name));
  }

  /**
   * 一条历史消息按工具的声明呈现、换成标签格式、加上中途结束的标记（图片还是文件存储里的地址）。
   * 呈现函数出错时按默认处理，记一条 warn（只记工具名与错误类型；同一个调用在这个会话对象里只记一次）
   */
  function presented(message: Message, logFields: object, settings: ConversationSettings): Message {
    return formatForModel(
      presenterFor(settings)(message, settings.toolHistoryChars, (tool, error) =>
        logger.warn({ ...logFields, tool, errorType: errorKind(error) }, 'tool.history_failed'),
      ),
    );
  }

  /**
   * 历史消息换成发给模型的消息：工具结果按工具的声明呈现、标签格式、中途结束的标记、
   * 图片换成 data URL，工具结果里的图片与当次回复一样以图片部件交出。读不到的图片换成文字，
   * 记一条 warn（只记地址）；
   * 呈现函数出错时按默认处理，记一条 warn（只记工具名与错误类型；同一个调用在这个会话对象里只记一次）。
   * 给了 view（开着图片的描述时）：图照它换成描述（见 describeImages），被回复的那条不在当前段里时 reply_text 里的图
   * 也换（见 describeReply），这一次给原图的按消息 id 记进 sent
   */
  async function toModelMessages(
    history: Message[],
    logFields: object,
    settings: ConversationSettings,
    view?: ImageView,
    sent?: Map<string, string[]>,
  ): Promise<ModelMessage[]> {
    const onMissing = (url: string) => logger.warn({ ...logFields, url }, 'file.missing');
    const onOriginal = sent
      ? (id: string, url: string) => sent.set(id, [...(sent.get(id) ?? []), url])
      : undefined;
    const messages = await convertToModelMessages(
      await Promise.all(
        history.map((message) => {
          const shown = presented(
            view ? describeReply(message, view) : message,
            logFields,
            settings,
          );
          return inlineFiles(
            view ? describeImages(shown, view, onOriginal) : shown,
            fileStore,
            onMissing,
          );
        }),
      ),
    );
    // 带图片的工具结果被 SDK 当成 JSON：换成文字加图片的内容部件
    return Promise.all(
      messages.map(async (message) => {
        if (message.role !== 'tool') return message;
        const content = await Promise.all(
          message.content.map(async (part) =>
            part.type === 'tool-result' &&
            part.output.type === 'json' &&
            isStoredToolContent(part.output.value)
              ? {
                  ...part,
                  output: await toolContentOutput(part.output.value, fileStore, { onMissing }),
                }
              : part,
          ),
        );
        return { ...message, content };
      }),
    );
  }

  /**
   * 拼请求之前定下这一次历史里的图怎么给（开着图片的描述时，见 viewImages）：triggers 是触发的消息（回复的），它们和
   * 它们回复的那条里的图给原图，别的换成描述，还没写好的最多等 30 秒。等的时候 abortSignal 中止了，结果是 aborted
   */
  async function imageViewOf({
    captioner,
    history,
    triggers,
    settings,
    logFields,
    abortSignal,
  }: {
    captioner: NonNullable<typeof captions>;
    history: Message[];
    triggers: readonly Trigger[];
    settings: ConversationSettings;
    logFields: object;
    abortSignal: AbortSignal | undefined;
  }): Promise<ViewedImages | 'aborted'> {
    return viewImages({
      captions: captioner,
      history: history.map((message) => presented(message, logFields, settings)),
      originals: originalsOf(history, triggers),
      replies: repliesOf(history),
      target: captionTarget,
      ...(abortSignal ? { signal: abortSignal } : {}),
    });
  }

  /** 此刻开没开图片的描述：给了描述的队列、它的开关开着 */
  function describing(): boolean {
    return captions?.enabled() ?? false;
  }

  /**
   * 回复请求末尾的记忆（ADR-0019），作为一条不包标签的 user 消息；只在会话有 id、这个会话有记忆（普通的或往事，
   * 至少一样）时有：
   * - 开关开着：填好的那一块（见 memoryPrompt）；
   * - 开关关着：记忆已关闭的说明（prompts/memory-off.md，不带记忆的内容）；文件的内容是空的时不带。
   * 别的情况（会话没有 id、一条记忆都没有）没有，请求和没有记忆时逐字相同。
   * 取记忆出错时记一行日志（不记内容），这次回复不带，照常进行
   */
  async function memoryMessages(
    texts: PromptTexts,
    settings: ConversationSettings,
    logFields: object,
    failedMsg = 'reply.memory_failed',
  ): Promise<ModelMessage[]> {
    if (conversationId === undefined) return [];
    const memories = await readMemories(logFields, failedMsg);
    const text = memories && memoryTail(texts, settings, memories);
    return text === undefined ? [] : [{ role: 'user', content: text }];
  }

  /**
   * 请求末尾那一块的文字（回复、/usage 和压缩前后的估算同一种取法）：普通记忆和往事都没有时为 undefined；开关开着
   * 是记忆那一块，关着是关闭的说明（文件的内容是空的时为 undefined）
   */
  function memoryTail(
    texts: PromptTexts,
    settings: ConversationSettings,
    { memories, digest }: MemorySet,
  ): string | undefined {
    if (memories.length === 0 && digest === undefined) return undefined;
    if (!settings.memory) return texts.memoryOff || undefined;
    return memoryPrompt(texts, memories, digest);
  }

  /**
   * 这个会话此刻的全部普通记忆和往事；出错时记一行 warn（failedMsg，不记内容），为 undefined
   */
  async function readMemories(
    logFields: object,
    failedMsg: string,
  ): Promise<MemorySet | undefined> {
    try {
      const [memories, digest] = await Promise.all([store.memories(), store.memoryDigest()]);
      return { memories, digest };
    } catch (error) {
      logger.warn({ ...logFields, error: summarizeError(error) }, failedMsg);
      return undefined;
    }
  }

  /** 工具调用表写一行（回复 id 是 replyId）。写入出错只记日志，不影响工具调用 */
  function toolCallRecorder(replyId: string, logFields: object): RecordToolCall {
    return async (row) => {
      try {
        await store.recordToolCall({ replyId, ...row });
      } catch (error) {
        logger.error(
          { ...logFields, tool: row.tool, error: summarizeError(error) },
          'tool_call.record_failed',
        );
      }
    };
  }

  /**
   * 一次模型调用（回复、摘要或整理记忆），重试与超时相同。tracker 先建好，调用方随时能读它的统计；
   * stream() 才真正发出请求。调用结束时由调用方 record()，在模型调用表记一行。
   * 模型、重试次数、超时取这次调用开始时取到的设置（settings），整次调用都用它
   */
  function modelCall({
    settings,
    abortSignal,
    logFields,
    notify,
    kind,
    unsavedImages,
    limit,
  }: {
    /** 这次回复、摘要或整理记忆开始时取到的设置 */
    settings: ConversationSettings;
    /** 调用方的中止信号；请求被中止而它没有中止时，就是超时 */
    abortSignal?: AbortSignal;
    logFields: object;
    notify: (chunk: MessageChunk) => void;
    /** 模型调用表里区分用途的几列 */
    kind: Pick<ModelCall, 'purpose' | 'summaryReason' | 'replyId'>;
    /** 请求记录里不留数据的图片（只在这一次回复交给模型的图片，见 TransientImages 的 digests） */
    unsavedImages?: ReadonlySet<string>;
    /**
     * 整次调用的时限（整理记忆，ADR-0026）：signal 中止时请求跟着中止，按超时算（不是调用方中止）；
     * 那次请求在请求记录里的错误说明是 text
     */
    limit?: { signal: AbortSignal; text: string };
  }) {
    const {
      model,
      maxRetries,
      timeouts: { firstChunkMs, chunkMs },
    } = settings;
    /** 超时的说明：整次的时限到了；或者看超时那次请求有没有输出过，区分首段超时与段间超时 */
    const timeoutText = (hadOutput: boolean) =>
      limit?.signal.aborted
        ? limit.text
        : `等待模型输出超时：${
            hadOutput
              ? `两段输出之间超过 ${chunkMs / 1000} 秒`
              : `${firstChunkMs / 1000} 秒内没有收到第一段输出`
          }`;
    const createdAt = Date.now();
    // 第一次请求发出（第一次 stream()）的时间；拒收图片后的重试不改它。
    // 没来得及发出请求就出错时，按建立这次调用的时间算
    let startedAt: number | undefined;
    // 超时由这个控制器中止 streamText；与调用方的中止分开，结束时据此区分
    const timeoutController = new AbortController();
    const signal = AbortSignal.any([
      ...(abortSignal ? [abortSignal] : []),
      timeoutController.signal,
      ...(limit ? [limit.signal] : []),
    ]);
    const tracker = trackAttempts({
      logger,
      logFields,
      maxRetries,
      abortSignal,
      firstChunkMs,
      onFirstChunkTimeout: () => timeoutController.abort(),
      notify,
      // 请求记录：每次请求带上会话、用途、回复（没有会话 id 时不带，provider 的 fetch 不记）
      request:
        conversationId === undefined
          ? undefined
          : {
              conversationId,
              purpose: kind.purpose,
              replyId: kind.replyId,
              timeoutText,
              ...(unsavedImages ? { unsavedImages } : {}),
            },
    });
    // 本次回复工具结果里的图片被拒收时换成占位重试；套在 tracker 外层，重试的请求照常计数。
    // 被接住的那次失败 SDK 看不到，tracker 也不算进请求失败，之后的重试序号与 SDK 一致
    const imageFallback = toolImageFallback((urls, error) => {
      tracker.discountFailure();
      logger.warn(
        { ...logFields, replaced: urls.length, urls, error: summarizeError(error) },
        'reply.tool_image_fallback',
      );
    });
    // 通过 Files API 发送图片（见 file-refs.ts）：排在两层拒收兜底和 tracker 之间，文件 id 失效的 400 在拒收兜底之前
    // 接住、用数据重发；重发的请求照常计数，被接住的那次失败不算（同拒收后的重发）
    const fileRefs =
      settings.fileUploads &&
      fileRefsMiddleware({
        uploads: settings.fileUploads,
        onExpired: (ids, error) => {
          tracker.discountFailure();
          logger.warn(
            { ...logFields, fileIds: ids.length, error: summarizeError(error) },
            'reply.file_refs_expired',
          );
        },
      });
    return {
      tracker,
      timeoutText,
      /** 这次调用里被拒收、换成占位的工具图片的地址；回复写入历史时记进 metadata */
      unreadableToolImages: imageFallback.unreadable,
      /**
       * 发出请求。loop 是装了工具时的工具与多步设置；不给时与没有工具时一样，只有一步。headers 是这次调用附加的
       * 请求头（session id 换出来的，见 SessionHeaders），每一步、每次重试都带；不给时不附加
       */
      stream: (
        system: string,
        messages: ModelMessage[],
        loop?: ToolLoop,
        headers?: Readonly<Record<string, string>>,
      ) => {
        startedAt ??= Date.now();
        return streamText({
          // SDK 的每次请求（含两类重试、多步的每一步）都重新调用 doStream，中间件能逐次观察。
          // 排在前面的中间件在外层
          model: wrapLanguageModel({
            model,
            middleware: [
              imageFallback.middleware,
              ...(fileRefs ? [fileRefs] : []),
              tracker.middleware,
            ],
          }),
          instructions: system,
          messages,
          maxRetries,
          streamRetries: maxRetries,
          timeout: { firstChunkMs, chunkMs },
          abortSignal: signal,
          ...(headers ? { headers: { ...headers } } : {}),
          // 错误经 stream 交给调用方；不传时 SDK 默认把整个错误对象打到 stderr。
          // 不返回 { retry: true }，不额外请求重试
          onError: () => {},
          ...loop,
        });
      },

      /**
       * 调用结束：在模型调用表记一行。正常结束（completed、empty）才记结束原因与用量（各步之和），
       * 失败才记错误；步数取发出过请求的步数，工具调用次数由调用方给（摘要为 0）。
       * 写入出错（如退出时数据库已关闭）只记日志，从不抛出
       */
      async record({
        outcome,
        finishReason,
        usage,
        error,
        toolCalls = 0,
      }: {
        outcome: ModelCall['outcome'];
        finishReason?: string;
        usage?: LanguageModelUsage;
        error?: unknown;
        toolCalls?: number;
      }): Promise<void> {
        const endedAt = Date.now();
        const start = startedAt ?? createdAt;
        const firstOutputAt = tracker.firstOutputAt();
        const finished = outcome === 'completed' || outcome === 'empty';
        const row: ModelCall = {
          ...kind,
          model: model.modelId,
          startedAt: new Date(start).toISOString(),
          durationMs: endedAt - start,
          firstOutputMs: firstOutputAt === undefined ? undefined : firstOutputAt - start,
          attempts: tracker.stats.attempts,
          outcome,
          ...(finished ? { finishReason, ...(usage && toCallTokens(usage)) } : {}),
          ...(outcome === 'failed' ? { error: errorKind(error) } : {}),
          steps: tracker.steps(),
          toolCalls,
        };
        try {
          await store.recordCall(row);
        } catch (writeError) {
          logger.error(
            { ...logFields, purpose: kind.purpose, error: summarizeError(writeError) },
            'model_call.record_failed',
          );
        }
      },
    };
  }

  /**
   * 切段时写摘要之前整理一次记忆（ADR-0026）。请求的前缀和这次摘要请求相同（system、prefix 是这一段的历史、
   * 工具定义是这次发给模型的全部 tools），末尾依次是记忆那一块（同回复的，带着往事；普通记忆和往事都没有时不带）
   * 和整理的指令
   * （prompts/memory-curate.md，范围同摘要）。toolChoice 是 auto；只执行 allowed 里的工具（ctx.purpose 是
   * curate，replyId 是这次整理的 id，没有触发者），调别的以错误结束、不执行、不记工具调用表。最多 3 步（第 3 步
   * 调的工具照常执行，之后不再请求），整次最多 2 分钟，重试、首段和段间超时同摘要。什么都不写进历史；模型调用表
   * 记一行（用途 curate）。
   * 成功时给出整理之后的记忆和改了几条（前后各取一次，按编号比；整理动不了往事，不算它），记一行
   * memory_curate.end；失败（取记忆出错、
   * 请求出错、超时）时记一行 memory_curate.failed，为 undefined，摘要照常；被中止时以中止的错误抛出（摘要也不做）。
   * 已经做了的记忆改动不撤回。请求带被总结的那一段的 session id（同摘要，见 SessionHeaders），这几行日志也带上它
   */
  async function curate({
    reason,
    settings,
    sessionId,
    tools: curateTools,
    allowed,
    texts,
    system,
    prefix,
    scope,
    title,
    abortSignal,
  }: {
    reason: 'idle' | 'compress' | 'manual';
    settings: ConversationSettings;
    /** 被总结的那一段的 session id */
    sessionId: string;
    /** 这次发给模型的全部工具（和摘要请求的相同） */
    tools: readonly InstalledTool[];
    /** 允许执行的工具名 */
    allowed: ReadonlySet<string>;
    texts: PromptTexts;
    system: string;
    /** 这一段的历史换成的发给模型的消息（和摘要请求共用一份） */
    prefix: () => Promise<ModelMessage[]>;
    scope: SummaryScope;
    /** 这一段的会话名称，交给工具（ctx.conversation.title） */
    title: string | undefined;
    abortSignal: AbortSignal;
  }): Promise<{ memories: MemorySet; changes: MemoryChanges } | undefined> {
    const replyId = generateId();
    const startedAt = Date.now();
    const logFields = {
      conversationId,
      replyId,
      modelId: settings.model.modelId,
      purpose: 'curate',
      reason,
      sessionId,
    };
    // 这次调用附加的请求头：开始时换一次，每一步、每次重试都用它
    const headers = settings.sessionHeaders?.(sessionId);
    const failed = (error: unknown) =>
      logger.warn(
        {
          ...logFields,
          durationMs: Date.now() - startedAt,
          errorType: errorKind(error),
          error: summarizeError(error),
        },
        'memory_curate.failed',
      );
    let before: MemorySet;
    try {
      const [memories, digest] = await Promise.all([store.memories(), store.memoryDigest()]);
      before = { memories, digest };
    } catch (error) {
      failed(error);
      return undefined;
    }
    // 整次的时限：到时中止请求和执行中的工具，按超时算
    const deadline = new AbortController();
    const deadlineText = `整理记忆超过 ${curateLimitMs / 1000} 秒的时限`;
    const timer = setTimeout(() => deadline.abort(), curateLimitMs);
    // 工具结果里只在这一次请求交给模型的图片（记忆工具没有，照回复的接法备着），结束时放掉
    const transient = createTransientImages();
    const call = modelCall({
      settings,
      abortSignal,
      logFields,
      notify: () => {},
      kind: { purpose: 'curate', summaryReason: reason, replyId },
      unsavedImages: transient.digests,
      limit: { signal: deadline.signal, text: deadlineText },
    });
    const record = toolCallRecorder(replyId, logFields);
    const toolCalls = watchToolCalls({ logger, logFields, record });
    // 当前是第几步（从 0 数），工具执行时记进日志和工具调用表
    let step = 0;
    let usage: LanguageModelUsage;
    let finishReason: string;
    let outcome: ModelCall['outcome'];
    try {
      const result = call.stream(
        system,
        [
          ...(await prefix()),
          ...(before.memories.length > 0 || before.digest
            ? [
                {
                  role: 'user' as const,
                  content: memoryPrompt(texts, before.memories, before.digest),
                },
              ]
            : []),
          { role: 'user', content: curateInstruction(texts, scope) },
        ],
        {
          tools: toToolSet(
            curateTools,
            (tool, input, { toolCallId, abortSignal: toolAbort }) => {
              const name = tool.definition.name;
              if (!allowed.has(name)) {
                logger.warn(
                  { ...logFields, tool: name, toolCallId, step: step + 1 },
                  'memory_curate.tool_refused',
                );
                return Promise.reject(new ToolError(curateRefused));
              }
              return runTool(tool, input, {
                toolCallId,
                abortSignal: toolAbort,
                timeoutMs: settings.timeouts.toolMs,
                step: step + 1,
                conversation: { id: conversationId, title },
                replyId,
                triggers: [],
                logger,
                logFields,
                record,
                files: fileStore,
                transient,
                purpose: 'curate',
              }).then(captionToolImages);
            },
            fileStore,
            transient,
          ),
          toolChoice: 'auto',
          stopWhen: isStepCount(curateMaxSteps),
          prepareStep: ({ stepNumber }) => {
            step = stepNumber;
            return undefined;
          },
        },
        headers,
      );
      // 出错、超时、中止都以流中的段告知（同摘要）
      let failure: { error: unknown } | undefined;
      for await (const part of result.stream.pipeThrough(toolCalls.stream)) {
        if (part.type === 'error') failure ??= { error: part.error };
        if (part.type === 'abort') {
          failure ??= {
            error: abortSignal.aborted
              ? new DOMException('整理记忆被中止', 'AbortError')
              : new DOMException(
                  deadline.signal.aborted ? deadlineText : '等待模型输出超时',
                  'TimeoutError',
                ),
          };
        }
      }
      if (failure) throw failure.error;
      const [total, steps] = await Promise.all([result.totalUsage, result.steps]);
      finishReason = await result.finishReason;
      usage = combineSteps(
        total,
        steps.map((done) => done.usage),
      );
      // 什么都没说、也没调工具时算 empty（和回复、摘要一样，调用本身正常结束了）
      outcome = steps.some((done) => done.text.trim() !== '' || done.toolCalls.length > 0)
        ? 'completed'
        : 'empty';
    } catch (error) {
      if (abortSignal.aborted) {
        await call.record({ outcome: 'aborted', toolCalls: toolCalls.count() });
        logger.info({ ...logFields, durationMs: Date.now() - startedAt }, 'memory_curate.aborted');
        throw error;
      }
      await call.record({ outcome: 'failed', error, toolCalls: toolCalls.count() });
      failed(error);
      return undefined;
    } finally {
      clearTimeout(timer);
      transient.release();
    }
    await call.record({ outcome, finishReason, usage, toolCalls: toolCalls.count() });
    const summary = {
      ...logFields,
      ...call.tracker.stats,
      steps: call.tracker.steps(),
      toolCalls: toolCalls.count(),
      durationMs: Date.now() - startedAt,
      usage: toUsage(usage),
    };
    let after: MemorySet;
    try {
      const [memories, digest] = await Promise.all([store.memories(), store.memoryDigest()]);
      after = { memories, digest };
    } catch (error) {
      // 整理做完了，只是数不出改了几条：照常写摘要（摘要那边再取一次记忆）
      logger.info({ ...summary, error: summarizeError(error) }, 'memory_curate.end');
      return undefined;
    }
    const changes = memoryChanges(before.memories, after.memories);
    logger.info({ ...summary, ...changes }, 'memory_curate.end');
    return { memories: after, changes };
  }

  // 摘要请求沿用这一段的前缀：与回复相同的 system 与消息，末尾追加一条不包标签的指令。
  // 写摘要之前先整理一次记忆（ADR-0026，见 curate）；摘要请求在摘要指令前面带上整理之后的记忆
  const summarize: Summarize = async ({
    reason,
    segment,
    history,
    scope,
    maxChars,
    abortSignal,
    started,
  }) => {
    // 这次摘要用的设置：开始时（第一个 await 之前）取一份，期间再改也不影响这一次。
    // summary.* 日志里的模型 id 跟着这一份（见 Summarize 的 started）。整理记忆也用这一份
    const settings = current();
    const summaryTools = toolsFor(settings);
    started({ modelId: settings.model.modelId });
    // 排版说明同样在开始时取一份：同一时刻的摘要与回复，system 相同
    const format = replyFormat?.();
    // 图片的描述的开关同样在开始时看一次（见 ConversationOptions 的 captions）
    const captioner = describing() ? captions : undefined;
    // 一次摘要读一次提示词，system、摘要指令、整理的指令来自同一份。读到有错时直接抛出：
    // 切段那边按摘要失败处理；还没有发出请求，不记模型调用
    const texts = await prompts.load();
    const logFields = {
      conversationId,
      modelId: settings.model.modelId,
      purpose: 'summary',
      reason,
      sessionId: segment.sessionId,
    };
    // 摘要请求附加的请求头：带被总结的那一段的 session id（沿用那一段的前缀），再发的那次（见下）也用它
    const headers = settings.sessionHeaders?.(segment.sessionId);
    const system = systemPrompt(texts, segment, systemOptions(settings, format, captioner));
    // 开着图片的描述时：图全部给描述（摘要没有触发的消息），还没写好的最多等 30 秒；整理和摘要的请求共用这一份。
    // 等的时候被中止：不整理、不发摘要请求
    let view: ImageView | undefined;
    if (captioner) {
      const viewed = await imageViewOf({
        captioner,
        history,
        triggers: [],
        settings,
        logFields,
        abortSignal,
      });
      if (viewed === 'aborted') {
        abortSignal.throwIfAborted();
        throw new DOMException('摘要被中止', 'AbortError');
      }
      view = viewed.view;
      if (viewed.waited)
        logger.info({ ...logFields, ...waitFields(viewed) }, 'summary.caption_wait');
    }
    // 这一段的历史换成发给模型的消息：整理和摘要的请求共用一份（前缀相同）
    let prefixMessages: Promise<ModelMessage[]> | undefined;
    const prefix = () => (prefixMessages ??= toModelMessages(history, logFields, settings, view));

    // 整理记忆（ADR-0026）：会话有 id、记忆开着、允许的工具这次发给模型时
    const allowed = curateToolsOf(settings, summaryTools);
    const curated =
      allowed.size > 0
        ? await curate({
            reason,
            settings,
            sessionId: segment.sessionId,
            tools: summaryTools,
            allowed,
            texts,
            system,
            prefix,
            scope,
            title: segment.conversationTitle,
            abortSignal,
          })
        : undefined;
    // 整理完以后被中止了：不发摘要请求
    abortSignal.throwIfAborted();
    // 摘要请求带的记忆：此刻的（整理之后取；整理做了时就是它结束时取的那一份），连同往事。开关关着、会话没有 id
    // 时不带
    const memories =
      settings.memory && conversationId !== undefined
        ? (curated?.memories ?? (await readMemories(logFields, 'summary.memory_failed')))
        : undefined;
    const withMemory =
      memories !== undefined && (memories.memories.length > 0 || memories.digest !== undefined);

    const call = modelCall({
      settings,
      abortSignal,
      logFields,
      notify: () => {},
      kind: { purpose: 'summary', summaryReason: reason },
    });
    const messages: ModelMessage[] = [
      ...(await prefix()),
      ...(withMemory
        ? [
            {
              role: 'user' as const,
              content: memoryPrompt(texts, memories.memories, memories.digest),
            },
          ]
        : []),
      { role: 'user', content: summaryInstruction(texts, scope, maxChars, withMemory) },
    ];
    // 装了工具时带上同样的工具定义（去掉这次设置里不给的，和回复取法相同），历史里的工具调用也有对应的定义。
    // 执行函数一律拒绝，SDK 默认只走 1 步，调了工具这一步也就结束了
    const tools =
      summaryTools.length > 0
        ? toToolSet(
            summaryTools,
            () => Promise.reject(new ToolError('摘要请求不执行工具')),
            fileStore,
          )
        : undefined;
    const names = new Set(summaryTools.map((tool) => tool.definition.name));
    /** 发一次摘要请求并读完；出错、超时、中止时抛出 */
    const request = async (toolChoice: 'auto' | 'none') => {
      const result = call.stream(
        system,
        messages,
        tools ? { tools, toolChoice } : undefined,
        headers,
      );
      // 流式重试时 result.text 只含成功那次的文本；出错、超时、中止都以流中的段告知
      let failure: { error: unknown } | undefined;
      for await (const part of result.stream) {
        if (part.type === 'error') failure ??= { error: part.error };
        if (part.type === 'abort') {
          failure ??= {
            error: abortSignal.aborted
              ? new DOMException('摘要被中止', 'AbortError')
              : new DOMException('等待模型输出超时', 'TimeoutError'),
          };
        }
      }
      if (failure) throw failure.error;
      const [total, steps, text, finishReason] = await Promise.all([
        result.totalUsage,
        result.steps,
        result.text,
        result.finishReason,
      ]);
      const toolCalls = steps.flatMap((step) => step.toolCalls);
      return {
        total,
        stepUsages: steps.map((step) => step.usage),
        text,
        finishReason,
        toolCalls,
        endedWithTools: finishReason === 'tool-calls' || toolCalls.length > 0,
      };
    };
    let text: string;
    let usage: LanguageModelUsage;
    let finishReason: string;
    try {
      // toolChoice 用 auto（和回复相同），不用 none：DeepSeek 见到 tool_choice 为 none 时当作没有工具来拼提示，
      // 工具定义（拼在 system 后面）和之前各轮的思考都不拼进去，前缀从 system 结束处起就和回复、整理记忆的
      // 请求不一样了，只命中 system 那一截
      const first = await request('auto');
      let last = first;
      let total = first.total;
      let stepUsages = first.stepUsages;
      if (first.endedWithTools) {
        // 她在摘要里调了工具：这次的文字不当摘要（可能是空的，也可能是半截话），用 none 原样再发一次，用它
        // 的结果（吃不到缓存，但结果正确）。两次算一次摘要：请求数、用量是两次之和，请求记录两次都记
        logger.warn(
          {
            ...logFields,
            finishReason: first.finishReason,
            tools: first.toolCalls.map((toolCall) =>
              names.has(toolCall.toolName) ? toolCall.toolName : '?',
            ),
          },
          'summary.tool_call_retry',
        );
        abortSignal.throwIfAborted();
        // 再发的那次从第 1 步数（模型调用表里摘要仍是 1 步）；请求记录里的尝试序号接着数
        call.tracker.restart();
        last = await request('none');
        total = addUsage(first.total, last.total);
        stepUsages = [...first.stepUsages, ...last.stepUsages];
      }
      // none 时她又调了工具（不该发生）：SDK 把它当作出错（ToolChoiceViolationError，流里的 error 段），上面照
      // 摘要失败抛出；只报了 tool-calls、没有工具调用的，照摘要为空处理
      text = last.endedWithTools ? '' : last.text;
      finishReason = last.finishReason;
      // 与回复相同：缓存数、推理数按各步判断服务端报没报
      usage = combineSteps(total, stepUsages);
    } catch (error) {
      // 关闭会话时的中止不算失败，与 summary.aborted 的判断一致
      await call.record(
        abortSignal.aborted ? { outcome: 'aborted' } : { outcome: 'failed', error },
      );
      throw error;
    }
    // 摘要为空由切段那边按失败处理；这次调用本身正常结束了
    await call.record({ outcome: text.trim() ? 'completed' : 'empty', finishReason, usage });
    return {
      text,
      usage: toUsage(usage),
      stats: call.tracker.stats,
      ...(curated ? { memory: curated.changes } : {}),
    };
  };

  /**
   * 这次整理记忆允许执行的工具（ADR-0026）：会话有 id、记忆开着时，设置里的 curateTools 和这次发给模型的工具
   * 的交集；别的情况是空的（不整理）
   */
  function curateToolsOf(
    settings: ConversationSettings,
    sent: readonly InstalledTool[],
  ): ReadonlySet<string> {
    if (conversationId === undefined || !settings.memory || settings.curateTools.length === 0) {
      return new Set();
    }
    const wanted = new Set(settings.curateTools);
    return new Set(sent.map((tool) => tool.definition.name).filter((name) => wanted.has(name)));
  }

  const segmenter = createSegmenter({
    store,
    logger,
    // 模型 id 取记日志那一刻的设置（给了设置来源时可能换过模型）；摘要开始以后换成摘要实际用的
    logFields: () => ({ conversationId, modelId: current().model.modelId }),
    // 分段的四项用到时现取
    options: () => current().segments,
    summarize,
    isReplying: () => replying,
    checkOnCreate: checkIdleOnCreate,
  });

  /** 此刻的压缩阈值（分段设置里的 compressTokens）；设置来源抛错时为 undefined，不让压缩、清空因此失败 */
  function thresholdNow(): number | undefined {
    try {
      return current().segments.compressTokens;
    } catch {
      return undefined;
    }
  }

  /**
   * 手动压缩、清空成功以后上下文的大小（见 context-size.ts）。segment 是被压缩、被清空的那一段（之前的
   * 样子），history 是它在界线之前的消息。
   * - 之前：history 里最近一条带 contextTokens 的助手消息的值（那次回复最后一步的输入）；没有时为 undefined。
   * - 之前的字数对准那次回复最后一步的请求：这一段的 system、history 里那条助手消息之前的消息（照回复时的
   *   呈现，工具结果照历史的规矩截短）、那条助手消息里最后一个 step-start 之前的部分（前几步的思考、工具调用、
   *   工具结果；循环里模型看到的是全文，工具结果用存下的原文、不截短）、请求末尾的记忆、工具定义。
   * - 之后的字数是下一次回复的前缀：当前段（压缩、清空之后的新段）的 system、请求末尾的记忆、工具定义；
   *   新的一段还没有消息，历史不算。
   * 记忆照此刻的开关和记忆（同回复的取法），工具定义照此刻的设置，两边都一样。之前的字数是 0 时为 undefined；
   * 出错时记一行 warn（context.estimate_failed，不记内容），为 undefined
   */
  async function contextOf(
    command: 'compact' | 'clear',
    segment: StoredSegment,
    history: readonly Message[],
  ): Promise<ContextSize | undefined> {
    const index = history.findLastIndex(
      (message) =>
        message.role === 'assistant' && typeof message.metadata?.contextTokens === 'number',
    );
    if (index === -1) return undefined;
    const before = history[index]!.metadata!.contextTokens!;
    const logFields = { conversationId, command };
    try {
      const settings = current();
      const format = replyFormat?.();
      const captioner = describing() ? captions : undefined;
      const texts = await prompts.load();
      const tail = (await memoryMessages(texts, settings, logFields, 'context.memory_failed')).map(
        (message) => (typeof message.content === 'string' ? message.content : ''),
      );
      const tools = await toolSpecs(toolsFor(settings));
      const beforeChars = lastStepChars({
        system: systemPrompt(texts, segment, systemOptions(settings, format, captioner)),
        history,
        index,
        tail,
        tools,
        settings,
        logFields,
        view: captioner ? await storedView(captioner, history) : undefined,
      });
      const afterChars = requestChars({
        system: systemPrompt(
          texts,
          await store.currentSegment(),
          systemOptions(settings, format, captioner),
        ),
        history: [],
        tail,
        tools,
      });
      const after = estimateTokens({ beforeTokens: before, beforeChars, afterChars });
      return after === undefined ? undefined : { before, after };
    } catch (error) {
      logger.warn({ ...logFields, error: summarizeError(error) }, 'context.estimate_failed');
      return undefined;
    }
  }

  /**
   * history[index]（一条带 contextTokens 的助手消息，「那次回复」）最后一步的请求有多少字（见 requestChars）：
   * system、那条之前的消息（照回复时的呈现，工具结果照历史的规矩截短）、那条里最后一个 step-start 之前的部分
   * （前几步的思考、工具调用、工具结果；循环里模型看到的是全文，用存下的原文、不截短）、请求末尾的那几段、
   * 工具定义。压缩前的字数（contextOf）和 /usage 的比例（contextUsage）都用它。
   * 给了 view（开着图片的描述时，只有存着的描述）：那条之前的消息里的图照它换成描述再数（那次回复里给原图的认不出，
   * 也按描述数）；那条自己前几步的工具结果是那次回复里的，给的是原图，不换
   */
  function lastStepChars({
    system,
    history,
    index,
    tail,
    tools,
    settings,
    logFields,
    view,
  }: {
    system: string;
    history: readonly Message[];
    index: number;
    tail: readonly string[];
    tools: readonly ToolSpec[];
    settings: ConversationSettings;
    logFields: object;
    view: ImageView | undefined;
  }): number {
    const reply = history[index]!;
    // 那次回复自己前几步的内容：最后一个 step-start 之前的部分（单步的回复没有）
    const lastStep = reply.parts.findLastIndex((part) => part.type === 'step-start');
    const earlierSteps: Message = { ...reply, parts: reply.parts.slice(0, Math.max(lastStep, 0)) };
    return requestChars({
      system,
      history: [
        ...history.slice(0, index).map((message) => {
          if (!view) return presented(message, logFields, settings);
          return describeImages(presented(describeReply(message, view), logFields, settings), view);
        }),
        earlierSteps,
      ],
      tail,
      tools,
    });
  }

  /**
   * 现在的上下文占了多少（见 ContextUsage）：此刻的设置、提示词、记忆、工具清单，存储里此刻的当前段。只读，
   * 不写任何东西、不请求模型；任何一步出错都抛出
   */
  async function contextUsage(): Promise<ContextUsage> {
    const settings = current();
    const format = replyFormat?.();
    const captioner = describing() ? captions : undefined;
    const texts = await prompts.load();
    const segment = await store.currentSegment();
    const history = await store.list({ from: segment.startSeq });
    // 记忆的取法同回复：会话没有 id 时没有
    const memories: MemorySet =
      conversationId === undefined
        ? { memories: [] }
        : {
            memories: await store.memories(),
            digest: await store.memoryDigest(),
          };
    const logFields = { conversationId, purpose: 'usage' };
    // 请求末尾那一段：开关开着是记忆那一块，关着是关闭的说明（都只在有记忆、往事时有）
    const tailText = memoryTail(texts, settings, memories);
    const memoryText = settings.memory ? tailText : undefined;
    const offText = settings.memory ? undefined : tailText;
    const tail = [tailText ?? ''].filter((text) => text !== '');
    const common = {
      ...(settings.memory ? { memories: memories.memories.length } : {}),
      ...(history.length > 0 ? { lastMessageAt: history.at(-1)!.metadata?.createdAt } : {}),
      idleMs: settings.segments.idleMs,
    };
    const userCount = (messages: readonly Message[]) =>
      messages.filter((message) => message.role === 'user').length;
    const noReply: ContextUsage = { kind: 'no-reply', ...common, newMessages: userCount(history) };

    const index = history.findLastIndex(
      (message) =>
        message.role === 'assistant' && typeof message.metadata?.contextTokens === 'number',
    );
    if (index === -1) return noReply;
    const reply = history[index]!;
    const tools = await toolSpecs(toolsFor(settings));
    const system = systemPrompt(texts, segment, systemOptions(settings, format, captioner));
    // 开着图片的描述时：图按此刻存着的描述数字数（下一次回复里，触发的消息以外的图都是描述）
    const view = captioner ? await storedView(captioner, history) : undefined;
    const beforeChars = lastStepChars({
      system,
      history,
      index,
      tail,
      tools,
      settings,
      logFields,
      view,
    });
    if (!(beforeChars > 0)) return noReply;
    const ratio = reply.metadata!.contextTokens! / beforeChars;

    // 下一次回复的前缀里各部分的字数：当前段的全部消息照回复时的呈现
    const { persona, summary } = systemParts(
      texts,
      segment,
      systemOptions(settings, format, captioner),
    );
    const split = history.map((message) => {
      if (!view) return messageCharsByKind(presented(message, logFields, settings));
      return messageCharsByKind(
        describeImages(presented(describeReply(message, view), logFields, settings), view),
      );
    });
    const chars = {
      persona: persona.length,
      builtin: system.length - persona.length - (summary?.length ?? 0) + (offText?.length ?? 0),
      summary: summary?.length ?? 0,
      tools: tools.reduce((total, tool) => total + toolSpecChars(tool), 0),
      memory: memoryText?.length ?? 0,
      dialogue: split.reduce((total, part) => total + part.dialogue, 0),
      toolCalls: split.reduce((total, part) => total + part.toolCalls, 0),
    };
    const parts: ContextParts = {};
    let total = 0;
    for (const [name, count] of Object.entries(chars) as Array<[keyof typeof chars, number]>) {
      if (count <= 0) continue;
      parts[name] = Math.round(count * ratio);
      total += parts[name];
    }
    return {
      kind: 'estimated',
      parts,
      total,
      threshold: settings.segments.compressTokens,
      ...common,
      messages: history.length,
      toolCalls: history.reduce(
        (count, message) => count + message.parts.filter((part) => isToolUIPart(part)).length,
        0,
      ),
      repliedAt: reply.metadata!.createdAt,
      newMessages: userCount(history.slice(index + 1)),
    };
  }

  /**
   * 回复了某条消息时记下被回复的图（ReplyTarget 的 images）。只在开着图片的描述、被回复的不是助手自己的消息、不是
   * 外部回复、记了平台消息 id 时：先在这个会话里找存下的那条（相册只取被回复的那一张，见 findRepliedImages）；找不到
   * 时由平台现取（download），存进文件存储。别的情况不记；出错时记一行 warn，不记，消息照常写
   */
  async function repliedImages(
    target: Omit<ReplyTarget, 'images'>,
    download: (() => Promise<AppendFile[]>) | undefined,
  ): Promise<ReplyImage[]> {
    const id = target.platformMessageId;
    if (!describing() || target.assistant || target.external || id === undefined) return [];
    try {
      const found = await findRepliedImages(store, id);
      if (found) return found;
      if (!download) return [];
      const images: ReplyImage[] = [];
      for (const file of await download()) {
        if (!('url' in file)) assertImage(file);
        const url = 'url' in file ? file.url : await fileStore.save(file);
        const emoji = stickerEmoji(file);
        images.push({ url, ...(emoji === undefined ? {} : { sticker: emoji ? { emoji } : {} }) });
      }
      logger.info({ conversationId, images: images.length }, 'replied.downloaded');
      return images;
    } catch (error) {
      logger.warn({ conversationId, error: summarizeError(error) }, 'replied.failed');
      return [];
    }
  }

  /**
   * 一条用户消息。先存文件，再写消息：消息里的地址总能找到文件。已经存好的直接用它的地址。回复了某条消息时记下
   * 被回复的图（见 repliedImages）
   */
  async function userMessage({
    author,
    text,
    files = [],
    createdAt,
    platformMessageId,
    forward,
    replyTo,
    downloadReplied,
  }: AppendInput): Promise<Message> {
    // 只收图片：文件存储也收别的类型，用户消息里的文件照旧只能是图片（不是时报错，说明同文件存储）
    const urls = await Promise.all(
      files.map((file) => {
        if ('url' in file) return file.url;
        assertImage(file);
        return fileStore.save(file);
      }),
    );
    // 平台标明的贴纸：按地址记下，连同贴纸自带的 emoji
    const stickers = files.flatMap((file, index): StickerMark[] => {
      const emoji = stickerEmoji(file);
      return emoji === undefined ? [] : [{ url: urls[index]!, ...(emoji ? { emoji } : {}) }];
    });
    // 相册：每张图来自哪一条平台消息
    const albumImages = files.flatMap((file, index): AlbumImage[] =>
      typeof file.platformMessageId === 'string'
        ? [{ url: urls[index]!, platformMessageId: file.platformMessageId }]
        : [],
    );
    const replyImages = replyTo && (await repliedImages(replyTo, downloadReplied));
    return {
      id: generateId(),
      role: 'user',
      metadata: {
        author: tidyUsername(author),
        createdAt: createdAt ?? new Date().toISOString(),
        ...(platformMessageId === undefined ? {} : { platformMessageId }),
        ...(forward === undefined ? {} : { forward: tidyUsername({ ...forward }) }),
        ...(replyTo === undefined
          ? {}
          : {
              replyTo: {
                ...tidyUsername(tidyReplyTarget(replyTo)),
                ...(replyImages && replyImages.length > 0 ? { images: replyImages } : {}),
              },
            }),
        ...(stickers.length > 0 ? { stickers } : {}),
        ...(albumImages.length > 0 ? { albumImages } : {}),
      },
      parts: [
        // 有图片时文字可以省略；只有文字时照旧（空文字也写一个 text part）
        ...(text || files.length === 0 ? [{ type: 'text' as const, text: text ?? '' }] : []),
        ...files.map((file, index) => ({
          type: 'file' as const,
          mediaType: file.mediaType,
          url: urls[index]!,
        })),
      ],
    };
  }

  /** 一条事件：按用户消息存，没有发言人与平台消息 id，只有一个文字段 */
  function eventMessage({ event, text, createdAt }: EventInput): Message {
    return {
      id: generateId(),
      role: 'user',
      metadata: {
        event:
          event.type === 'plugin'
            ? { type: 'plugin', plugin: event.plugin }
            : {
                type: event.type,
                taskId: event.taskId,
                ...(event.ref === undefined ? {} : { ref: event.ref }),
              },
        createdAt: createdAt ?? new Date().toISOString(),
      },
      parts: [{ type: 'text', text }],
    };
  }

  return {
    async append(input) {
      const message = 'event' in input ? eventMessage(input) : await userMessage(input);
      // 写入前看是否已经空闲太久：定时器没赶上、或上次空闲切段失败时，在这里补做，
      // 这条消息归入新段。消息带着平台的发送时间时，按它与上一条的间隔判断：
      // 离线期间积压的消息彼此只隔几秒，不应因为「距今」很久而切段
      const { createdAt } = input;
      await segmenter.checkIdle(createdAt === undefined ? undefined : Date.parse(createdAt));
      await store.add(message);
      segmenter.wrote();
      // 消息里的图、记下的被回复的图放进描述的队列，不等
      if (captions) {
        const images = [...replyImagesOf(message), ...captionImagesOf(message)];
        if (images.length > 0) captions.request(images, captionTarget);
      }
      return message;
    },

    reply({ abortSignal, triggers = [], discard, prepare }: ReplyOptions = {}) {
      if (replying) throw new Error('上一个回复还没结束');
      // 这次回复用的设置：在这里同步地取一份（建重试计数器之前），这次回复从头到尾用它，
      // 期间再改也不影响这一次
      const settings = current();
      // 这次回复发给模型的工具：同样在这里定下，这次回复从头到尾都是它们（期间设置再变也不影响）。回复前问到的
      // 要求（prepare）还会从里面去掉几个，之后不再变
      let replyTools = toolsFor(settings);
      // 回复的排版说明同样在这里取一份，这次回复从头到尾用它
      const format = replyFormat?.();
      // 图片的描述的开关同样在这里看一次（见 ConversationOptions 的 captions）
      const captioner = describing() ? captions : undefined;
      replying = true;

      // 回复 id 也是写入历史的助手消息 id，日志与历史可以对上
      const replyId = generateId();
      const logFields = { conversationId, replyId, modelId: settings.model.modelId };
      // 交给工具的触发者：复制一份并冻结，这次回复的每个工具拿到的都是同一份，改不了，
      // 也不受调用方之后改动的影响
      const toolTriggers = frozenTriggers(triggers);
      // 回复在历史里的序号，开始时预留：生成期间记录进来的消息排在回复之后。
      // 回复失败或没有输出时不写入，这个序号空着
      let seq: number | undefined;
      // 这次回复所在的段，回复完成后据此决定是否压缩
      let segment: StoredSegment | undefined;
      const startedAt = Date.now();

      let writeNotice: (chunk: MessageChunk) => void = () => {};
      // 工具结果里只在这一次回复交给模型的图片的数据：只在内存里，回复结束时放掉
      const transient = createTransientImages();
      const call = modelCall({
        settings,
        abortSignal,
        logFields,
        notify: (chunk) => writeNotice(chunk),
        kind: { purpose: 'reply', replyId },
        unsavedImages: transient.digests,
      });
      const { tracker } = call;
      // 拒收图片后的重试换掉的图片，按消息 id；没有重试过时为 undefined
      let fallback: Map<string, string[]> | undefined;
      // 这次回复的总用量（各步之和，见 combineSteps），记进模型调用表；metadata 里的 usage 由它换算
      let totalUsage: LanguageModelUsage | undefined;
      // 每一步的用量（finish-step 段带着，含原始用量），合计时据此判断服务端报没报缓存数与推理数
      const stepUsages: LanguageModelUsage[] = [];
      // 最后一步的输入 token（finish-step 段带着这一步的用量）：压缩按它判断，
      // 各步之和会把同一段上下文重复计算（ADR-0004）
      let lastStepInput: number | undefined;
      // 发请求之前就被中止了（等切段时、回复前问的时候、等描述时）：一个请求都没发
      let abortedWaiting = false;
      // 拼请求之前等描述（开着图片的描述、有还没写好的图时）：等了几张、多久、结果，记进 reply.end
      let captionWait: ViewedImages['waited'];

      // onEnd 的 outcome 判断不了是否出错：外层流没声明 outcome 时正常结束也是 unknown，
      // 内层在错误事件之后收到 finish 又会记成 completed。所以自己记下出过的错。
      // 同一个错误会经过这里两次，第二次是 SDK 按 errorText 重建的 Error，只留第一次的。
      // 流式重试成功时 SDK 不向下游发 error 部分，这里不会被误置
      let failure: { error: unknown } | undefined;
      const describeError = (error: unknown) => {
        failure ??= { error };
        return error instanceof Error ? error.message : String(error);
      };
      // 工具的错误（执行出错、超时、参数不合结构、不存在的工具）也经过 UI 流的 onError，
      // 用来生成工具段的 errorText。它们以错误结果交给模型、循环继续，不算回复失败：
      // watchToolCalls 已把它们换成 ToolError，message 就是模型看到的说明
      const describeStreamError = (error: unknown) =>
        error instanceof ToolError ? error.message : describeError(error);
      /** 工具调用表写一行。写入出错只记日志，不影响工具调用与回复 */
      const recordToolCall = toolCallRecorder(replyId, logFields);
      // 工具调用：数次数，不合规的调用记日志与工具调用表，工具的错误换成 ToolError
      const toolCalls = watchToolCalls({ logger, logFields, record: recordToolCall });

      // SDK 超时（以及上面的首段计时）都以 abort 段结束回复流。用户没有中止却收到 abort，
      // 就是超时：换成 error 段，按失败处理（不写入，记 reply.failed）。
      // 是哪种超时看超时那次请求（当前这一步的最近一次请求）有没有输出过内容，
      // 由跟踪每次请求的中间件判断，不解析 SDK 的错误文字
      const timeoutAsFailure = () =>
        new TransformStream<MessageChunk, MessageChunk>({
          transform(chunk, controller) {
            if (chunk.type !== 'abort' || abortSignal?.aborted) {
              controller.enqueue(chunk);
              return;
            }
            const error = new DOMException(
              call.timeoutText(tracker.attemptHasOutput()),
              'TimeoutError',
            );
            controller.enqueue({ type: 'error', errorText: describeError(error) });
          },
        });

      // 完成的步：流里收到了 finish-step（工具已执行完、结果已在段里）、此前没有出错的步。
      // 出错的那一步也可能随后收到 finish-step（如模型违反 toolChoice），不算
      let finishedSteps = 0;
      const countFinishedSteps = () => {
        let errored = false;
        return new TransformStream<MessageChunk, MessageChunk>({
          transform(chunk, controller) {
            if (chunk.type === 'error') errored = true;
            if (chunk.type === 'finish-step' && !errored) finishedSteps++;
            controller.enqueue(chunk);
          },
        });
      };

      // 每段思考的起止时间，按出现的顺序，与回复里的 reasoning 段一一对应。流中途重新生成
      // （reset-step）时，作废那一步的思考连同它的段一起去掉
      const reasoningTimes: Array<{
        step: number;
        id: string;
        startedAt: number;
        endedAt?: number;
      }> = [];
      const timeReasoning = () => {
        let step = 0;
        return new TransformStream<MessageChunk, MessageChunk>({
          transform(chunk, controller) {
            if (chunk.type === 'start-step') step++;
            else if (chunk.type === 'reasoning-start') {
              reasoningTimes.push({ step, id: chunk.id, startedAt: Date.now() });
            } else if (chunk.type === 'reasoning-end') {
              const open = reasoningTimes.findLast(
                (time) => time.id === chunk.id && time.endedAt === undefined,
              );
              if (open) open.endedAt = Date.now();
            } else if (chunk.type === 'reset-step') {
              for (let i = reasoningTimes.length - 1; i >= 0; i--) {
                if (reasoningTimes[i]!.step === step) reasoningTimes.splice(i, 1);
              }
            }
            controller.enqueue(chunk);
          },
        });
      };

      // 正常完成、调用方说丢掉（见 ReplyOptions.discard）：不写入历史
      let discarded = false;
      /**
       * 记下最后一步的文字（每一步从 start-step 起重新记，流中途重新生成时作废这一步记下的），
       * 正常完成时（finish 段，之前没有出错）拿它问 discard；说丢掉时 finish 段的 metadata 带上
       * discarded。中止没有 finish 段，不问
       */
      const askDiscard = () => {
        let errored = false;
        let texts: string[] = [];
        let open = new Map<string, number>();
        return new TransformStream<MessageChunk, MessageChunk>({
          transform(chunk, controller) {
            if (chunk.type === 'error') errored = true;
            else if (chunk.type === 'start-step' || chunk.type === 'reset-step') {
              texts = [];
              open = new Map();
            } else if (chunk.type === 'text-start') {
              open.set(chunk.id, texts.push('') - 1);
            } else if (chunk.type === 'text-delta') {
              const index = open.get(chunk.id);
              if (index !== undefined) texts[index] += chunk.delta;
            } else if (chunk.type === 'finish' && discard && !errored) {
              const text = texts.join('\n');
              let drop = false;
              if (text.trim() !== '') {
                try {
                  drop = discard(text);
                } catch (error) {
                  logger.error(
                    { ...logFields, error: summarizeError(error) },
                    'reply.discard_failed',
                  );
                }
              }
              if (drop) {
                discarded = true;
                controller.enqueue({
                  ...chunk,
                  messageMetadata: { ...chunk.messageMetadata, discarded: true },
                } as MessageChunk);
                return;
              }
            }
            controller.enqueue(chunk);
          },
        });
      };

      /**
       * 正常完成、写入历史的回复记下最后一步的输入（metadata 的 contextTokens，清空时拿它当清空前的大小）；
       * 服务端没报时不记
       */
      const contextTokens = (): Partial<MessageMetadata> =>
        lastStepInput === undefined ? {} : { contextTokens: lastStepInput };

      /** 写入的回复正常结束后，按最后一步的输入看是否要在后台压缩 */
      function checkCompress() {
        if (segment && seq !== undefined) {
          segmenter.replied({ segment, seq, inputTokens: lastStepInput });
        }
      }

      /**
       * 写入历史：工具段收尾（见 settleToolParts），停在 streaming 状态的文字、推理段改为 done，
       * 空的文字段（一步只调了工具、没说话时会有）与末尾没有内容的 step-start 去掉；
       * metadata 合并 extra。这次回复里被拒收的工具图片记进 unreadableFiles，以后的请求都用占位
       * （只在这一次回复的图片以后不再发出，不记）。
       * 序号用回复开始时预留的
       */
      async function save(message: Message, extra: Partial<MessageMetadata> = {}) {
        const unreadable = call.unreadableToolImages().filter((key) => !isTransientImageKey(key));
        const parts = settleToolParts(message.parts).flatMap((part): Message['parts'] => {
          if (part.type === 'text' && part.text === '') return [];
          return (part.type === 'text' || part.type === 'reasoning') && part.state === 'streaming'
            ? [{ ...part, state: 'done' }]
            : [part];
        });
        while (parts.at(-1)?.type === 'step-start') parts.pop();
        // 写入的 reasoning 段是出现过的前几段（出错时只写完成的步）：时长取同样的前几段
        const reasoning = parts.filter((part) => part.type === 'reasoning').length;
        const reasoningMs = Array.from({ length: reasoning }, (_, i) => {
          const time = reasoningTimes[i];
          return time?.endedAt === undefined ? null : time.endedAt - time.startedAt;
        });
        await store.add(
          {
            ...message,
            parts,
            metadata: {
              createdAt: new Date().toISOString(),
              ...message.metadata,
              ...extra,
              ...(unreadable.length > 0 ? { unreadableFiles: unreadable } : {}),
              ...(reasoning > 0 ? { reasoningMs } : {}),
            },
          },
          seq,
        );
      }

      /**
       * 这次回复有工具时（装上的去掉设置里不给的，见 toolsFor）一次 streamText 调用的多步循环（没有工具时
       * 为 undefined）。每次调用（含拒收图片后的
       * 重试）各用一份，从第 1 步数起。每一步开始前看是否已到上限：这一步是第 maxSteps 步，
       * 或回复开始已超过 replyMs，这一步就是收尾步
       */
      const toolLoop = (toolLimit: string, title: string | undefined): ToolLoop | undefined => {
        if (replyTools.length === 0) return undefined;
        // 当前是第几步（从 0 数），工具执行时记进日志
        let step = 0;
        let finalStep = false;
        return {
          tools: toToolSet(
            replyTools,
            (tool, input, { toolCallId, abortSignal }) =>
              runTool(tool, input, {
                toolCallId,
                abortSignal,
                timeoutMs: settings.timeouts.toolMs,
                step: step + 1,
                conversation: { id: conversationId, title },
                replyId,
                triggers: toolTriggers,
                logger,
                logFields,
                record: recordToolCall,
                files: fileStore,
                transient,
                purpose: 'reply',
              }).then(captionToolImages),
            fileStore,
            transient,
          ),
          // 收尾步之后不再有下一步；其余时候模型不再调工具，循环自然结束
          stopWhen: () => finalStep,
          prepareStep: ({ stepNumber, messages }) => {
            step = stepNumber;
            const reason =
              stepNumber + 1 >= settings.maxSteps
                ? 'steps'
                : Date.now() - startedAt >= settings.timeouts.replyMs
                  ? 'time'
                  : undefined;
            if (!reason) return undefined;
            finalStep = true;
            logger.info({ ...logFields, reason, step: stepNumber + 1 }, 'reply.limit');
            // 工具定义照旧发出，只是这一步不许调用（SDK 只在 none 时不执行工具，所以不用 auto）。DeepSeek 见到
            // tool_choice 为 none 时当作没有工具来拼提示（工具定义、之前各轮的思考都不拼进去），这一步只命中
            // system 那一截；这一步几乎碰不到，不为它改。
            // 收尾提示不包标签，只加在这次请求的末尾，不写进历史
            return {
              toolChoice: 'none',
              messages: [...messages, { role: 'user', content: toolLimit }],
            };
          },
        };
      };

      /**
       * 回复前问一次（ReplyOptions.prepare）：去掉要求去掉的工具（只认这一次清单里有的），返回末尾另加的几块（各一条
       * user 消息）。抛错、给的不是要求的样子时当作没有要求，记一行日志（不记内容）。已经中止时不问；问的时候中止了
       * 不等它，这一次照没有要求走（随后以中止结束）
       */
      async function prepared(): Promise<ModelMessage[]> {
        if (!prepare || abortSignal?.aborted) return [];
        let result: ReplyPreparation | undefined;
        try {
          const asked = prepare({
            tools: replyTools.map((tool) => tool.definition.name),
            ...(abortSignal ? { abortSignal } : {}),
          });
          result = await (abortSignal ? untilAborted(asked, abortSignal) : asked);
        } catch (error) {
          logger.warn({ ...logFields, error: summarizeError(error) }, 'reply.prepare_failed');
          return [];
        }
        const removed = new Set(result?.removeTools ?? []);
        if (removed.size > 0) {
          replyTools = replyTools.filter((tool) => !removed.has(tool.definition.name));
        }
        return (result?.tail ?? [])
          .filter((text) => typeof text === 'string' && text !== '')
          .map((text): ModelMessage => ({ role: 'user', content: text }));
      }

      /**
       * 拒收图片后的重试没有失败：把换掉的图片标记写进那些消息，之后的请求都用占位。
       * 以存储里的最新版本为基础（生成期间可能被编辑过），只加标记。出错只记日志
       */
      async function markUnreadable(): Promise<{ markedUnreadable?: number }> {
        if (!fallback) return {};
        try {
          let marked = 0;
          for (const [id, urls] of fallback) {
            // 先读、改、再写回。现在不会和别处（如编辑）互相盖掉，是因为读和写之间没有 I/O：node:sqlite
            // 是同步的，只有一个进程写库。换成真正异步的存储时，要在存储上加一个原子的「按 id 改一条消息」
            const latest = await store.get(id);
            if (!latest) continue;
            await store.update(withUnreadable(latest, urls));
            marked++;
          }
          return { markedUnreadable: marked };
        } catch (error) {
          logger.error({ ...logFields, error: summarizeError(error) }, 'reply.mark_failed');
          return {};
        }
      }

      // 外层 createUIMessageStream 让 reply() 能同步返回流（历史要异步读），
      // 并把任何抛出的错误（读历史失败、连接中途断开）都转成 error chunk
      return createUIMessageStream<Message>({
        generateId: () => replyId,
        execute: async ({ writer }) => {
          writeNotice = (chunk) => writer.write(chunk);
          // 正在空闲切段、手动压缩或清空时先等它们结束，读到的才是之后的当前段
          // （自动压缩不等，见 settled）。等的时候被中止：马上以中止结束，不等摘要做完、不发请求，
          // 不写进历史；没发出请求，不记模型调用
          const abortBeforeRequest = () => {
            abortedWaiting = true;
            writer.write({
              type: 'start',
              messageId: replyId,
              messageMetadata: { createdAt: new Date().toISOString() },
            });
            writer.write({ type: 'abort' });
          };
          if (!(await segmenter.settled(abortSignal))) {
            abortBeforeRequest();
            return;
          }
          // 读一次提示词：这次的重试（SDK 内部的两类）与拒收图片后的恢复都用这一份，
          // 期间文件再变也不影响。读到有错时抛出，按失败处理
          const texts = await prompts.load();
          const currentSegment = await store.currentSegment();
          segment = currentSegment;
          // 这次回复附加的请求头：带读历史时的当前段的 session id，每一步、每次重试、拒收图片后重发的那次都用它
          const headers = settings.sessionHeaders?.(currentSegment.sessionId);
          seq = await store.reserve();
          // 只看当前段里预留号之前的消息：模型看到的正是排在回复之前的那些
          const history = await store.list({ from: currentSegment.startSeq, before: seq });
          const system = systemPrompt(
            texts,
            currentSegment,
            systemOptions(settings, format, captioner),
          );
          // 记忆（ADR-0019）：读历史的这一刻取一次，作为一条消息放在这次请求的最末尾（历史的后面）。
          // 这次回复的每一步、每次重试（SDK 的两类、拒收图片后的那次）都用这一份，内容和位置都不变：
          // 之后各步的助手消息和工具结果由 SDK 接在它后面，收尾步的提示加在整个请求的最末尾，
          // 所以前一步请求的消息总是后一步的前缀。不写进历史，不出现在给前端的流里
          const memory = await memoryMessages(texts, settings, logFields);
          // 回复前问到的要求（ADR-0030）：去掉几个工具，记忆后面另加几块。同记忆那一块，这一次从头到尾不变
          const tail = await prepared();
          // 开着图片的描述时，历史里的图怎么给（见 caption-view.ts）：触发的消息和它们回复的那条给原图，别的换成描述，
          // 还没写好的最多等 30 秒。这一次（每一步、每次重试、拒收后的重发）从头到尾用这一份
          let view: ImageView | undefined;
          if (captioner && !abortSignal?.aborted) {
            const viewed = await imageViewOf({
              captioner,
              history,
              triggers: toolTriggers,
              settings,
              logFields,
              abortSignal,
            });
            if (viewed !== 'aborted') {
              view = viewed.view;
              captionWait = viewed.waited;
            }
          }
          // 问的时候、等描述的时候被中止：同等切段时被中止，不发请求（预留的序号空着）
          if (abortSignal?.aborted) {
            abortBeforeRequest();
            return;
          }
          const loop = () => toolLoop(texts.toolLimit, currentSegment.conversationTitle);
          // 这一次以原图发出去的历史里的图（开着图片的描述时），按消息 id：拒收时只有它们可疑
          const sent = new Map<string, string[]>();
          const first = call.stream(
            system,
            [
              ...(await toModelMessages(history, logFields, settings, view, sent)),
              ...memory,
              ...tail,
            ],
            loop(),
            headers,
          ).stream;
          // 还没有输出就被拒收：可能是新来的图片模型读不了，换成占位重试一次（同一段、同一个序号）。
          // 开着图片的描述时，可疑的是这一次真的以原图发出去的图（不管在最后一条助手消息前后）
          const stream = withFallback(first, async (error) => {
            if (!isRejectedRequest(error)) return undefined;
            const suspects = await suspectImages(
              history,
              async (url) => (await fileStore.read(url)) !== undefined,
              view ? sent : undefined,
            );
            if (suspects.size === 0) return undefined;
            const urls = [...suspects.values()].flat();
            logger.warn(
              { ...logFields, replaced: urls.length, urls, error: summarizeError(error) },
              'reply.image_fallback',
            );
            fallback = suspects;
            tracker.restart();
            const marked = history.map((message) => {
              const replaced = suspects.get(message.id);
              return replaced ? withUnreadable(message, replaced) : message;
            });
            return call.stream(
              system,
              [...(await toModelMessages(marked, logFields, settings, view)), ...memory, ...tail],
              loop(),
              headers,
            ).stream;
          });
          let createdAt: string | undefined;
          writer.merge(
            toUIMessageStream<ToolSet, Message>({
              stream: stream.pipeThrough(toolCalls.stream),
              // start 段附上时间，finish 段附上用量（合并进回复的 metadata）。
              // 中止没有 finish 段；失败的回复不写入历史。finish 段也要带 createdAt（类型要求），值不变
              messageMetadata: ({ part }) => {
                if (part.type === 'start') {
                  createdAt = new Date().toISOString();
                  return { createdAt };
                }
                if (part.type === 'finish-step') {
                  lastStepInput = part.usage.inputTokens;
                  stepUsages.push(part.usage);
                }
                if (part.type === 'finish') {
                  createdAt ??= new Date().toISOString();
                  totalUsage = combineSteps(part.totalUsage, stepUsages);
                  const usage = toUsage(totalUsage);
                  return usage ? { createdAt, usage } : { createdAt };
                }
                return undefined;
              },
              onError: describeStreamError,
            })
              .pipeThrough(tracker.markStreamRetries())
              .pipeThrough(timeoutAsFailure())
              .pipeThrough(countFinishedSteps())
              .pipeThrough(timeReasoning())
              .pipeThrough(askDiscard()),
          );
        },
        onError: describeError,
        onEnd: async ({ responseMessage, isAborted, isCancelled, finishReason }) => {
          const outcome = replyOutcome({
            failed: failure !== undefined,
            isAborted,
            isCancelled,
            message: responseMessage,
          });
          try {
            const summary = {
              ...logFields,
              // 这次回复所用的那一段的 session id；读到当前段之前就结束了（等切段时被中止等）时没有
              ...(segment ? { sessionId: segment.sessionId } : {}),
              durationMs: Date.now() - startedAt,
              ...tracker.stats,
              steps: tracker.steps(),
              toolCalls: toolCalls.count(),
              ...(fallback ? { imageFallback: true } : {}),
              ...(call.unreadableToolImages().length > 0 ? { toolImageFallback: true } : {}),
              ...(captionWait ? waitFields({ waited: captionWait }) : {}),
            };
            // 先记模型调用：之后写历史出错也不影响这一行。没有发出请求时不记：提示词文件有误、
            // 发请求之前就被中止
            if (!(failure?.error instanceof PromptFileError) && !abortedWaiting) {
              await call.record({
                outcome,
                finishReason,
                usage: totalUsage,
                error: failure?.error,
                toolCalls: toolCalls.count(),
              });
            }
            if (outcome === 'failed') {
              // 已完成的步写入历史并标记 failed：群里已经看到的话、工具已经产生的副作用，
              // 模型以后应该知道。失败那一步自己的输出不写；一步都没完成时不写入，序号空着。
              // 失败没有用量（失败那一步可能也带来了 finish 段的用量）
              const done = {
                ...responseMessage,
                parts: firstSteps(responseMessage.parts, finishedSteps),
              };
              const saved = finishedSteps > 0 && (hasText(done) || hasToolCalls(done));
              if (saved) {
                const metadata: MessageMetadata = {
                  createdAt: new Date().toISOString(),
                  ...done.metadata,
                  failed: true,
                };
                delete metadata.usage;
                await save({ ...done, metadata });
              }
              // 写入的步用的是换成占位后被接受的请求：标记照写，否则这些图片落到这条回复之前，
              // 不再算可疑，之后的请求会一直带着它们被拒
              const marked = saved ? await markUnreadable() : {};
              logger.error(
                { ...summary, saved, ...marked, error: summarizeError(failure?.error) },
                'reply.failed',
              );
            } else if (outcome === 'aborted') {
              // 半截回复写入历史并标记 aborted；一个字都没输出、也没执行过工具时不写入。
              // 执行中的工具可能已经产生副作用，以「工具调用未完成」结束后照样写入
              const saved = hasText(responseMessage) || hasToolCalls(responseMessage);
              if (saved) await save(responseMessage, { aborted: true });
              const marked = saved ? await markUnreadable() : {};
              logger.info({ ...summary, outcome: 'aborted', saved, ...marked }, 'reply.end');
            } else if (outcome === 'cancelled') {
              logger.info({ ...summary, outcome: 'cancelled' }, 'reply.end');
            } else if (outcome === 'empty') {
              // 正常结束却没有任何文字：执行过工具时照样写入（副作用已经发生）；
              // 否则与一字未出就被中止一样不写入，序号空着
              const saved = hasToolCalls(responseMessage);
              if (saved) {
                await save(responseMessage, contextTokens());
                checkCompress();
              }
              logger.warn(
                {
                  ...summary,
                  outcome: 'empty',
                  saved,
                  finishReason,
                  usage: responseMessage.metadata?.usage,
                  ...(await markUnreadable()),
                },
                'reply.end',
              );
            } else if (discarded) {
              // 调用方说丢掉：不写入，序号空着。拒收图片的标记照写（这次请求换成占位后被接受了，
              // 否则这些图片一直算可疑）；按最后一步的输入看要不要压缩（看到的上下文和写入的一样大）
              logger.info(
                {
                  ...summary,
                  outcome: 'completed',
                  discarded: true,
                  finishReason,
                  usage: responseMessage.metadata?.usage,
                  ...(await markUnreadable()),
                },
                'reply.end',
              );
              checkCompress();
            } else {
              await save(responseMessage, contextTokens());
              logger.info(
                {
                  ...summary,
                  outcome: 'completed',
                  finishReason,
                  usage: responseMessage.metadata?.usage,
                  ...(await markUnreadable()),
                },
                'reply.end',
              );
              checkCompress();
            }
          } finally {
            replying = false;
            // 只在这一次回复交给模型的图片：回复结束（完成、出错、中止）就放掉数据
            transient.release();
            // 回复期间跳过了空闲检查，从现在起重新计时
            segmenter.wrote();
          }
        },
      });
    },

    compact(options) {
      // 阈值取调用那一刻的；切段器同步地取界线（这一刻的最后一条消息），这之前不 await
      const threshold = thresholdNow();
      return segmenter.compact(options).then(async (done): Promise<CompactOutcome> => {
        if (done.result !== 'compacted') return { result: done.result };
        const context = await contextOf('compact', done.segment, done.history);
        // 摘要的 token：输出减去思考（服务端报了思考时）
        const { output, reasoning } = done.usage ?? {};
        const summaryTokens =
          output === undefined ? undefined : Math.max(0, output - (reasoning ?? 0));
        return {
          result: 'compacted',
          messages: done.history.length,
          ...(summaryTokens === undefined ? {} : { summaryTokens }),
          ...(context === undefined ? {} : { context }),
          ...(threshold === undefined ? {} : { threshold }),
          ...(done.memory === undefined ? {} : { memory: done.memory }),
        };
      });
    },

    clear(options) {
      // 同压缩：阈值取调用那一刻的，界线由切段器同步地取
      const threshold = thresholdNow();
      return segmenter.clear(options).then(async (done): Promise<ClearOutcome> => {
        if (done.result !== 'cleared') return { result: done.result };
        const context = await contextOf('clear', done.segment, done.history);
        return {
          result: 'cleared',
          messages: done.history.length,
          ...(context === undefined ? {} : { context }),
          ...(threshold === undefined ? {} : { threshold }),
        };
      });
    },

    messages: () => store.list(),

    contextUsage,

    close: () => segmenter.close(),
  };
}

/** 拼请求之前等描述的日志字段：等了几张、多久（毫秒）、结果（settled 都有了结果，timeout 到了 30 秒） */
function waitFields({ waited }: Pick<ViewedImages, 'waited'>): object {
  return waited
    ? { captionWaitImages: waited.images, captionWaitMs: waited.ms, captionWait: waited.result }
    : {};
}

/** 整理记忆（ADR-0026）：整次最多多久（毫秒）、最多几步 */
const curateLimitMs = 120_000;
const curateMaxSteps = 3;

/** 一个会话此刻的记忆：普通的（按新增的先后）和往事（没有时为 undefined） */
type MemorySet = { memories: Memory[]; digest?: Memory };

/** 整理记忆的请求里调了不许执行的工具时，交给模型的错误说明 */
const curateRefused = '此请求仅可调用记忆工具';

/**
 * 整理前后的记忆比出改了几条（按编号）：after 里新的是新增，before 里有、after 里没了的是删除，两边都有、
 * 内容或改动的时间变了的是更新
 */
function memoryChanges(before: readonly Memory[], after: readonly Memory[]): MemoryChanges {
  const old = new Map(before.map((memory) => [memory.ref, memory]));
  const kept = new Set<string>();
  let added = 0;
  let updated = 0;
  for (const memory of after) {
    const previous = old.get(memory.ref);
    if (!previous) {
      added++;
      continue;
    }
    kept.add(memory.ref);
    if (previous.content !== memory.content || previous.updatedAt !== memory.updatedAt) updated++;
  }
  return { added, updated, deleted: before.length - kept.size };
}

/** 回复的结果：reply.end（或 reply.failed）与模型调用表都按它 */
function replyOutcome({
  failed,
  isAborted,
  isCancelled,
  message,
}: {
  failed: boolean;
  isAborted: boolean;
  isCancelled?: boolean;
  message: Message;
}): ModelCall['outcome'] {
  if (failed) return 'failed';
  if (isAborted) return 'aborted';
  if (isCancelled) return 'cancelled';
  return hasText(message) ? 'completed' : 'empty';
}

function hasText(message: Message): boolean {
  return message.parts.some((part) => part.type === 'text' && part.text.trim() !== '');
}

/** 平台标明是贴纸时它自带的 emoji（去掉首尾空白，没有时是空字符串）；不是贴纸时为 undefined */
function stickerEmoji(file: AppendFile): string | undefined {
  if (!file.sticker) return undefined;
  return typeof file.sticker.emoji === 'string' ? file.sticker.emoji.trim() : '';
}

/** 被回复消息的内容最多存多少个字（按码点数），超出的截短、末尾加「…」 */
const replyTextMaxChars = 100;

/**
 * 存之前整理被回复的消息：内容里的空白（换行等）压成一个空格、去掉首尾空白，超过 replyTextMaxChars
 * 个字时截到这么多个字、末尾加「…」；整理完是空的就去掉这一项。各平台因此是同一个规矩
 */
function tidyReplyTarget(target: Omit<ReplyTarget, 'images'>): ReplyTarget {
  const { text, ...rest }: ReplyTarget = target;
  // 被回复的图由核心记下（见 repliedImages），调用方给的不用
  delete rest.images;
  const tidy = text?.replace(/\s+/g, ' ').trim();
  if (!tidy) return { ...rest };
  const chars = Array.from(tidy);
  return {
    ...rest,
    text:
      chars.length > replyTextMaxChars ? `${chars.slice(0, replyTextMaxChars).join('')}…` : tidy,
  };
}

/**
 * 存之前整理用户名（发言人、转发的来源、被回复者的 username）：去掉首尾空白；是空的、不是字符串、有换行等
 * 控制字符的去掉这一项。各平台因此是同一个规矩。没有这一项时原样返回
 */
function tidyUsername<T extends { username?: string }>(value: T): T {
  if (!Object.hasOwn(value, 'username')) return value;
  const { username, ...rest } = value;
  const tidy = typeof username === 'string' ? username.trim() : '';
  return (tidy && !/[\p{Cc}\u2028\u2029]/u.test(tidy) ? { ...rest, username: tidy } : rest) as T;
}

/** 触发者的副本，数组、每一项、每一项的发言人都冻结 */
function frozenTriggers(triggers: readonly Trigger[]): readonly Trigger[] {
  return Object.freeze(
    triggers.map(({ author, ...rest }) =>
      Object.freeze({ ...rest, author: Object.freeze({ ...author }) }),
    ),
  );
}

/** 前 count 步的段：每一步从一个 step-start 开始，切在第 count + 1 个 step-start 之前 */
function firstSteps(parts: Message['parts'], count: number): Message['parts'] {
  let starts = 0;
  const end = parts.findIndex((part) => part.type === 'step-start' && ++starts > count);
  return end === -1 ? parts : parts.slice(0, end);
}

/** 等 promise；中止信号先到时以 undefined 结束（不等它，它后来的结果、出错都不管） */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => resolve(undefined);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}
