import type { AlbumImage, Message, StickerMark } from './message.js';
import type { ConversationStore } from './storage/types.js';

// 记下消息的时候平台没拿到的图，过后拿到了，补进那条消息里（见 AppendInput 的 missing）。结果和当时就拿到了一样，只是
// 另外记着哪几张是补的（metadata 的 filledImages）。
// 改的是历史本身，之后的请求从这条起前缀变了。先读、改、再写回，中间没有 I/O，理由同 edit.ts

/** 存好的一张图：消息里的那一段，和要在 metadata 里另记的 */
export type StoredImage = {
  part: Extract<Message['parts'][number], { type: 'file' }>;
  sticker?: StickerMark;
  album?: AlbumImage;
};

/**
 * 把第 at 张图放回那条消息：排在它本来的位置上，正文里的占位换成它该有的写法。给的是 text 时没有图可放（拿到了，但不是
 * 图片），只把占位换成 text。占位不在原处了（消息被编辑过）时正文不动。
 * 消息不在了、移出了上下文、不缺这一张（已经补过）时返回 undefined，什么都不改
 */
export async function fillImage(
  store: ConversationStore,
  {
    platformMessageId,
    at,
    ...found
  }: { platformMessageId: string; at: number } & ({ image: StoredImage } | { text: string }),
): Promise<Message | undefined> {
  const message = await store.findByPlatformMessageId(platformMessageId);
  const { missingImages = [], ...metadata } = message?.metadata ?? {};
  const missing = missingImages.find((one) => one.at === at);
  if (!message || message.metadata?.dismissed || !missing) return undefined;

  const { offset, placeholder } = missing;
  const before = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('');
  const written = 'text' in found ? found.text : missing.mark;
  let text = before;
  if (before.startsWith(placeholder, offset)) {
    const head = before.slice(0, offset);
    const tail = before.slice(offset + placeholder.length);
    // 没有该写的就是整行去掉，连同一个换行
    if (written !== undefined) text = head + written + tail;
    else text = tail.startsWith('\n') ? head + tail.slice(1) : head.replace(/\n$/, '') + tail;
  }
  const shift = text.length - before.length;
  const rest = missingImages
    .filter((one) => one !== missing)
    .map((one) => (one.offset > offset ? { ...one, offset: one.offset + shift } : one));

  const files = message.parts.filter((part) => part.type !== 'text');
  let {
    stickers = [],
    albumImages = [],
    filledImages = [],
  } = metadata as NonNullable<Message['metadata']>;
  if ('image' in found) {
    // 前面还缺着的不占位置
    const place = at - rest.filter((one) => one.at < at).length;
    const { part, sticker, album } = found.image;
    files.splice(place, 0, part);
    filledImages = [...filledImages, part.url];
    if (sticker) stickers = [...stickers, sticker];
    if (album) albumImages = albumImages.toSpliced(place, 0, album);
  }
  const filled: Message = {
    ...message,
    metadata: {
      ...(metadata as NonNullable<Message['metadata']>),
      ...(stickers.length > 0 ? { stickers } : {}),
      ...(albumImages.length > 0 ? { albumImages } : {}),
      ...(filledImages.length > 0 ? { filledImages } : {}),
      ...(rest.length > 0 ? { missingImages: rest } : {}),
    },
    parts: [...(text || files.length === 0 ? [{ type: 'text' as const, text }] : []), ...files],
  };
  await store.update(filled);
  return filled;
}

/**
 * 给那条消息里还没有原文件的贴纸记上原文件的地址（一条消息至多一张贴纸）。消息不在了、移出了上下文、没有这样的贴纸时
 * 返回 undefined
 */
export async function fillStickerMotion(
  store: ConversationStore,
  { platformMessageId, motion }: { platformMessageId: string; motion: string },
): Promise<Message | undefined> {
  const message = await store.findByPlatformMessageId(platformMessageId);
  const stickers = message?.metadata?.stickers ?? [];
  const at = stickers.findIndex((sticker) => sticker.motion === undefined);
  if (!message?.metadata || message.metadata.dismissed || at === -1) return undefined;
  const filled: Message = {
    ...message,
    metadata: { ...message.metadata, stickers: stickers.with(at, { ...stickers[at]!, motion }) },
  };
  await store.update(filled);
  return filled;
}
