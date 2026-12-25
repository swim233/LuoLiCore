import { isToolUIPart, type LanguageModelMiddleware } from 'ai';
import type { AttemptTracker } from './attempts.js';
import { captionText, joinTexts } from './caption-view.js';
import type { Captioner } from './captions.js';
import { summarizeError } from './errors.js';
import { isContentFilter, isTooLong } from './failure.js';
import { imageMediaTypeOf } from './files.js';
import { isRejectedRequest } from './image-fallback.js';
import type { Logger } from './logger.js';
import { unreadableImage, type Message } from './message.js';
import type { ModelSource } from './sources.js';
import type { ImageCaption } from './storage/types.js';
import {
  isStoredToolContent,
  storedUrlOf,
  type FreshImageTag,
  type ImageTag,
} from './tool-content.js';

// 一次模型调用的请求里以原图发出的图，发给每一家之前改成什么样。只改发出去的这一份：
// - 可疑的图（一张都没被接受过，可能是模型服务读不了的）：没有一家收下过它、至少一家因为它拒收，几家又都失败了，就换成
//   「[图片无法读取]」，从最早拒收它的那一家重新来。拒收是请求被拒收和内容过滤，写明是上下文太长的不算；收下是带着它的那次
//   请求正常走完。换了以后那一家仍拒收，它拒的就不是图，不算拒收过；
// - 不支持图片的来源：图都换成描述，没有描述的写「[图片无法读取]」；
// - 换不了可疑的图、几家仍都失败时（回复、worker 才这样）：带着原图被拒收的那几家，这一次里也当作不支持图片的，从最早的那一家
//   重新来。历史里的图以前别家收下过，这一家未必读得了。
//
// 哪些图可疑：这一次回复里工具返回的（带着 FreshImageTag）；别的由调用方在标记里写明（见 ImageTag、conversation.ts）。同一张图
// 在同一次请求里另有不可疑的一处时不算：那一处照样以原图发出，换了也没用，而且它被收下过。只有一家来源时用户的图不在这里换：
// 它还没有输出就被拒收时另起一次请求（见 image-fallback.ts 的 withFallback）

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type CallParams = Parameters<WrapStream>[0]['params'];
type Prompt = CallParams['prompt'];
type ToolResultOutput = Extract<
  Extract<Prompt[number], { role: 'tool' }>['content'][number],
  { type: 'tool-result' }
>['output'];

/** 请求里的一张图。messageId 是它在哪条消息里，这一次回复里工具返回的没有 */
type SentImage = {
  url: string;
  mediaType: string;
  messageId?: string;
  sticker?: { emoji?: string };
  suspect: boolean;
};

function imageOf(part: {
  type: string;
  mediaType?: string;
  providerOptions?: unknown;
}): SentImage | undefined {
  if (part.type !== 'file') return undefined;
  const { mediaType = '' } = part;
  const tag = (part.providerOptions as Partial<FreshImageTag | ImageTag> | undefined)?.luoli;
  if (!tag) return undefined;
  if ('freshToolImage' in tag) return { url: tag.freshToolImage, mediaType, suspect: true };
  const { image: url, messageId, sticker, suspect = false } = tag;
  return { url, mediaType, messageId, ...(sticker ? { sticker } : {}), suspect };
}

/** 请求里的图。同一张图有一处不可疑时，几处都不可疑 */
function imagesIn(prompt: Prompt): SentImage[] {
  const images = prompt.flatMap((message): SentImage[] => {
    if (message.role === 'user') return message.content.flatMap((part) => imageOf(part) ?? []);
    if (message.role !== 'tool') return [];
    return message.content.flatMap((part) =>
      part.type === 'tool-result' && part.output.type === 'content'
        ? part.output.value.flatMap((item) => imageOf(item) ?? [])
        : [],
    );
  });
  const trusted = new Set(images.flatMap(({ url, suspect }) => (suspect ? [] : [url])));
  return images.map((image) => (trusted.has(image.url) ? { ...image, suspect: false } : image));
}

/** 请求里的用户消息、工具结果各经一遍 */
function mapContents(
  prompt: Prompt,
  {
    user,
    output,
  }: {
    user: <T extends { type: string }>(parts: readonly T[]) => T[];
    output: (output: ToolResultOutput) => ToolResultOutput;
  },
): Prompt {
  return prompt.map((message) => {
    if (message.role === 'user') return { ...message, content: user(message.content) };
    if (message.role !== 'tool') return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === 'tool-result' ? { ...part, output: output(part.output) } : part,
      ),
    };
  });
}

