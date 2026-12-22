import type { Message } from './message.js';
import type { ConversationStore } from './storage/types.js';

/**
 * 平台上编辑了一条消息：按平台消息 id 找到它，正文换成 text，图片等其他部分不变，
 * metadata 记下编辑时间。与 append 一样：有图片时空文字省略，没有图片时保留一个文字部分。
 * textWithoutImages 是存下的那条没有图片、text 又是空的时写的正文（平台不知道存下的那条有没有图，如 Telegram 的
 * 动态贴纸），默认为空。
 * 找不到时返回 undefined。
 * 改的是历史本身，之后的请求从这条起前缀变了（ADR-0004 接受的代价）
 */
export async function editMessage(
  store: ConversationStore,
  {
    platformMessageId,
    text,
    textWithoutImages = '',
    editedAt,
  }: { platformMessageId: string; text: string; textWithoutImages?: string; editedAt: string },
): Promise<Message | undefined> {
  // 先读、改、再写回。现在不会和别处（如给消息标「图片无法读取」）互相盖掉，是因为读和写之间没有 I/O：
  // node:sqlite 是同步的，只有一个进程写库。换成真正异步的存储时，要在存储上加一个原子的「按 id 改一条消息」
  const message = await store.findByPlatformMessageId(platformMessageId);
  if (!message) return undefined;
  const others = message.parts.filter((part) => part.type !== 'text');
  const body = text || (others.length === 0 ? textWithoutImages : '');
  const edited: Message = {
    ...message,
    metadata: message.metadata && { ...message.metadata, editedAt },
    parts: [
      ...(body || others.length === 0 ? [{ type: 'text' as const, text: body }] : []),
      ...others,
    ],
  };
  await store.update(edited);
  return edited;
}
