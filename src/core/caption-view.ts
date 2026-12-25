import { isToolUIPart } from 'ai';
import {
  captionImagesFrom,
  captionImagesOf,
  type Captioner,
  type CaptionImage,
  type CaptionLookup,
  type CaptionTarget,
  type CaptionWait,
} from './captions.js';
import { contentHashOf, imageMediaTypeOf } from './files.js';
import {
  imageMark,
  stickerPlaceholder,
  unreadableImage,
  type Message,
  type ReplyImage,
  type Trigger,
} from './message.js';
import { escapeBody } from './prompt.js';
import { platformIndex } from './replied.js';
import type { ImageCaption } from './storage/types.js';
import { isStoredToolContent, type StoredToolContent } from './tool-content.js';

// 请求里的图换成描述（图像描述生成开着时；关着时这里一样都不用，请求和没有这一项时逐字节相同）。
//
// 一次回复只给几张原图：触发这次回复的消息里的图、这些消息回复的那条（在当前段里时；相册只算被回复的那一张）里的
// 图；这一次回复里工具返回的图本来就在这次的步骤里（不经过历史），也是原图。别的都换成描述：别的用户消息里的图、以前
// 的回复里工具结果的图。摘要、整理记忆没有触发的消息，全部是描述；任务、监听触发的回复同样。
//
// 被回复的那条不在当前段里（以前的段里、库里没有而现下载的）时，记下的被回复的图（ReplyTarget 的 images）的描述换进
// reply_text 里图片的位置（见 replyTextWith）；描述没写好时和别的图一起等，等不到的只写编号。在当前段里时 reply_text
// 照旧：那张图在它自己的消息里（触发的消息回复的给原图，别的给描述）。
//
// 拼请求之前定下一份 ImageView（见 viewImages），这一次回复（每一步、每次重试、拒收后的重发）、这一次摘要从头到尾
// 用它：要给描述的图还没有结果的（排着、正在写、失败过还不到 3 次、从没写过）先放进队列，一起等，最多 30 秒；到时
// 仍没有的这一次给原图。
//
// 描述换在原来那张图的位置上，写法：`[图片 #3f9c2a7b：描述]`，贴纸
// `[贴纸 😂 #3f9c2a7b：描述]`（没有 emoji 时 `[贴纸 #3f9c2a7b：描述]`），写不出时 `[图片无法描述 #3f9c2a7b]`、
// `[贴纸无法描述 #3f9c2a7b]`，读不了照旧 `[图片无法读取]`。编号是内容哈希的前 8 位。描述是模型照图写的，可能抄进了
// 图里的 <message、</message：转义同正文。

/** 这一次请求里，历史中的图怎么给 */
export type ImageView = {
  /** 这一次以原图给的：按消息 id，那条消息里的这些图（地址） */
  originals: ReadonlyMap<string, ReadonlySet<string>>;
  /** reply_text 里换成描述的被回复的图：按消息 id（回复的那条），被回复的那条不在当前段里的（见 repliesOf） */
  replies: ReadonlyMap<string, readonly ReplyImage[]>;
  /** 存着的描述，按图的内容哈希（定下这一份时取的） */
  captions: ReadonlyMap<string, ImageCaption>;
};

/** 定下的 ImageView，和拼请求之前等描述等了多久（有要等的图时才有） */
export type ViewedImages = {
  view: ImageView;
  waited?: {
    /** 等了几张图 */
    images: number;
    ms: number;
    /** settled：都有了结果；timeout：到了 30 秒，还没有的这一次给原图 */
    result: Exclude<CaptionWait, 'aborted'>;
  };
};

/**
 * 这一次以原图给的图：triggers 是触发这次回复的消息（按核心的消息 id），它们里的图；它们回复的那条里的图：ReplyTarget
 * 的 platformMessageId 对上 history 里一条用户消息（它自己的 platformMessageId，或相册里某一张的，见 platformIndex），
 * 相册只算被回复的那一张；外部回复不算。history 是这一次请求的历史（当前段），不在里面的找不到，照描述处理
 */