/** 换掉几张图：textOf 给出换成的文字，不换的为 undefined */
function replaceImages(prompt: Prompt, textOf: (image: SentImage) => string | undefined): Prompt {
  const replace = <T extends { type: string }>(parts: readonly T[]): T[] =>
    parts.map((part) => {
      const image = imageOf(part);
      const text = image && textOf(image);
      return text === undefined ? part : ({ type: 'text', text } as unknown as T);
    });
  return mapContents(prompt, {
    user: replace,
    output: (output) =>
      output.type === 'content' ? { ...output, value: replace(output.value) } : output,
  });
}

/**
 * 一张图都不留：每一张都换成文字，和前后的文字连成一段，写法同图换成描述（见 describeImages）。只剩一段文字的，发出去是普通的
 * 字符串，不是数组：只收文字的服务可能不认数组
 */
function withoutImages(prompt: Prompt, textOf: (image: SentImage | undefined) => string): Prompt {
  const describe = <T extends { type: string }>(parts: readonly T[]): T[] =>
    joinTexts(
      parts.map((part) =>
        part.type === 'file'
          ? ({ type: 'text', text: textOf(imageOf(part)) } as unknown as T)
          : part,
      ),
    );
  return mapContents(prompt, {
    user: describe,
    output: (output) => {
      if (output.type !== 'content') return output;
      const value = describe(output.value);
      const [only] = value;
      return value.length === 1 && only!.type === 'text'
        ? { type: 'text', value: only!.text }
        : { ...output, value };
    },
  });
}

/** 一张可疑的图最后怎么样了 */
export type ImageOutcome = {
  url: string;
  /** 在哪条消息里；这一次回复里工具返回的没有 */
  messageId?: string;
  /**
   * accepted：有一家收下了原图；unreadable：确实读不了，标记写进历史，以后都用占位；open：还说不准（这一次可能换过占位），
   * 以后仍可疑
   */
  result: 'accepted' | 'unreadable' | 'open';
};

export type RequestImages = ReturnType<typeof createRequestImages>;

