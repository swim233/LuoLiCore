import { convertToModelMessages, isToolUIPart } from 'ai';
import { askOnce } from './ask-once.js';
import { readContext } from './dismissed.js';
import { summarizeError } from './errors.js';
import { contentHashOf, imageMediaTypeOf, inlineFiles, type FileStore } from './files.js';
import { silentLogger, type Logger } from './logger.js';
import type { Message, ReplyImage } from './message.js';
import { recordModelCall } from './model-call.js';
import { fill, type PromptSource, type PromptTexts } from './prompt-files.js';
import { sourcesOf, type ModelChoice, type SourceList } from './sources.js';
import type { CaptionKind, ConversationStore, ImageCaption, Storage } from './storage/types.js';
import { isStoredToolContent, toolContentImages } from './tool-content.js';

// 图片的描述：另一个模型看过原图写的一段文字，按图的内容（SHA-256）存一份，所有会话共用。这里只管写和存；
// 请求里怎么换成描述见 caption-view.ts。
//
// 写描述是另开的一次模型调用：instructions 是提示词（照片和图片一份，贴纸一份，贴纸带着 emoji 时末尾多一行），消息里
// 只有一条 user 消息、只有这张图，不带聊天记录、记忆、工具。用回复所用的模型对象（带着附加请求头），不带会话请求头；
// 关掉思考（被拒收时去掉这个参数再发一次，见 ask-once.ts），最多输出 1000 token，每家来源最多 60 秒。
//
// 一个进程一个队列，所有会话共用：同时最多写 2 张，先来先写（回复、摘要要等的插到最前面）；同一张图排着、正在写时
// 不再排，存着「写好了、读不了、写不出」的不再写。失败（出错、超时、写出来是空的）不自动重试：连着失败的次数加一，
// 下次有人要它时再写，连着 3 次就记成写不出；模型服务拒收（400、413、422，同拒收图片的判断），去掉关思考的参数再发
// 一次仍被拒收，记成读不了。

/** 几个定死的数：同时写几张、每家来源最多多久、最多输出多少 token、连着失败几次算写不出、等描述最多等多久（毫秒） */
export const captionDefaults = {
  concurrency: 2,
  timeoutMs: 60_000,
  maxOutputTokens: 1000,
  maxFailures: 3,
  waitMs: 30_000,
} as const;

/** 写描述用的设置：每次放进队列时看开关，每次开始写时取一份，这一次从头到尾用它。名单里不支持图片的来源跳过 */
export type CaptionSettings = Omit<ModelChoice, 'sessionHeaders'> & {
  /** 图像描述生成的开关：关着时不往队列里放新的，排着还没开始写的也不写了（正在写的写完） */
  enabled: boolean;
  /** 重试次数，同回复：请求阶段与流中的错误事件各自最多这么多次（AI SDK 自带的重试） */
  maxRetries: number;
};

/** 要这张图的那个会话：模型调用表写在它下面，请求记录、日志带它的 id（没有 id 时请求记录不记） */
export type CaptionTarget = {
  conversationId?: string;
  store: Pick<ConversationStore, 'recordCall'>;
};

/** 要写描述的一张图：文件存储的地址、种类，贴纸自带的 emoji（有时才有） */
export type CaptionImage = { url: string; kind: CaptionKind; emoji?: string };

/** 一张图此刻的样子：存着的描述（没有时为 undefined），和它是不是排着、正在写 */
export type CaptionLookup = { caption?: ImageCaption; queued: boolean };

/** 等几张图的描述的结果：settled 都有了结果（或者本来就没在写），timeout 到了时限，aborted 被中止 */
export type CaptionWait = 'settled' | 'timeout' | 'aborted';

