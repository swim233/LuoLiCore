import type { ConversationEvent, StoredMessage } from '../../core/index.js';
import { messageText } from '../parts.js';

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
  /** 文字（见 messageText），去掉了首尾空白，不是空的 */
  text: string;
};

/**
 * 一条存下的消息在检索表里的样子；不进表（system 消息、移出了上下文的、文字是空的）时为 undefined。
 * 回复、转发的来源只看别人的消息；被回复的消息的摘录不收（那是别的消息的字）
 */
export function rowOf(conversationId: string, entry: StoredMessage): HistoryRow | undefined {
  const { seq, createdAt, message } = entry;
  if (message.role !== 'user' && message.role !== 'assistant') return undefined;
  if (message.metadata?.dismissed) return undefined;
  const text = messageText(message).trim();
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
