import { createHash } from 'node:crypto';
import type { JSONValue, Tool } from 'ai';
import {
  assertImage,
  imageMediaTypeOf,
  imageUrlOfHash,
  isSupportedImage,
  type FileStore,
  type NewFile,
} from './files.js';
import { imageSize } from './image-size.js';
import { missingImage, unreadableImage } from './message.js';

/**
 * 工具结果带图片：执行函数返回它（ADR-0006「工具结果里的图片」）。文字一段（可以为空），图片
 * 可以多张，每张给出字节与媒体类型。核心把图片存进文件存储，文字与图片一起交给模型，以后的回复
 * 与摘要里同样。普通的返回值（字符串、能转成 JSON 的值）照旧。
 * 另有三样可选的（ADR-0024、ADR-0041）：
 * - transient：只在这一次回复交给模型的一段文字和几张图片。图片不写进文件存储，历史里只留描述（媒体类型、
 *   宽高、字节数）；当次回复里排在常驻的文字和图片后面交给模型，以后的回复与摘要里整个不出现。
 * - unsaved：只在这一次回复交给模型、哪里都不存的一段文字，如用户的位置。当次回复里模型看到的是它，不是 text；存进
 *   历史的、随回复流出去的、以后的回复与摘要里都只有 text
 * - ui：给界面的数据，能转成 JSON 的值，核心不认识它的内容。存进历史里的工具结果、随回复流里工具的结果
 *   出去，从不发给模型
 */
export class TextAndImages {
  readonly text: string;
  readonly images: readonly NewFile[];
  readonly transient?: { readonly text: string; readonly images: readonly NewFile[] };
  readonly unsaved?: string;
  readonly ui?: unknown;

  constructor({
    text = '',
    images = [],
    transient,
    unsaved,
    ui,
  }: {
    text?: string;
    images?: readonly NewFile[];
    transient?: { text?: string; images?: readonly NewFile[] };
    unsaved?: string;
    ui?: unknown;
  }) {
    this.text = text;
    this.images = images;
    if (transient) this.transient = { text: transient.text ?? '', images: transient.images ?? [] };
    if (unsaved !== undefined) this.unsaved = unsaved;
    if (ui !== undefined) this.ui = ui;
  }
}

/** 存下来的图片：只有地址与描述，没有图片数据 */
export type StoredImage = {
  type: 'image';
  /** 文件存储里的 `luoli-file:` 地址 */
  url: string;
  mediaType: string;
  /** 宽高（像素）；从文件头读不出时没有 */
  width?: number;
  height?: number;
  /** 字节数 */
  bytes: number;
  /** 拼请求时加在内存里的副本上的（见 tagImages），不存 */
  tag?: ImageTag;
};

/** 只在这一次回复交给模型的图片存下来的样子：只有描述，没有图片数据、没有地址 */
export type TransientImageInfo = Omit<StoredImage, 'url' | 'tag'>;

/**
 * 带图片的工具结果存进历史的样子（工具段的 output）：文字与图片按顺序排，图片只存地址。
 * 存不了的图片换成一段文字说明
 */
export type StoredToolContent = {
  type: 'luoli-content';
  parts: Array<{ type: 'text'; text: string } | StoredImage>;
  /**
   * 只在这一次回复交给模型的部分（见 TextAndImages 的 transient）：文字在前，图片只有描述。当次回复里排在
   * parts 后面交给模型，图片数据只留在那次回复的内存里（TransientImages）；以后的回复与摘要里不出现。
   * 没有时不出现
   */
  transient?: Array<{ type: 'text'; text: string } | TransientImageInfo>;
  /** 给界面的数据（见 TextAndImages 的 ui，经过一遍 JSON）；从不发给模型。没有时不出现 */
  ui?: JSONValue;
};

export function isStoredToolContent(value: unknown): value is StoredToolContent {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === 'luoli-content' &&
    Array.isArray((value as { parts?: unknown }).parts)
  );
}

