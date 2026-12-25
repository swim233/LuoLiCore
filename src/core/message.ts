import type { InferUIMessageChunk, UIMessage } from 'ai';

export type Author = {
  /** 平台提供的不变的用户 id；没有时（如 CLI）只能按名字区分 */
  id?: string;
  /** 发言人当时的显示名 */
  name: string;
  /**
   * 发言人当时的用户名，平台有时才有（Telegram 记成带 @ 的）。核心只当它是数据，原样写进送模型的
   * `<message>` 标签（username），不加、不去 @。存的时候去掉首尾空白，是空的、有换行等控制字符的不存
   */
  username?: string;
};

/**
 * 触发一次回复的一条消息（触发者）：发言人、核心的消息 id，平台上有 id 时还有平台消息 id。
 * 工具据此知道是谁让它做的（ADR-0006、ADR-0010）
 */
export type Trigger = {
  readonly author: Readonly<Author>;
  readonly messageId: string;
  readonly platformMessageId?: string;
  /** 这一条是转发来的：里面的字不是发的人自己写的 */
  readonly forwarded?: true;
};

/**
 * 事件（ADR-0010、ADR-0014、ADR-0030）：洛璃服务写进会话的一条不是人说的消息，按用户消息存。
 * task：任务到点；task-missed：服务停着时错过了；monitor：监听任务查到了新的东西；
 * monitor-failed：监听任务连续很久查不到。taskId 是任务的 id（Task.id）；ref 是任务的编号（Task.ref，
 * 6 位小写十六进制，不带 `#`，ADR-0019），换成随机编号以后写的事件才有，以前写的只有 taskId。
 * plugin：插件经 ctx.sessions 写进来的（plugin 是插件名，正文开头也写明了）。
 * worker：她派出的 worker 转到后台以后做完了；worker-stopped：在后台做的被用户在面板上中止了；worker-voided：核心服务
 * 重启，没做完的作废了。送模型时三种的 type 都写 worker（正文第一行说得清）
 */
export type ConversationEvent =
  | {
      type: 'task' | 'task-missed' | 'monitor' | 'monitor-failed';
      taskId: number;
      ref?: string;
    }
  | { type: 'plugin'; plugin: string }
  | { type: 'worker' | 'worker-stopped' | 'worker-voided' };

/**
 * 转发的消息：原消息的来源（ADR-0020）。平台给的数据，核心不认识平台，只存下、写进送模型的
 * `<message>` 标签（forward_from、forward_type、forward_uid、forward_username、forward_time）
 */
export type ForwardOrigin = {
  /** 来源的名称：用户的显示名、群名或频道名 */
  name: string;
  /** 来源的种类：用户、群、频道 */
  type: 'user' | 'group' | 'channel';
  /** 来源是用户、平台给了不变的 id 时才有（对方隐藏了身份时没有），含义同 Author.id */
  uid?: string;
  /** 来源的用户名（有时没有，群、频道也可能有），写法和存法同 Author.username */
  username?: string;
  /** 原消息发出的时间（ISO） */
  createdAt: string;
};

/**
 * 回复了某条消息：被回复的那一条（ADR-0020）。平台给的数据，核心只存下（内容整理过）、写进送模型的
 * `<message>` 标签（reply_to、reply_uid、reply_username、reply_time、reply_text、reply_external）
 */
