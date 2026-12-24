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
  const found = await store.findByPlatformMessageId(platformMessageId);
  if (!found) return undefined;
  // 找到以后可能又被别处改过（如移出上下文），所以只用它的 id，改的是此刻存着的那条
  return store.update(found.id, (message) => {
    const others = message.parts.filter((part) => part.type !== 'text');
    const body = text || (others.length === 0 ? textWithoutImages : '');
    return {
      ...message,
      metadata: message.metadata && { ...message.metadata, editedAt },
      parts: [
        ...(body || others.length === 0 ? [{ type: 'text' as const, text: body }] : []),
        ...others,
      ],
    };
  });
}
