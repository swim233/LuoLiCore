import { imageMediaTypeOf } from './files.js';
import type { Message, ReplyImage } from './message.js';
import type { ConversationStore } from './storage/types.js';

// 被回复的消息里的图（开着图片的描述时）：按平台消息 id 认出会话里存下的那条，相册（几条平台消息合成的一条）里
// 每一张的 id 也算，只取被回复的那一张。记消息时据此记下被回复的图（ReplyTarget 的 images），拼请求时据此看
// 被回复的那条在不在当前段里（见 caption-view.ts）。

/**
 * 一条存下的用户消息里属于平台消息 platformMessageId 的图（贴纸带着 emoji）：
 * - 相册（metadata 有 albumImages）：来自那一条的图；那一条没有图（视频、下载失败的）时是空的；
 * - 别的消息：platformMessageId 是它自己的时，它的全部图片。
 * 这条消息不是那一条（也不含那一条）时为 undefined。以前存的相册没有 albumImages，只认第一条的 id，给全部图片
 */
function imagesOfPlatformMessage(
  message: Message,
  platformMessageId: string,
): ReplyImage[] | undefined {
  if (message.role !== 'user') return undefined;
  const metadata = message.metadata;
  const album = metadata?.albumImages;
  const own = metadata?.platformMessageId === platformMessageId;
  let urls: string[];
  if (album?.some((image) => image.platformMessageId === platformMessageId)) {
    urls = album.flatMap((image) =>
      image.platformMessageId === platformMessageId ? [image.url] : [],
    );
  } else if (own) {
    urls = album
      ? []
      : message.parts.flatMap((part) =>
          part.type === 'file' && imageMediaTypeOf(part.url) !== undefined ? [part.url] : [],
        );
  } else {
    return undefined;
  }
  const stickers = new Map((metadata?.stickers ?? []).map((sticker) => [sticker.url, sticker]));
  return urls.map((url) => {
    const sticker = stickers.get(url);
    if (!sticker) return { url };
    return { url, sticker: sticker.emoji === undefined ? {} : { emoji: sticker.emoji } };
  });
}

/**
 * 一条用户消息自己的平台消息 id，和相册里有图的各条的：按它们找得到这条的内容、图。相册里没有图的、她发出的不在里面，
 * 移除用的全部的 id 见 dismissed.ts 的 platformIdsOf
 */
export function contentIdsOf(message: Message): Set<string> {
  const { platformMessageId, albumImages = [] } = message.metadata ?? {};
  return new Set([
    ...(platformMessageId === undefined ? [] : [platformMessageId]),
    ...albumImages.map((image) => image.platformMessageId),
  ]);
}

/**
 * history 里按平台消息 id 认消息：每个 id（消息自己的，相册里每一张的）对上哪条消息（核心的 id）、那一条的图
 * （见 imagesOfPlatformMessage）。只看用户消息
 */
export function platformIndex(
  history: readonly Message[],
): Map<string, { messageId: string; images: ReplyImage[] }> {
  const index = new Map<string, { messageId: string; images: ReplyImage[] }>();
  for (const message of history) {
    if (message.role !== 'user') continue;
    for (const id of contentIdsOf(message)) {
      index.set(id, { messageId: message.id, images: imagesOfPlatformMessage(message, id)! });
    }
  }
  return index;
}

/**
 * 在会话里找被回复的那条（平台消息 id）里的图：先按存下的平台消息 id 找（有索引）；找不到时在存下的消息里按字面找
 * 这个 id（相册里第一张以外的，只记在 albumImages 里），再逐条核对。找到了是那一条的图（可能是空的）；会话里没有
 * 这一条时为 undefined
 */
export async function findRepliedImages(
  store: Pick<ConversationStore, 'findByPlatformMessageId' | 'findContaining'>,
  platformMessageId: string,
): Promise<ReplyImage[] | undefined> {
  const direct = await store.findByPlatformMessageId(platformMessageId);
  const found = direct && imagesOfPlatformMessage(direct, platformMessageId);
  if (found) return found;
  // 存下的 JSON 里 albumImages 的一项写成 {"url":"…","platformMessageId":"…"}
  const candidates = await store.findContaining([
    `"platformMessageId":${JSON.stringify(platformMessageId)}`,
  ]);
  for (const message of candidates) {
    if (!message.metadata?.albumImages) continue;
    const images = imagesOfPlatformMessage(message, platformMessageId);
    if (images) return images;
  }
  return undefined;
}