export type ReplyTarget = {
  /**
   * 被回复者的名称：发言人的显示名，没有发言人时是群名、频道名；在别的聊天里时是来源的名称。
   * 被回复的是助手自己的消息时标签里写「你」，不用它
   */
  name: string;
  /** 被回复者不变的 id（有时没有），含义同 Author.id。被回复的是助手自己的消息时标签里不写 */
  uid?: string;
  /**
   * 被回复者的用户名（有时没有），写法和存法同 Author.username；标签里是 reply_username，被回复的是
   * 助手自己的消息时不写
   */
  username?: string;
  /** 被回复的是助手自己的消息 */
  assistant?: true;
  /** 被回复的消息发出的时间（ISO），平台给出时才有 */
  createdAt?: string;
  /**
   * 被回复的消息的内容：对方引用了其中一段时是那一段，否则是开头的一段。存的时候核心整理过：空白压成
   * 一个空格、去掉首尾空白，最多 100 个字（按码点数），截短的以「…」结尾；整理完是空的就没有
   */
  text?: string;
  /**
   * text 里没写出来的网址：藏在字底下的链接、按钮，照出现的先后（存的时候核心只留前 10 个）。写不写进 reply_text 由核心
   * 在拼请求时定，见 reply-links.ts。以前存的没有
   */
  links?: ReplyLink[];
  /** 被回复的消息在别的聊天里 */
  external?: true;
  /**
   * 被回复的消息在平台里的 id（如 Telegram 的 message_id），同一个聊天里的才有（别的聊天里的、外部回复没有），以前
   * 存的也没有。不写进标签：核心据此在当前段里认出被回复的那条（对上它的 platformMessageId，相册里每一张的也算，见
   * MessageMetadata 的 albumImages），开着图片的描述时那条里的图在这次回复里给原图（见 caption-view.ts）；被回复的那条
   * 移出了上下文时，据它去掉这里的内容（见 dismissed.ts）
   */
  platformMessageId?: string;
  /**
   * 被回复的那条里的图（相册只算被回复的那一张），核心存的时候记下（开着图片的描述时；助手自己的消息、外部回复、没有
   * platformMessageId 的不记）：先在这个会话里按 platformMessageId 找存下的那条，找不到时由平台现取（下载）。一张都
   * 没有时没有这一项。不写进标签：被回复的那条不在当前段里时，reply_text 里的图换成它们的描述（见 caption-view.ts）
   */
  images?: ReplyImage[];
};

/**
 * 被回复的消息里的一张图（ReplyTarget 的 images 的一项）：文件存储的地址；是贴纸时带 sticker，连同贴纸自带的 emoji
 * （有时才有）
 */
export type ReplyImage = { url: string; sticker?: { emoji?: string } };

/**
 * 被回复的消息里的一个链接或按钮（ReplyTarget 的 links 的一项）：text 是写成链接时方括号里的字，at 是它在内容（text）里
 * 占的那一截（UTF-16 下标，含头不含尾），写网址时整截换掉；不在内容里的（消息底下的按钮、字被截掉了的）没有 at
 */
export type ReplyLink = { text: string; url: string; at?: [start: number, end: number] };