/** 一次模型调用一个。sources 是名单，下面的 at 是其中第几家 */
export function createRequestImages({
  sources,
  tracker,
  captions,
  describesRejected,
  logger,
  logFields,
}: {
  sources: ReadonlyArray<Pick<ModelSource, 'id' | 'images'>>;
  /** 数着请求的那一层（见 trackAttempts） */
  tracker: Pick<AttemptTracker, 'answered'>;
  /** 存着的图片的描述，给不支持图片的来源用；只取，不等也不写。不给时都当作没有 */
  captions: Pick<Captioner, 'lookup'> | undefined;
  /** 几家仍都失败时，要不要把拒收的那几家当作不支持图片的再试 */
  describesRejected: boolean;
  logger: Logger;
  logFields: object;
}) {
  const several = sources.length > 1;
  const seesImages = (at: number) => sources[at]!.images !== false;
  const seeing = sources.flatMap((_, at) => (seesImages(at) ? [at] : []));
  // 最近一次带着原图（可疑不可疑都算）、被直接拒收的那几家；这一次里当作不支持图片的那几家
  const rejecting = new Set<number>();
  const blind = new Set<number>();
  // 见过的可疑的图，按地址：在哪几条消息里（undefined 是这一次回复里工具返回的）、哪几家拒收过（为什么）、有
  // 没有一家收下、换成占位以后哪几家走完过一次请求
  const suspects = new Map<
    string,
    {
      places: Set<string | undefined>;
      refusedBy: Map<number, 'rejected' | 'filtered'>;
      accepted: boolean;
      answeredWithout: Set<number>;
    }
  >();
  // 换成占位的，按地址：读不了是不是已经肯定了；没有的话，换的时候有过几次请求有回答
  const replaced = new Map<string, { sure: boolean; answered: number }>();
  // 最近一次请求发给哪一家、里面可疑的图、其中以原图发出去的那几张、有没有一张图是原图
  let last: { at: number; suspects: string[]; sent: string[]; originals: boolean } = {
    at: 0,
    suspects: [],
    sent: [],
    originals: false,
  };
  // 取过的描述。取一次用到底：中途写好了也不换，不然前后几步的请求不一样
  const known = new Map<string, ImageCaption | undefined>();

  const isReplaced = ({ url, suspect }: SentImage) => suspect && replaced.has(url);
  const storedUrl = ({ url, mediaType }: SentImage) => storedUrlOf(url, mediaType);

  async function loadCaptions(images: readonly SentImage[]): Promise<void> {
    const urls = [...new Set(images.map(storedUrl))].filter((url) => !known.has(url));
    if (urls.length === 0) return;
    try {
      const found = (await captions?.lookup(urls)) ?? new Map<string, never>();
      for (const url of urls) known.set(url, found.get(url)?.caption);
    } catch (error) {
      logger.warn({ ...logFields, error: summarizeError(error) }, 'caption.lookup_failed');
    }
  }

  return {
    /** 发给第 at 家的请求。都不用改时原样 */
    async prepare(prompt: Prompt, at: number): Promise<Prompt> {
      const images = imagesIn(prompt);
      for (const { url, messageId, suspect } of images) {
        if (!suspect) continue;
        const seen = suspects.get(url);
        if (seen) seen.places.add(messageId);
        else {
          suspects.set(url, {
            places: new Set([messageId]),
            refusedBy: new Map(),
            accepted: false,
            answeredWithout: new Set(),
          });
        }
      }
      const present = [...new Set(images.flatMap(({ url, suspect }) => (suspect ? [url] : [])))];
      const sees = seesImages(at) && !blind.has(at);
      last = {
        at,
        suspects: present,
        sent: sees ? present.filter((url) => !replaced.has(url)) : [],
        originals: sees && images.some((image) => !isReplaced(image)),
      };
      if (!sees) {
        await loadCaptions(images);
        return withoutImages(
          prompt,
          (image) =>
            (image && captionText(known.get(storedUrl(image)), image.sticker)) ?? unreadableImage,
        );
      }
      if (!images.some(isReplaced)) return prompt;
      return replaceImages(prompt, (image) => (isReplaced(image) ? unreadableImage : undefined));
    },

    /** 最近一次请求正常走完 */
    accepted(): void {
      rejecting.delete(last.at);
      for (const url of last.sent) suspects.get(url)!.accepted = true;
      for (const url of last.suspects) {
        if (replaced.has(url)) suspects.get(url)!.answeredWithout.add(last.at);
      }
    },

    /** 最近一次请求失败了，在那一家不再试了 */
    failed(error: unknown): void {
      const { at, sent, originals } = last;
      const filtered = isContentFilter(error);
      rejecting.delete(at);
      if (!isRejectedRequest(error) && !filtered) return;
      // 写明了是上下文太长的，拒的不是图
      if (!several || !isTooLong(error)) {
        if (originals && !filtered) rejecting.add(at);
        for (const url of sent) {
          suspects.get(url)!.refusedBy.set(at, filtered ? 'filtered' : 'rejected');
        }
      }
      // 只有一家时不看：照旧
      if (!several || sent.length > 0) return;
      // 可疑的都换成占位了它仍拒收，拒的不是图。换了以后它走完过的不算，那说明当初拒的就是图
      for (const url of last.suspects) {
        const { refusedBy, answeredWithout } = suspects.get(url)!;
        if (!answeredWithout.has(at)) refusedBy.delete(at);
      }
    },

    /**
     * 几家都失败了：最近一次请求里该换成占位的（见文件开头）换掉，之后的请求都照这样；没有要换的时，带着原图被拒收的那几家当作
     * 不支持图片的，每一家至多一次。返回从第几家重新来：最早拒收了的那一家，排在它前面的是别的原因失败的，再试也一样。只看
     * usable 的那几家，一家都没有就什么都不换，为 undefined
     */
    replace(error: unknown, usable: (at: number) => boolean): number | undefined {
      const inOrder = (refused: Iterable<number>) =>
        [...refused].filter(usable).sort((a, b) => a - b);
      const urls = last.suspects.filter((url) => {
        const { accepted, refusedBy } = suspects.get(url)!;
        return !replaced.has(url) && !accepted && refusedBy.size > 0;
      });
      const [from] = inOrder(urls.flatMap((url) => [...suspects.get(url)!.refusedBy.keys()]));
      if (from === undefined) {
        const found = several && describesRejected ? inOrder(rejecting) : [];
        if (found.length === 0) return undefined;
        rejecting.clear();
        for (const at of found) blind.add(at);
        logger.warn(
          {
            ...logFields,
            sources: found.map((at) => sources[at]!.id),
            error: summarizeError(error),
          },
          'reply.rejected_images_described',
        );
        return found[0];
      }
      for (const url of urls) {
        // 只有一家时，直接拒收的说明就是图读不了；被内容过滤拒绝的，换了以后有回答才说明是图引起的
        const sure = !several && !isContentFilter(error);
        replaced.set(url, { sure, answered: tracker.answered() });
      }
      const log = (msg: string, found: string[]) => {
        if (found.length === 0) return;
        logger.warn(
          { ...logFields, replaced: found.length, urls: found, error: summarizeError(error) },
          msg,
        );
      };
      const isTool = (url: string) => suspects.get(url)!.places.has(undefined);
      log(
        'reply.tool_image_fallback',
        urls.filter((url) => isTool(url)),
      );
      log(
        'reply.image_fallback',
        urls.filter((url) => !isTool(url)),
      );
      return from;
    },

    /** 这次调用里换成过占位的有没有工具返回的、有没有别的 */
    replaced(): { tool: boolean; other: boolean } {
      const places = [...replaced.keys()].flatMap((url) => [...suspects.get(url)!.places]);
      return {
        tool: places.includes(undefined),
        other: places.some((messageId) => messageId !== undefined),
      };
    },

    /**
     * 可疑的图到此刻怎么样了，按在哪条消息里分开。读不了的标记：换成占位以后有回答（开始有输出，或者正常走完），而且支持
     * 图片的每一家都拒收过。有几家来源、只有一家支持图片时，它因为内容过滤拒收的不标：没有别家印证，也许和图无关
     */
    outcomes(): ImageOutcome[] {
      return [...suspects].flatMap(([url, { places, refusedBy, accepted }]) => {
        const swap = replaced.get(url);
        const unreadable =
          swap !== undefined &&
          (swap.sure || tracker.answered() > swap.answered) &&
          seeing.every((at) => refusedBy.has(at)) &&
          !(several && seeing.length === 1 && refusedBy.get(seeing[0]!) === 'filtered');
        const result = accepted ? 'accepted' : unreadable ? 'unreadable' : 'open';
        return [...places].map((messageId) => ({
          url,
          ...(messageId === undefined ? {} : { messageId }),
          result,
        }));
      });
    },
  };
}

