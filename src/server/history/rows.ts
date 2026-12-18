import type { ConversationEvent, Message, StoredMessage } from '../../core/index.js';

// 检索表的一行：一条消息算出来的样子（search.db，见 search-db.ts）。全从核心存下的消息算，不另存别的；
// 同一条消息什么时候算都得到同一行，对账靠这一点

/** 检索表里的一条消息 */
export type HistoryRow = {
  conversationId: string;
  messageId: string;
  seq: number;
  /** 消息自带的时间（StoredMessage.createdAt），毫秒；存下的时间读不出来时没有 */
  at?: number;
  /** user：别人的消息；assistant：她的回复；event：事件（metadata 有 event 的用户消息） */
  kind: 'user' | 'assistant' | 'event';
  /** 事件才有：事件的类型，插件事件连同插件名 */
  event?: { type: ConversationEvent['type']; plugin?: string };
  /** 别人的消息才有：发言人当时的显示名、uid（平台给了才有） */
  author?: { name: string; uid?: string };
  /** 别人的消息回复了某条消息：被回复者的名称、uid；被回复的是她自己的消息时带 assistant */
  replyTo?: { name: string; uid?: string; assistant?: true };
  /** 别人的消息是转发的：来源的名称 */
  forwardFrom?: string;
  /** 文字（见 textOf），去掉了首尾空白，不是空的 */
  text: string;
};

/**
 * 一条存下的消息在检索表里的样子；不进表（system 消息、文字是空的）时为 undefined。
 * 回复、转发的来源只看别人的消息；被回复的消息的摘录不收（那是别的消息的字）
 */
export function rowOf(conversationId: string, entry: StoredMessage): HistoryRow | undefined {
  const { seq, createdAt, message } = entry;
  if (message.role !== 'user' && message.role !== 'assistant') return undefined;
  const text = textOf(message);
  if (text === '') return undefined;
  const at = Date.parse(createdAt);
  const base = {
    conversationId,
    messageId: message.id,
    seq,
    ...(Number.isNaN(at) ? {} : { at }),
    text,
  };
  if (message.role === 'assistant') return { ...base, kind: 'assistant' };
  const metadata = message.metadata;
  const event = metadata?.event;
  if (event) {
    return {
      ...base,
      kind: 'event',
      event:
        event.type === 'plugin' ? { type: 'plugin', plugin: event.plugin } : { type: event.type },
    };
  }
  const author = metadata?.author;
  const replyTo = metadata?.replyTo;
  const forward = metadata?.forward;
  return {
    ...base,
    kind: 'user',
    ...(author ? { author: withUid({ name: author.name }, author.id) } : {}),
    ...(replyTo
      ? {
          replyTo: {
            ...withUid({ name: replyTo.name }, replyTo.uid),
            ...(replyTo.assistant ? { assistant: true as const } : {}),
          },
        }
      : {}),
    ...(forward ? { forwardFrom: forward.name } : {}),
  };
}

function withUid<T extends object>(value: T, uid: string | undefined): T & { uid?: string } {
  return uid === undefined ? value : { ...value, uid };
}

/**
 * 消息的文字，按 parts 的先后用换行连起来，去掉首尾空白：
 * - 别人的消息、事件：文字段照原文；图片写「[图片]」，贴纸（metadata.stickers 里标着的图）写「[贴纸 😂]」，没有
 *   emoji 时写「[贴纸]」（同 Telegram 前端给非静态贴纸写的占位）；别的文件写「[文件]」（现在用户消息里只有图片）。
 *   视频、语音、文件等 Telegram 已经在文字段里写成了占位，照原文收
 * - 她的回复：只收文字段。思考、工具调用和结果、工具结果里的图片、发出的文件都不收
 * 图片的描述不收；「图片无法读取」的标记不影响文字
 */
export function textOf(message: Message): string {
  const pieces: string[] = [];
  const stickers = message.metadata?.stickers;
  for (const part of message.parts) {
    if (part.type === 'text') pieces.push(part.text);
    else if (part.type === 'file' && message.role === 'user') {
      const sticker = stickers?.find(({ url }) => url === part.url);
      if (sticker) pieces.push(sticker.emoji ? `[贴纸 ${sticker.emoji}]` : '[贴纸]');
      else pieces.push(part.mediaType.startsWith('image/') ? '[图片]' : '[文件]');
    }
  }
  return pieces.join('\n').trim();
}