export function originalsOf(
  history: readonly Message[],
  triggers: readonly Pick<Trigger, 'messageId'>[],
): Map<string, Set<string>> {
  const triggered = new Set(triggers.map((trigger) => trigger.messageId));
  const index = platformIndex(history);
  const originals = new Map<string, Set<string>>();
  const keep = (messageId: string, urls: readonly string[]) => {
    if (urls.length === 0) return;
    const kept = originals.get(messageId) ?? new Set<string>();
    for (const url of urls) kept.add(url);
    originals.set(messageId, kept);
  };
  for (const message of history) {
    if (message.role !== 'user' || !triggered.has(message.id)) continue;
    keep(
      message.id,
      message.parts.flatMap((part) => (part.type === 'file' ? [part.url] : [])),
    );
    const target = message.metadata?.replyTo;
    const replied =
      target?.platformMessageId === undefined || target.external
        ? undefined
        : index.get(target.platformMessageId);
    if (replied)
      keep(
        replied.messageId,
        replied.images.map(({ url }) => url),
      );
  }
  return originals;
}

/**
 * reply_text 里要换成描述的被回复的图：history 里回复了某条消息、记下了被回复的图（ReplyTarget 的 images）的用户
 * 消息，被回复的那条不在 history 里的（按平台消息 id 认，相册里每一张的也算，见 platformIndex）。按回复的那条的
 * 消息 id
 */
export function repliesOf(history: readonly Message[]): Map<string, readonly ReplyImage[]> {
  const index = platformIndex(history);
  const replies = new Map<string, readonly ReplyImage[]>();
  for (const message of history) {
    const target = message.role === 'user' ? message.metadata?.replyTo : undefined;
    if (!target?.images?.length || target.external || target.assistant) continue;
    if (target.platformMessageId !== undefined && index.has(target.platformMessageId)) continue;
    replies.set(message.id, target.images);
  }
  return replies;
}

/**
 * 一张图换成的文字：写好的是描述（贴纸带着 emoji），写不出的是「无法描述」，读不了的是「[图片无法读取]」。没有描述、
 * 还没有结果（失败过还不到 3 次）时为 undefined，这一次给原图。sticker 是消息上标着的贴纸（工具结果里的图没有）。
 * 换进正文：描述里的 <message、</message 等照正文转义
 */
export function captionText(
  caption: ImageCaption | undefined,
  sticker: { emoji?: string } | undefined,
): string | undefined {
  const text = rawCaptionText(caption, sticker);
  return text === undefined ? undefined : escapeBody(text);
}

/** 一张图换成的文字（见 captionText），没有转义 */
function rawCaptionText(
  caption: ImageCaption | undefined,
  sticker: { emoji?: string } | undefined,
): string | undefined {
  if (!caption) return undefined;
  const ref = `#${caption.hash.slice(0, 8)}`;
  const kind = sticker ? '贴纸' : '图片';
  switch (caption.status) {
    case 'done': {
      if (caption.text === undefined) return undefined;
      return `[${labelOf(kind, sticker)} ${ref}：${caption.text}]`;
    }
    case 'failed':
      return `[${kind}无法描述 ${ref}]`;
    case 'unreadable':
      return unreadableImage;
    default:
      return undefined;
  }
}

/** 「图片」，贴纸是「贴纸」，带着 emoji 时接在后面 */
function labelOf(kind: '图片' | '贴纸', sticker: { emoji?: string } | undefined): string {
  return sticker?.emoji ? `${kind} ${sticker.emoji}` : kind;
}

/**
 * reply_text 里一张被回复的图换成的文字：同 captionText（写好的、写不出的、读不了的），还没有结果的（等到时限也没写好）
 * 只写编号：`[图片 #3f9c2a7b]`，贴纸 `[贴纸 😂 #3f9c2a7b]`。描述里的空白（换行等）压成一个空格，和存下的被回复内容
 * 一样是一行（消息正文里的描述照旧保留换行）。不转义：reply_text 在属性值里，照属性值转义
 */
function replyImageText(image: ReplyImage, captions: ImageView['captions']): string | undefined {
  const hash = contentHashOf(image.url);
  if (hash === undefined) return undefined;
  const text =
    rawCaptionText(captions.get(hash), image.sticker) ??
    `[${labelOf(image.sticker ? '贴纸' : '图片', image.sticker)} #${hash.slice(0, 8)}]`;
  return text.replace(/\s+/g, ' ');
}

/** reply_text 里一张被回复的图：换成的文字，和内容里可以换掉的占位（有哪个换哪个，靠前的先换） */
type ReplyPiece = { text: string; marks: readonly string[] };