/** 一个会话里最多记几张说不准的图（见 createUndecidedImages） */
const maxUndecided = 100;

/**
 * 一个会话里说不准的图：有几家来源时，回复过了、却没有一家收下过原图、也没写标记的。那一次换了占位（有一家没有拒收过它），
 * 或者是不支持图片的那家答的。之后的回复里它已经在助手的回复前面，仍要算可疑，不然第一家恢复以前，每次都因为它被备用拒收。
 * 有一家收下、写了标记、不在上下文里了（移出、清空、换段以后没有留下来）就去掉，超过 maxUndecided 张时去掉最早的；换段以后
 * 原样留下的还会发出去，接着记。只在内存里，重启就忘
 */
export function createUndecidedImages() {
  // 「消息 id 换行 地址」，照记下的先后
  const images = new Set<string>();
  const keyOf = (messageId: string, url: string) => `${messageId}\n${url}`;
  return {
    /** 一次回复读了历史：不在里面的去掉 */
    keep(history: ReadonlyArray<Pick<Message, 'id'>>): void {
      const present = new Set(history.map(({ id }) => id));
      for (const key of images) if (!present.has(key.split('\n', 1)[0]!)) images.delete(key);
    },
    has: (messageId: string, url: string): boolean => images.has(keyOf(messageId, url)),
    /** 一次回复、摘要结束，可疑的图怎么样了。工具返回的图记在这次回复那条消息 replyId 下 */
    note(replyId: string, outcomes: readonly ImageOutcome[]): void {
      for (const { url, messageId = replyId, result } of outcomes) {
        const key = keyOf(messageId, url);
        if (result === 'open') images.add(key);
        else images.delete(key);
      }
      for (const key of images) {
        if (images.size <= maxUndecided) break;
        images.delete(key);
      }
    },
    /** 全都有了结果 */
    clear: (): void => images.clear(),
  };
}

/**
 * 给一条已经呈现过的消息（图还是文件存储里的地址，见 describeImages）里会以原图发出的图加上标记：用户消息的图、助手消息里
 * 工具结果的图。suspect 给出一张图可不可疑
 */
export function tagImages(message: Message, suspect: (url: string) => boolean): Message {
  const { id, metadata } = message;
  const tagOf = (url: string, sticker?: { emoji?: string }): ImageTag => ({
    luoli: {
      image: url,
      messageId: id,
      ...(sticker ? { sticker: sticker.emoji === undefined ? {} : { emoji: sticker.emoji } } : {}),
      ...(suspect(url) ? { suspect: true } : {}),
    },
  });
  return {
    ...message,
    parts: message.parts.map((part): Message['parts'][number] => {
      if (part.type === 'file' && message.role === 'user') {
        if (imageMediaTypeOf(part.url) === undefined) return part;
        const sticker = metadata?.stickers?.find(({ url }) => url === part.url);
        return { ...part, providerMetadata: tagOf(part.url, sticker) };
      }
      if (!isToolUIPart(part) || part.state !== 'output-available') return part;
      if (!isStoredToolContent(part.output)) return part;
      const parts = part.output.parts.map((item) =>
        item.type === 'image' ? { ...item, tag: tagOf(item.url) } : item,
      );
      return { ...part, output: { ...part.output, parts } };
    }),
  };
}