/**
 * 把执行函数返回的 TextAndImages 换成存下来的样子：
 * - 常驻的每张图存进文件存储（同样的内容只存一份），读出宽高。存不了的（不是能存的图片类型、文件头与类型
 *   不符、写入出错）换成「[图片无法保存：类型]」，调用 onUnsaved，调用本身照常完成；
 * - 只在这一次回复的图片不存，只留描述，连同数据交回调用方（transientImages，按次序）；不是图片、文件头不符的
 *   换成「[图片无法读取]」，调用 onInvalid；
 * - ui 经过一遍 JSON（转不了时抛错，这时什么都还没存）。
 */
export async function storeToolContent(
  content: TextAndImages,
  files: FileStore,
  {
    onUnsaved,
    onInvalid,
  }: {
    onUnsaved: (mediaType: string, error: unknown) => void;
    onInvalid: (mediaType: string) => void;
  },
): Promise<{ stored: StoredToolContent; transientImages: NewFile[] }> {
  const ui = jsonCopy(content.ui);
  const images = await Promise.all(
    content.images.map(async (image): Promise<StoredToolContent['parts'][number]> => {
      try {
        // 只存图片：文件存储也收别的类型，这里照旧只收图片
        assertImage(image);
        const url = await files.save(image);
        return { type: 'image', url, ...describe(image) };
      } catch (error) {
        onUnsaved(image.mediaType, error);
        return { type: 'text', text: `[图片无法保存：${image.mediaType}]` };
      }
    }),
  );
  const transientImages: NewFile[] = [];
  const transient: NonNullable<StoredToolContent['transient']> = [];
  if (content.transient) {
    if (content.transient.text !== '')
      transient.push({ type: 'text', text: content.transient.text });
    for (const image of content.transient.images) {
      if (isSupportedImage(image)) {
        transientImages.push(image);
        transient.push({ type: 'image', ...describe(image) });
      } else {
        onInvalid(image.mediaType);
        transient.push({ type: 'text', text: unreadableImage });
      }
    }
  }
  return {
    stored: {
      type: 'luoli-content',
      parts: [
        ...(content.text === '' ? [] : [{ type: 'text' as const, text: content.text }]),
        ...images,
      ],
      ...(transient.length > 0 ? { transient } : {}),
      ...(ui === undefined ? {} : { ui }),
    },
    transientImages,
  };
}

/** 图片的描述：媒体类型、宽高（读得出时）、字节数 */
function describe(image: NewFile): Omit<TransientImageInfo, 'type'> {
  return { mediaType: image.mediaType, ...imageSize(image.data), bytes: image.data.length };
}

/** 经过一遍 JSON 的副本；转出来没有值（undefined、函数）时为 undefined，转不了时抛错 */
function jsonCopy(value: unknown): JSONValue | undefined {
  if (value === undefined) return undefined;
  const json = JSON.stringify(value);
  return json === undefined ? undefined : (JSON.parse(json) as JSONValue);
}

/** 文字部分（含存不了的图片的说明），各段用换行连接。结果长度只算它 */
export function toolContentText(content: StoredToolContent): string {
  return content.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n');
}

export function toolContentImages(content: StoredToolContent): StoredImage[] {
  return content.parts.filter((part) => part.type === 'image');
}

/** 只在这一次回复交给模型的文字（各段用换行连接）；没有时是空字符串 */
export function toolContentTransientText(content: StoredToolContent): string {
  return (content.transient ?? [])
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n');
}

/** 图片的说明，如「[图片 image/png 800×600 52 KB]」；取不到宽高时省掉尺寸 */
export function describeImage({
  mediaType,
  width,
  height,
  bytes,
}: Omit<StoredImage, 'type' | 'url'>) {
  return `[图片 ${[mediaType, dimensions(width, height), formatBytes(bytes)].filter(Boolean).join(' ')}]`;
}