/**
 * 被回复的内容（ReplyTarget 的 text，已整理成一行）里的图换成 pieces：内容里的占位（见 ReplyPiece 的 marks）按先后
 * 一个换一个；占位比图少（引用了一段、截短了、平台没写占位）时，多出来的接在最前面，用空格隔开。占位比图多时多的
 * 照旧。没有内容时就是这几段。描述不计入 100 个字（内容在存的时候已经截好）
 */
function replyTextWith(text: string | undefined, pieces: readonly ReplyPiece[]): string {
  let body = '';
  let rest = text ?? '';
  const front: string[] = [];
  for (const piece of pieces) {
    const [first] = piece.marks
      .map((mark) => ({ mark, at: rest.indexOf(mark) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at);
    if (!first) {
      front.push(piece.text);
      continue;
    }
    body += rest.slice(0, first.at) + piece.text;
    rest = rest.slice(first.at + first.mark.length);
  }
  body += rest;
  return [...front, ...(body === '' ? [] : [body])].join(' ');
}

/**
 * 被回复的那条不在当前段里时（view 的 replies 里有这条），reply_text 里的图换成描述（见 replyTextWith）：返回
 * replyTo 的 text 换过的副本，交给标签格式（照属性值转义）。别的原样返回
 */
export function describeReply(message: Message, view: ImageView): Message {
  const images = view.replies.get(message.id);
  const target = message.metadata?.replyTo;
  if (!images || !target) return message;
  const pieces = images.flatMap((image): ReplyPiece[] => {
    const text = replyImageText(image, view.captions);
    if (text === undefined) return [];
    // 贴纸的占位有两种写法：平台写成图片的，和写成「[贴纸 😂]」的
    const marks = image.sticker
      ? [imageMark, stickerPlaceholder(image.sticker.emoji)]
      : [imageMark];
    return [{ text, marks }];
  });
  if (pieces.length === 0) return message;
  return {
    ...message,
    metadata: {
      ...message.metadata!,
      replyTo: { ...target, text: replyTextWith(target.text, pieces) },
    },
  };
}

/**
 * 一条已经呈现过的消息（标签格式、工具结果按声明呈现以后，图还是文件存储的地址）里的图换成描述：用户消息的文件
 * 部件，助手消息里工具结果的图。换成文字的和前后的文字用换行连成一段（用户消息因此和只有文字的消息一个样子：
 * `<message …>\n正文\n[图片 #…：…]\n</message>`；工具结果里连成结果的一段文字）。这一次给原图的（view 的 originals 里的、还没有结果的）不换，
 * 每一张调一次 onOriginal（消息 id、地址）；模型服务拒收过的（metadata 的 unreadableFiles）、不是文件存储里的图片的
 * 地址不管，照旧由 inlineFiles、工具结果的呈现处理。没有要换的时原样返回
 */
export function describeImages(
  message: Message,
  view: ImageView,
  onOriginal?: (messageId: string, url: string) => void,
): Message {
  const kept = view.originals.get(message.id);
  const unreadable = new Set(message.metadata?.unreadableFiles ?? []);
  const stickers = new Map(
    (message.metadata?.stickers ?? []).map((sticker) => [sticker.url, sticker]),
  );
  /** 这张图换成的文字；给原图、不归这里管时为 undefined */
  const textOf = (url: string, sticker: { emoji?: string } | undefined): string | undefined => {
    const hash = contentHashOf(url);
    if (hash === undefined || imageMediaTypeOf(url) === undefined || unreadable.has(url)) {
      return undefined;
    }
    const text = kept?.has(url) ? undefined : captionText(view.captions.get(hash), sticker);
    if (text === undefined) onOriginal?.(message.id, url);
    return text;
  };

  let changed = false;
  const parts = message.parts.map((part): Message['parts'][number] => {
    if (part.type === 'file' && message.role === 'user') {
      const text = textOf(part.url, stickers.get(part.url));
      if (text === undefined) return part;
      changed = true;
      return { type: 'text', text };
    }
    if (
      isToolUIPart(part) &&
      part.state === 'output-available' &&
      isStoredToolContent(part.output)
    ) {
      const output = describeToolContent(part.output, (url) => textOf(url, undefined));
      if (output === part.output) return part;
      changed = true;
      return { ...part, output };
    }
    return part;
  });
  if (!changed) return message;
  // 用户消息里换成的文字和标签连成一段；助手消息自己的文字部件不动（换的只在工具结果里面）
  return { ...message, parts: message.role === 'user' ? joinTexts(parts) : parts };
}

/** 工具结果里的图换成描述（textOf 给出 undefined 的不换），换了的和前后的文字连成一段；没有要换的时原样返回 */
function describeToolContent(
  content: StoredToolContent,
  textOf: (url: string) => string | undefined,
): StoredToolContent {
  let changed = false;
  const parts = content.parts.map((part): StoredToolContent['parts'][number] => {
    if (part.type !== 'image') return part;
    const text = textOf(part.url);
    if (text === undefined) return part;
    changed = true;
    return { type: 'text', text };
  });
  return changed ? { ...content, parts: joinTexts(parts) } : content;
}

/** 相邻的文字部件用换行连成一个 */
export function joinTexts<T extends { type: string }>(parts: readonly T[]): T[] {
  const joined: T[] = [];
  for (const part of parts) {
    const last = joined.at(-1);
    if (part.type === 'text' && last?.type === 'text') {
      const text = `${(last as T & { text: string }).text}\n${(part as T & { text: string }).text}`;
      joined[joined.length - 1] = { ...last, text };
    } else {
      joined.push(part);
    }
  }
  return joined;
}

/**
 * 拼请求之前定下这一次的 ImageView。history 是已经呈现过的历史（见 describeImages），只看会以图片发出的（呈现时省掉
 * 的、模型服务拒收过的不算），加上 replies（reply_text 里换成描述的被回复的图，见 repliesOf）。要给描述的图里还没有
 * 结果的（没写过的、失败过还不到 3 次的；排着、正在写的同样）放到队列的最前面（新的记在 target 下；已经排着的挪过去，
 * 正在写的不打断），一起等，最多 30 秒（按最晚的那张），之后再取一次存着的描述。等的时候 signal 中止了，结果是
 * aborted。都有结果的不等
 */
export async function viewImages({
  captions,
  history,
  originals,
  replies,
  target,
  signal,
}: {
  captions: Pick<Captioner, 'request' | 'lookup' | 'wait'>;
  history: readonly Message[];
  originals: ReadonlyMap<string, ReadonlySet<string>>;
  replies: ReadonlyMap<string, readonly ReplyImage[]>;
  target: CaptionTarget;
  signal?: AbortSignal;
}): Promise<ViewedImages | 'aborted'> {
  const images = new Map<string, CaptionImage>();
  for (const message of history) {
    const kept = originals.get(message.id);
    for (const image of [
      ...captionImagesFrom(replies.get(message.id) ?? []),
      ...captionImagesOf(message).filter((image) => !kept?.has(image.url)),
    ]) {
      if (!images.has(image.url)) images.set(image.url, image);
    }
  }
  const found = await captions.lookup([...images.keys()]);
  const unsettled = [...found]
    .filter(([, { caption }]) => caption === undefined || caption.status === 'pending')
    .map(([url]) => url);
  if (unsettled.length === 0) return { view: { originals, replies, captions: byHash(found) } };

  // 插到队列的最前面（正在写的不打断）：启动补写排了一长串时不用等满 30 秒
  captions.request(
    unsettled.map((url) => images.get(url)!),
    target,
    { urgent: true },
  );
  const startedAt = Date.now();
  const result = await captions.wait(unsettled, signal ? { signal } : {});
  if (result === 'aborted') return 'aborted';
  const ms = Date.now() - startedAt;
  for (const [url, again] of await captions.lookup(unsettled)) found.set(url, again);
  return {
    view: { originals, replies, captions: byHash(found) },
    waited: { images: unsettled.length, ms, result },
  };
}

/**
 * 只看存着的描述（不等、不放进队列，没有原图）：估算上下文（/usage、压缩和清空前后的大小）时，history 里的图按此刻
 * 存着的描述算字数，还没有结果的当原图、不算；reply_text 里被回复的图同样（还没有结果的只算编号）
 */
export async function storedView(
  captions: Pick<Captioner, 'lookup'>,
  history: readonly Message[],
): Promise<ImageView> {
  const replies = repliesOf(history);
  const urls = new Set([
    ...history.flatMap((message) => captionImagesOf(message).map(({ url }) => url)),
    ...[...replies.values()].flatMap((images) => images.map(({ url }) => url)),
  ]);
  return { originals: new Map(), replies, captions: byHash(await captions.lookup([...urls])) };
}

function byHash(found: ReadonlyMap<string, CaptionLookup>): Map<string, ImageCaption> {
  const captions = new Map<string, ImageCaption>();
  for (const { caption } of found.values()) if (caption) captions.set(caption.hash, caption);
  return captions;
}