export type Captioner = {
  /**
   * 此刻图像描述生成的开关开没开（设置来源出错时当作关着）。会话在一次回复、一次摘要开始时看一次：开着时请求里
   * 的图换成描述（见 caption-view.ts），关着时一切照旧
   */
  enabled(): boolean;
  /**
   * 放进队列，不等。开关关着、已经关闭时什么都不放。不是文件存储里的图片的地址不放；同一张图已经排着、正在写的
   * 不再放（记在先要它的会话下）。存着的描述到开始写时再看：写好了、读不了、写不出的不写。返回这次新放进去几张。
   * urgent（回复、摘要拼请求之前要等它们）：这几张排到队列的最前面，照给的次序，已经排着、还没开始写的也挪过去；
   * 正在写的不打断。启动补写排了一长串时，等描述的回复因此不用等满 30 秒
   */
  request(
    images: readonly CaptionImage[],
    target: CaptionTarget,
    options?: { urgent?: boolean },
  ): number;
  /**
   * 补写一个会话当前段里还缺描述的图（消息里的、工具结果里的、记下的被回复的，见 captionImagesOf、replyImagesOf）：
   * 没有描述、或者失败过还不到 3 次的放进队列，记在这个会话下。移出了上下文的不补。返回放进去几张
   */
  backfill(
    target: CaptionTarget & {
      store: Pick<ConversationStore, 'currentSegment' | 'entries' | 'findContaining'>;
    },
  ): Promise<number>;
  /** 这几张图此刻的样子（按地址；不是文件存储的地址的不在结果里） */
  lookup(urls: readonly string[]): Promise<Map<string, CaptionLookup>>;
  /**
   * 等这几张图里排着、正在写的都有结果（写好、失败、拒收、不写了），最多等 timeoutMs（默认 30 秒，几张一起等，
   * 按最晚的算）。没有在写的马上返回；signal 中止时马上返回，不等了（写的照常写）
   */
  wait(
    urls: readonly string[],
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<CaptionWait>;
  /** 关闭：不再接新的，排着的丢掉，中止正在写的并等它们结束 */
  close(): Promise<void>;
};

/**
 * 一条消息里要写描述的图：用户消息里的图片（metadata 的 stickers 里有的是贴纸，带着 emoji），助手消息里工具结果
 * 存进文件存储的图片（只在那一次回复交给模型的不在里面）。模型服务拒收过的（metadata 的 unreadableFiles）不算；
 * 同一条里重复的只算一次
 */
export function captionImagesOf(message: Message): CaptionImage[] {
  const unreadable = new Set(message.metadata?.unreadableFiles ?? []);
  const stickers = new Map(
    (message.metadata?.stickers ?? []).map((sticker) => [sticker.url, sticker]),
  );
  const urls: string[] = [];
  for (const part of message.parts) {
    if (part.type === 'file' && message.role === 'user') urls.push(part.url);
    if (
      isToolUIPart(part) &&
      part.state === 'output-available' &&
      isStoredToolContent(part.output)
    ) {
      urls.push(...toolContentImages(part.output).map((image) => image.url));
    }
  }
  const images = new Map<string, CaptionImage>();
  for (const url of urls) {
    if (images.has(url) || unreadable.has(url) || imageMediaTypeOf(url) === undefined) continue;
    images.set(url, captionImage(url, stickers.get(url)));
  }
  return [...images.values()];
}

/**
 * 用户消息里记下的被回复的图（ReplyTarget 的 images，见 replied.ts）要写的描述：贴纸带着 emoji；同一条里重复的只算
 * 一次。记消息时、启动补写时和消息自己的图一起放进队列；拼请求时只有被回复的那条不在当前段里的才要（见
 * caption-view.ts）
 */
export function replyImagesOf(message: Message): CaptionImage[] {
  if (message.role !== 'user') return [];
  return captionImagesFrom(message.metadata?.replyTo?.images ?? []);
}

/** 被回复的几张图要写的描述（见 replyImagesOf）：不是文件存储里的图片的不算，重复的只算一次 */
export function captionImagesFrom(images: readonly ReplyImage[]): CaptionImage[] {
  const found = new Map<string, CaptionImage>();
  for (const { url, sticker } of images) {
    if (found.has(url) || imageMediaTypeOf(url) === undefined) continue;
    found.set(url, captionImage(url, sticker));
  }
  return [...found.values()];
}

/** 一张图要写的描述：是贴纸时（给了 sticker）种类是贴纸，带着贴纸自带的 emoji（有时才有），否则是图片 */
function captionImage(url: string, sticker: { emoji?: string } | undefined): CaptionImage {
  return sticker
    ? { url, kind: 'sticker', ...(sticker.emoji === undefined ? {} : { emoji: sticker.emoji }) }
    : { url, kind: 'image' };
}

/**
 * 写描述那次调用的 instructions：照片和图片是 image-caption.md；贴纸是 sticker-caption.md，带着 emoji 时另起一行接
 * sticker-emoji.md（填上 emoji；文件的内容是空的时不接）
 */
function captionInstructions(
  texts: PromptTexts,
  kind: CaptionKind,
  emoji: string | undefined,
): string {
  if (kind === 'image') return texts.imageCaption;
  const line = emoji && texts.stickerEmoji ? fill(texts.stickerEmoji, { emoji }) : '';
  return line ? `${texts.stickerCaption}\n${line}` : texts.stickerCaption;
}

/** 名单里支持图片的几家；一家都没有时为 undefined */
function sourcesWithImages(choice: ModelChoice): SourceList | undefined {
  const list = sourcesOf(choice);
  const [first, ...rest] = list.sources.filter(({ images }) => images !== false);
  return first && { ...list, sources: [first, ...rest] };
}

/** 队列里的一张图：排着或正在写 */
type Job = CaptionImage & {
  hash: string;
  target: CaptionTarget;
  /** 这张图的这一次有了结果（写好、失败、拒收、不写了、关闭时丢掉）时兑现 */
  settled: Promise<void>;
  settle: () => void;
};

/**
 * 图片的描述的队列（一个进程一个，所有会话共用）。storage 存描述（按图的内容哈希），fileStore 读图，prompts 每次
 * 开始写时读一次提示词（同别的提示词：覆盖目录、读到有错时这一次不写、不记模型调用），settings 给开关、模型、
 * 重试次数。timeoutMs 是每家来源的时限（默认 60 秒，测试里调小）。onSettled：一张图离开队列时通知，带着它的地址
 * （先要它的那次给的）：写完了（结果已经存下）、没写就离开了（开关关了、没有支持图片的来源、读不到文件、提示词有误、存着的已经写好或
 * 不再写）都算；关闭时丢掉的、被中止的不通知。通知时它已经不算排着；出错只记一行 error，不影响写描述
 */
export function createCaptioner({
  storage,
  fileStore,
  prompts,
  settings,
  logger = silentLogger,
  timeoutMs = captionDefaults.timeoutMs,
  onSettled,
}: {
  storage: Pick<Storage, 'imageCaptions' | 'putImageCaption'>;
  fileStore: FileStore;
  prompts: PromptSource;
  settings: () => CaptionSettings;
  logger?: Logger;
  timeoutMs?: number;
  onSettled?: (url: string) => void;
}): Captioner {
  // 排着、正在写的，按图的内容哈希
  const jobs = new Map<string, Job>();
  const queue: Job[] = [];
  const running = new Set<Promise<void>>();
  const closing = new AbortController();
  let closed = false;

  /** 此刻开关开没开；设置来源出错时当作关着，记一行 */
  function enabled(): boolean {
    try {
      return settings().enabled;
    } catch (error) {
      logger.warn({ error: summarizeError(error) }, 'caption.settings_failed');
      return false;
    }
  }

  function pump(): void {
    while (!closed && running.size < captionDefaults.concurrency && queue.length > 0) {
      const job = queue.shift()!;
      const done: Promise<void> = run(job)
        .catch((error: unknown) =>
          logger.error({ ...fieldsOf(job), error: summarizeError(error) }, 'caption.run_failed'),
        )
        .finally(() => {
          running.delete(done);
          jobs.delete(job.hash);
          job.settle();
          if (!closed) notifySettled(job);
          pump();
        });
      running.add(done);
    }
  }

  /** 一张图离开了队列：通知（出错只记一行） */
  function notifySettled(job: Job): void {
    try {
      onSettled?.(job.url);
    } catch (error) {
      logger.error({ ...fieldsOf(job), error: summarizeError(error) }, 'caption.notify_failed');
    }
  }

  /** 日志的几项：会话、图（哈希的前 8 位） */
  function fieldsOf(job: Pick<Job, 'hash' | 'target'>) {
    const { conversationId } = job.target;
    return {
      ...(conversationId === undefined ? {} : { conversationId }),
      image: job.hash.slice(0, 8),
    };
  }

  /** 写一张图：看开关和存着的描述，读图、提示词，请求一次，记模型调用、存结果 */
  async function run(job: Job): Promise<void> {
    const fields = fieldsOf(job);
    let current: CaptionSettings;
    try {
      current = settings();
    } catch (error) {
      logger.warn({ ...fields, error: summarizeError(error) }, 'caption.settings_failed');
      return;
    }
    // 排着的时候开关关了：不写
    if (!current.enabled || closing.signal.aborted) return;
    const [existing] = await storage.imageCaptions([job.hash]);
    if (existing && existing.status !== 'pending') return;
    // 种类以第一次写的为准
    const kind = existing?.kind ?? job.kind;
    const list = sourcesWithImages(current);
    if (!list) {
      // 没有请求过，不算失败，什么都不存：以后有了支持的来源，有人要它时照常写
      logger.warn({ ...fields, kind }, 'caption.no_image_source');
      return;
    }
    let texts: PromptTexts;
    try {
      texts = await prompts.load();
    } catch (error) {
      logger.warn({ ...fields, kind, error: summarizeError(error) }, 'caption.prompt_failed');
      return;
    }
    // 图照回复的做法换成 data URL；文件存储里读不到的不写
    let missing = false;
    const image = await inlineFiles(
      {
        id: 'caption',
        role: 'user',
        parts: [{ type: 'file', mediaType: imageMediaTypeOf(job.url)!, url: job.url }],
      },
      fileStore,
      () => (missing = true),
    );
    if (missing) {
      logger.warn({ ...fields, kind }, 'caption.file_missing');
      return;
    }
    if (closing.signal.aborted) return;

    const logFields = { ...fields, kind, modelId: list.sources[0].model.modelId };
    const messages = await convertToModelMessages([image]);
    logger.info(logFields, 'caption.start');
    const asked = await askOnce({
      purpose: 'caption',
      conversationId: job.target.conversationId,
      list,
      maxRetries: current.maxRetries,
      instructions: captionInstructions(texts, kind, job.emoji),
      messages,
      maxOutputTokens: captionDefaults.maxOutputTokens,
      timeoutMs,
      abortSignal: closing.signal,
      logger,
      logFields,
    });
    const { answer } = asked;
    const text = answer.type === 'text' ? answer.text.trim() : '';
    const result = answer.type !== 'text' ? answer.type : text ? 'done' : 'empty';

    // 模型调用表：记在要这张图的会话下
    await recordModelCall(
      job.target.store,
      {
        kind: { purpose: 'caption' },
        ...asked.call,
        outcome: result === 'done' ? 'completed' : result === 'rejected' ? 'failed' : result,
      },
      { logger, logFields: { ...fields, purpose: 'caption' } },
    );

    const end = { ...logFields, ...asked.logFields };
    // 关闭时被中止：不算失败，什么都不改
    if (result === 'aborted') {
      logger.info({ ...end, outcome: 'aborted' }, 'caption.end');
      return;
    }
    const failures =
      result === 'done'
        ? 0
        : result === 'rejected'
          ? (existing?.failures ?? 0)
          : (existing?.failures ?? 0) + 1;
    const status: ImageCaption['status'] =
      result === 'done'
        ? 'done'
        : result === 'rejected'
          ? 'unreadable'
          : failures >= captionDefaults.maxFailures
            ? 'failed'
            : 'pending';
    const saved: ImageCaption = {
      hash: job.hash,
      kind,
      status,
      ...(result === 'done' ? { text } : {}),
      failures,
      model: asked.call.model,
      updatedAt: new Date().toISOString(),
    };
    try {
      await storage.putImageCaption(saved);
    } catch (error) {
      logger.error({ ...fields, error: summarizeError(error) }, 'caption.save_failed');
    }
    const level = status === 'done' ? 'info' : 'warn';
    logger[level](
      {
        ...end,
        outcome: status,
        failures,
        ...(result === 'empty' ? { empty: true } : {}),
      },
      'caption.end',
    );
  }

  const captioner: Captioner = {
    enabled,

    request(images, target, { urgent = false } = {}) {
      if (closed || images.length === 0 || !enabled()) return 0;
      let added = 0;
      // 插队的几张，照给的次序，最后一起排到最前面
      const front: Job[] = [];
      for (const image of images) {
        const hash = contentHashOf(image.url);
        if (hash === undefined || imageMediaTypeOf(image.url) === undefined) continue;
        const existing = jobs.get(hash);
        if (existing) {
          // 已经排着、还没开始写的挪到前面；正在写的（不在 queue 里）不管
          const at = urgent ? queue.indexOf(existing) : -1;
          if (at !== -1) front.push(...queue.splice(at, 1));
          continue;
        }
        let settle!: () => void;
        const settled = new Promise<void>((resolve) => (settle = resolve));
        const job: Job = { ...image, hash, target, settled, settle };
        jobs.set(hash, job);
        if (urgent) front.push(job);
        else queue.push(job);
        added++;
      }
      queue.unshift(...front);
      pump();
      return added;
    },

    async backfill(target) {
      if (closed || !enabled()) return 0;
      const segment = await target.store.currentSegment();
      const { messages } = await readContext(target.store, { from: segment.startSeq });
      const images = new Map<string, CaptionImage>();
      for (const message of messages) {
        for (const image of [...captionImagesOf(message), ...replyImagesOf(message)]) {
          if (!images.has(image.url)) images.set(image.url, image);
        }
      }
      const hashes = [...images.keys()].flatMap((url) => contentHashOf(url) ?? []);
      const stored = new Map(
        (await storage.imageCaptions(hashes)).map((caption) => [caption.hash, caption]),
      );
      const missing = [...images.values()].filter((image) => {
        const status = stored.get(contentHashOf(image.url)!)?.status;
        return status === undefined || status === 'pending';
      });
      return captioner.request(missing, target);
    },

    async lookup(urls) {
      const hashes = new Map(
        urls.flatMap((url) => {
          const hash = contentHashOf(url);
          return hash === undefined ? [] : [[url, hash] as const];
        }),
      );
      const stored = new Map(
        (await storage.imageCaptions([...hashes.values()])).map((caption) => [
          caption.hash,
          caption,
        ]),
      );
      return new Map(
        [...hashes].map(([url, hash]) => {
          const caption = stored.get(hash);
          return [url, { ...(caption ? { caption } : {}), queued: jobs.has(hash) }];
        }),
      );
    },

    wait(urls, { timeoutMs: waitMs = captionDefaults.waitMs, signal } = {}) {
      const pending = [
        ...new Set(urls.flatMap((url) => jobs.get(contentHashOf(url) ?? '') ?? [])),
      ].map((job) => job.settled);
      if (pending.length === 0) return Promise.resolve('settled');
      if (signal?.aborted) return Promise.resolve('aborted');
      return new Promise<CaptionWait>((resolve) => {
        const finish = (result: CaptionWait) => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(result);
        };
        const onAbort = () => finish('aborted');
        const timer = setTimeout(() => finish('timeout'), waitMs);
        signal?.addEventListener('abort', onAbort, { once: true });
        void Promise.all(pending).then(() => finish('settled'));
      });
    },

    async close() {
      closed = true;
      // 排着的丢掉；等它们的马上有结果
      for (const job of queue.splice(0)) {
        jobs.delete(job.hash);
        job.settle();
      }
      closing.abort();
      await Promise.all(running);
    },
  };
  return captioner;
}