// 看不见的字：空白、零宽字符等
const invisible = /^[\s\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/**
 * 只用文字写一个链接：「[文字](网址)」。网址里有空白时用尖括号包着，免得链接断开。字全是看不见的（别的 bot 拿零宽字符
 * 挂一个网址来显示预览图）时写「链接」，不然是一对空的方括号
 */
export function linkText(text: string, url: string): string {
  return `[${invisible.test(text) ? '链接' : text}](${/\s/.test(url) ? `<${url}>` : url})`;
}

/**
 * 把链接写进一段文字：有位置（at）的换在原处，没有的接在最后，空格隔开。links 照位置排好、互不重叠。write 是一个链接的
 * 写法，默认是 linkText
 */
export function withLinks(
  text: string,
  links: readonly ReplyLink[],
  write: (text: string, url: string) => string = linkText,
): string {
  let body = '';
  let from = 0;
  const rest: string[] = [];
  for (const link of links) {
    const written = write(link.text, link.url);
    if (!link.at) {
      rest.push(written);
      continue;
    }
    body += text.slice(from, link.at[0]) + written;
    from = link.at[1];
  }
  body += text.slice(from);
  return [...(body === '' ? [] : [body]), ...rest].join(' ');
}

/**
 * 平台写消息的文字时，图片所在的位置写它（Telegram 写被回复的消息的内容时，图片写成它）。核心据此把被回复的图的
 * 描述换到 reply_text 里图片的位置上（见 caption-view.ts 的 replyTextWith）
 */
export const imageMark = '[图片]';

/**
 * 只用文字写一张贴纸时的写法：「[贴纸 😂]」，没有 emoji 时「[贴纸]」。平台没有图可以交给模型的贴纸记成它，写被回复的
 * 消息的内容时也可以写它，核心照样把描述换到那里（见 caption-view.ts 的 replyTextWith）；会话列表的预览、检索历史消息
 * 里的贴纸同样
 */
export function stickerPlaceholder(emoji: string | undefined): string {
  return emoji ? `[贴纸 ${emoji}]` : '[贴纸]';
}

/** 发给模型时，读不了的图片（模型服务拒收过的，或者描述记成读不了的）换成这句 */
export const unreadableImage = '[图片无法读取]';

/** 发给模型时，文件存储里读不到的图片换成这句 */
export const missingImage = '[图片已丢失]';

/**
 * 几条平台消息合成的一条（Telegram 的相册）里的一张图：它的地址和它来自哪一条平台消息。被回复的是相册里的某一张时，
 * 核心据此认出是哪条消息、哪一张图（见 MessageMetadata 的 albumImages）
 */
export type AlbumImage = { url: string; platformMessageId: string };

/**
 * 记下消息时平台没拿到、过后可能补上的一张图（见 AppendInput 的 missing 和 fill.ts）：
 * - at：它是这条消息的第几张图（从 0 起，没拿到的也算在内）；
 * - placeholder：正文里替它写的占位，offset 是从哪里起（UTF-16 下标）；
 * - mark：图补上以后占位的地方写什么（图在正文里有自己的位置时，如「[图片]」）；没有时占位那一行去掉
 */
export type MissingImage = { at: number; placeholder: string; offset: number; mark?: string };

export type MessageMetadata = {
  /** 用户消息的发言人。事件没有 */
  author?: Author;
  /** 事件才有：它的类型与相关的任务。有它的用户消息是事件，送模型时包成 `<event>` */
  event?: ConversationEvent;
  /** ISO 时间。用户消息取平台上的发送时间（平台给出时），事件取服务给的时间 */
  createdAt: string;
  /** 平台里的消息 id（如 Telegram 的 message_id），编辑消息时靠它找到这条 */
  platformMessageId?: string;
  /** 在平台上被编辑过：最后一次编辑的时间（ISO） */
  editedAt?: string;
  /** 用户消息是转发的：原消息的来源。编辑不改它 */
  forward?: ForwardOrigin;
  /** 用户消息回复了某条消息：被回复的那一条。编辑不改它 */
  replyTo?: ReplyTarget;
  /**
   * 几条平台消息合成的一条（Telegram 的相册）：每张图来自哪一条（platformMessageId 只记第一条的），平台给了才有。
   * 别人回复相册里的某一张时，按它认出这条消息和那一张图（见 replied.ts）
   */
  albumImages?: AlbumImage[];
  /** 用户消息里还缺着的图，照 at 的先后。补上一张去掉一项；一直没补上的留着，不影响发给模型的 */
  missingImages?: MissingImage[];
  /**
   * 用户消息里过后补上的图（`luoli-file:` 地址）。补的时候后面可能已经有回复了，但那次没有发过它，所以模型服务拒收时
   * 它总是可疑的（见 suspectImages）
   */
  filledImages?: string[];
  /**
   * 相册全部各条的平台消息 id，按平台上的先后，平台给了才有。albumImages 里没有的几条（视频、下载失败的图）也在。只用来
   * 按 id 认出要移出上下文的是哪一条（见 dismissed.ts），不用来找被回复的图
   */
  albumMessageIds?: string[];
  /**
   * 助手的回复发到平台上的各条消息的 id（分开发的几条、文件、出错的提示），发完以后补记（见 Conversation.recordSent）；
   * 没有补记过的没有。用处同 albumMessageIds
   */
  sentMessageIds?: string[];
  /**
   * 这条消息在平台上删掉了的几条的 id（见 Conversation.recordDeleted）：一条普通的消息是它自己的，相册、助手的回复可能只删了
   * 其中几条
   */
  deletedMessageIds?: string[];
  /**
   * 移出了上下文：什么时候（ISO）、谁做的（显示名，平台有不变的 id 时连同 id）。有它的消息不再发给模型，别的消息回复它
   * 时也不带它的内容（见 dismissed.ts）。parts 和别的 metadata 都照旧。at 写在前面：在库里按字面找它
   */
  dismissed?: { at: string; by: Author };
  /**
   * 模型服务拒收过的图片（`luoli-file:` 地址）：用户消息里的图片，或助手消息里工具结果的图片。
   * 文件与 parts 不变，发给模型时换成「[图片无法读取]」
   */
  unreadableFiles?: string[];
  /**
   * 用户消息里哪几张图是贴纸（平台交给核心时标明的，如 Telegram 的贴纸），按 `luoli-file:` 地址，连同贴纸
   * 自带的 emoji（平台给了才有）。没有贴纸时不出现。写图片的描述时贴纸用贴纸的提示词（见 captions.ts）
   */
  stickers?: StickerMark[];
  /** 助手回复被中止，正文是中止前已输出的部分 */
  aborted?: true;
  /** 助手回复因出错中断，正文是出错前已完成的步（失败那一步自己的输出不在其中） */
  failed?: true;
  /** 正常完成的助手回复才有；只算最终成功的那次请求 */
  usage?: Usage;
  /**
   * 这次回复里的工具自己请求模型花的（各次报告之和，见 ToolContext 的 reportUsage；派出的 worker），和 usage 分开，
   * 不在它里面。正常完成、有工具报告过的助手回复才有。估算上下文、自动压缩只看回复自己的，不看它
   */
  toolUsage?: Usage;
  /**
   * 这次回复最后一步的输入 token（服务端报的），即回复结束时上下文有多大；自动压缩拿同一个数和阈值比
   * （ADR-0004）。正常完成、写入历史、服务端报了这个数的助手回复才有：出错、中止的回复没有，以前写入的
   * 消息也没有。清空上下文时拿最近一条的值当清空前的大小
   */
  contextTokens?: number;
  /**
   * 每段思考用了多少毫秒（从这段思考开始到结束），按 parts 里 reasoning 段的顺序一一对应；
   * 没有结束的（中止时还在想的那段）为 null。有思考的助手回复才有，以前写入的消息没有
   */
  reasoningMs?: Array<number | null>;
  /**
   * 只出现在回复流的 finish 段里，不会存进历史：这次回复正常完成，但调用方决定不写入
   * （ReplyOptions.discard 返回了 true），整条回复连同里面的工具调用都没有写入
   */
  discarded?: true;
};

/**
 * 消息里的一张贴纸（MessageMetadata 的 stickers 的一项）：它的地址，和贴纸自带的 emoji（平台给了才有）。
 * motion 是动态、视频贴纸的原文件（.tgs、.webm）的地址，这时 url 是它的静态缩略图；存到了才有。它只给界面播放，
 * 从不发给模型，也不写描述、不进检索
 */
export type StickerMark = { url: string; emoji?: string; motion?: string };

/** 一次回复的 token 用量。服务端没报的项为 undefined（报了 0 就是 0） */
export type Usage = {
  input?: number;
  output?: number;
  total?: number;
  /** 输入中命中缓存的部分 */
  cacheRead?: number;
  /** 输出中用于推理的部分。以前写入的消息没有这一项 */
  reasoning?: number;
};

/** 回复流中的数据段。都是 transient 的，不进入消息历史。 */
export type MessageData = {
  /**
   * 即将进行第 attempt 次重试（每类最多 maxRetries 次）。
   * request：请求失败后重发；stream：流中途出错后重新生成，失败那次已输出的内容作废
   */
  retry: { phase: 'request' | 'stream'; attempt: number; maxRetries: number; statusCode?: number };
  /** 换到了下一家模型来源，text 是给人看的一句话。流中途换的，随后还有一个 reset-step，同 retry */
  switch: { text: string };
};

export type Message = UIMessage<MessageMetadata, MessageData>;

type StandardChunk = InferUIMessageChunk<Message>;

/**
 * 回复出错的那一段。模型服务回了出错的状态码（400 到 599）时另带着它：errorText 里不一定写着，给推「回复结束」的一方用。
 * 界面协议里没有这一项
 */
export type ErrorChunk = Extract<StandardChunk, { type: 'error' }> & { statusCode?: number };

/** `reply()` 输出的 UI message stream 中的一段 */
export type MessageChunk = Exclude<StandardChunk, { type: 'error' }> | ErrorChunk;