function dimensions(width: number | undefined, height: number | undefined): string | undefined {
  return width === undefined || height === undefined ? undefined : `${width}×${height}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
}

/** 一张只在这一次回复交给模型的图片：数据，和它在请求里的标记（FreshImageTag 的值） */
export type TransientImage = {
  readonly key: string;
  readonly data: Uint8Array;
  readonly mediaType: string;
};

// 只在这一次回复的图片在 FreshImageTag 里的值的开头，后面是内容的 SHA-256；不是文件存储的地址
const transientScheme = 'luoli-transient:';

/** FreshImageTag 的值是不是只在这一次回复的图片（不是文件存储的地址） */
export function isTransientImageKey(key: string): boolean {
  return key.startsWith(transientScheme);
}

/** 同样内容的图存进文件存储时的地址（不管存了没有）：FreshImageTag 的值是只在这一次回复的图片时由它换，别的原样 */
export function storedUrlOf(key: string, mediaType: string): string {
  if (!isTransientImageKey(key)) return key;
  return imageUrlOfHash(key.slice(transientScheme.length), mediaType) ?? key;
}

/**
 * 一次回复里只在这一次回复交给模型、又不存的内容：图片的数据（见 TextAndImages 的 transient）、不存的文字（unsaved），
 * 按工具调用 id 记：工具执行完记进来，交给模型时（toolModelOutput）取出。只在内存里，回复结束时 release 放掉
 */
export type TransientImages = {
  /** 记下一个工具调用的这些图片，按 StoredToolContent 的 transient 里图片的次序 */
  put(toolCallId: string, images: readonly NewFile[]): void;
  get(toolCallId: string): readonly TransientImage[] | undefined;
  /** 记下一个工具调用的不存的文字 */
  putText(toolCallId: string, text: string): void;
  textOf(toolCallId: string): string | undefined;
  /**
   * 记下过的图片的内容的 SHA-256（十六进制），请求记录据此把它们换成不含数据的标记。只增不减，release 以后
   * 照旧记着（请求记录在请求结束以后才写）
   */
  readonly digests: ReadonlySet<string>;
  /** 放掉全部图片数据、文字 */
  release(): void;
};

export function createTransientImages(): TransientImages {
  const byCall = new Map<string, TransientImage[]>();
  const texts = new Map<string, string>();
  const digests = new Set<string>();
  return {
    put(toolCallId, images) {
      byCall.set(
        toolCallId,
        images.map(({ data, mediaType }) => {
          const digest = createHash('sha256').update(data).digest('hex');
          digests.add(digest);
          return { key: transientScheme + digest, data, mediaType };
        }),
      );
    },
    get: (toolCallId) => byCall.get(toolCallId),
    putText: (toolCallId, text) => void texts.set(toolCallId, text),
    textOf: (toolCallId) => texts.get(toolCallId),
    digests,
    release() {
      byCall.clear();
      texts.clear();
    },
  };
}

/**
 * 当次回复里工具结果交给模型的样子（SDK 的 toModelOutput）。带图片的结果是内容部件（见
 * toolContentOutput），图片带上这次回复的标记，拒收时据此找出可疑的图片；只在这一次回复的部分从 transient
 * 取出图片数据（不给时那几张图片换成「[图片已丢失]」），有不存的文字时用它代替常驻的文字。其余照 SDK 的默认：
 * 字符串是 text，其他转成 JSON；请求的形状与不设 toModelOutput 时相同
 */
export function toolModelOutput(
  files: FileStore,
  transient?: TransientImages,
): (options: { toolCallId: string; output: unknown }) => Promise<ToolResultOutput> {
  return async ({ toolCallId, output }) => {
    if (isStoredToolContent(output)) {
      const unsaved = transient?.textOf(toolCallId);
      const images = toolContentImages(output);
      if (unsaved !== undefined && images.length === 0 && !output.transient) {
        return { type: 'text', value: unsaved };
      }
      const content: StoredToolContent =
        unsaved === undefined
          ? output
          : { ...output, parts: [{ type: 'text', text: unsaved }, ...images] };
      return toolContentOutput(content, files, {
        fresh: true,
        transient: transient?.get(toolCallId) ?? [],
      });
    }
    if (typeof output === 'string') return { type: 'text', value: output };
    // 与 SDK 一样经 JSON 转一遍（undefined 是 null）
    return { type: 'json', value: JSON.parse(JSON.stringify(output) ?? 'null') };
  };
}

/** 本次回复的工具结果里的图片，在请求的文件部件上的标记（providerOptions，provider 不会发出） */
export type FreshImageTag = { luoli: { freshToolImage: string } };

/**
 * 请求里别的以原图发出的图（用户消息里的、历史里工具结果的）的标记，同样写在文件部件的 providerOptions，不会发出。只有一家
 * 来源、它支持图片时不带
 */
export type ImageTag = {
  luoli: {
    /** 文件存储里的地址 */
    image: string;
    /** 在哪条消息里（核心的消息 id） */
    messageId: string;
    /** 是贴纸时有 */
    sticker?: { emoji?: string };
    /** 可疑的图（见 request-images.ts） */
    suspect?: true;
  };
};

/**
 * 带图片的结果换成内容部件：文字与图片按顺序，图片数据从文件存储读出，读不到的（含地址指向的不是图片的）换成
 * 「[图片已丢失]」并调用 onMissing。fresh 时图片带上 FreshImageTag（值是它的地址），不是时带它自己的 tag（有的话）。
 * 给了 transient（当次回复）时，后面接着只在这一次回复的部分：文字，再是图片（数据取自 transient，按次序；
 * 取不到的换成「[图片已丢失]」），图片总是带 FreshImageTag（值是它的标记）。不给时（以后的回复、摘要）
 * 没有这一部分。给界面的数据（ui）从不在里面。
 * 当次回复与以后的回复、摘要都用它，同一个结果每次换出来的内容相同
 */
export async function toolContentOutput(
  content: StoredToolContent,
  files: FileStore,
  {
    fresh = false,
    onMissing,
    transient,
  }: {
    fresh?: boolean;
    onMissing?: (url: string) => void;
    transient?: readonly TransientImage[];
  } = {},
): Promise<ToolResultOutput> {
  const value = await Promise.all(
    content.parts.map(async (part): Promise<ContentPart> => {
      if (part.type === 'text') return part;
      // 只读图片：指向别的类型的地址当作读不到（同 inlineFiles；文件存储也收别的类型）
      const data =
        imageMediaTypeOf(part.url) === undefined ? undefined : await files.read(part.url);
      if (data === undefined) {
        onMissing?.(part.url);
        return { type: 'text', text: missingImage };
      }
      const tag: FreshImageTag | ImageTag | undefined = fresh
        ? { luoli: { freshToolImage: part.url } }
        : part.tag;
      return {
        type: 'file',
        mediaType: part.mediaType,
        data: { type: 'data', data },
        ...(tag ? { providerOptions: tag } : {}),
      };
    }),
  );
  if (transient && content.transient) {
    let index = 0;
    for (const part of content.transient) {
      if (part.type === 'text') {
        value.push({ type: 'text', text: part.text });
        continue;
      }
      const image = transient[index++];
      if (image === undefined) {
        value.push({ type: 'text', text: missingImage });
        continue;
      }
      const tag: FreshImageTag = { luoli: { freshToolImage: image.key } };
      value.push({
        type: 'file',
        mediaType: image.mediaType,
        data: { type: 'data', data: image.data },
        providerOptions: tag,
      });
    }
  }
  return { type: 'content', value };
}

// 工具结果交给模型的形式（SDK 没有单独导出这个类型）
export type ToolResultOutput = Awaited<ReturnType<NonNullable<Tool['toModelOutput']>>>;
type ContentPart = Extract<ToolResultOutput, { type: 'content' }>['value'][number];
