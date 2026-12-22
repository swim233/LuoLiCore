import {
  imageMark,
  isStoredToolContent,
  stickerPlaceholder,
  type Message,
  type StoredImage,
} from '../core/index.js';

// 读存下来的消息段：消息是核心写的，形状本来就对；这里仍不完全信它，缺字段、类型不对的跳过

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * 一条消息的文字，按 parts 的先后用换行连起来（检索历史消息、插件读消息共用）：
 * - 别人的消息、事件：文字段照原文；图片写「[图片]」，贴纸（metadata.stickers 里标着的图）写「[贴纸 😂]」，没有
 *   emoji 时写「[贴纸]」（见核心的 stickerPlaceholder）；别的文件写「[文件]」（现在用户消息里只有图片）。
 *   视频、语音、文件等 Telegram 已经在文字段里写成了占位，照原文
 * - 她的回复：只有文字段。思考、工具调用和结果、工具结果里的图片、发出的文件都没有
 * 图片的描述不在里面；「图片无法读取」的标记不影响文字
 */
export function messageText(message: Message): string {
  const pieces: string[] = [];
  const stickers = message.metadata?.stickers;
  for (const part of message.parts) {
    if (part.type === 'text') pieces.push(part.text);
    else if (part.type === 'file' && message.role === 'user') {
      const sticker = stickers?.find(({ url }) => url === part.url);
      if (sticker) pieces.push(stickerPlaceholder(sticker.emoji));
      else pieces.push(part.mediaType.startsWith('image/') ? imageMark : '[文件]');
    }
  }
  return pieces.join('\n');
}

/** 工具调用段：type 为 tool-<工具名>，或 dynamic-tool（与 ai 的 isToolUIPart 相同，但不怕缺字段） */
export function isToolPart(part: Record<string, unknown>): boolean {
  return (
    typeof part.type === 'string' && (part.type.startsWith('tool-') || part.type === 'dynamic-tool')
  );
}

/** 工具调用段的工具名 */
export function toolNameOf(part: Record<string, unknown>): string {
  if (part.type === 'dynamic-tool') return typeof part.toolName === 'string' ? part.toolName : '';
  return String(part.type).slice('tool-'.length);
}

/** 带图片的工具结果的文字（同 core 的 toolContentText），不是对象、没有文字的段跳过 */
export function contentText(output: unknown): string {
  if (!isStoredToolContent(output)) return '';
  return (output.parts as unknown[])
    .flatMap((part) =>
      isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : [],
    )
    .join('\n');
}

/** 带图片的工具结果里的图片（同 core 的 toolContentImages），没有地址的跳过 */
export function contentImages(output: unknown): StoredImage[] {
  if (!isStoredToolContent(output)) return [];
  return (output.parts as unknown[]).filter(
    (part): part is StoredImage =>
      isRecord(part) && part.type === 'image' && typeof part.url === 'string',
  );
}
