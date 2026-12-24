import {
  fileTypesMatching,
  isStickerMotion,
  isSupportedImage,
  type NewFile,
} from '../core/index.js';
import { downloadFailure, type DownloadFailure } from './adapter.js';
import type { Clock } from './arrivals.js';
import { untilAborted } from './transport.js';

/* 下载收到的图片、贴纸的原文件。记下消息之前先试一小会儿（load、loadReceived），没拿到的照旧记占位，交给后台接着试
   （late-images.ts）。两处的次数连着算：第一次失败以后隔 1、2、4、8……秒再试。
   记下之前不能久等：等这条消息的那一轮从收到算起最多等 20 秒（见 arrivals.ts），过了就先回了，图记下以后又回一次。 */

/** 几个定死的数（毫秒、次数）；测试里调小 */
export type DownloadTiming = {
  /** 记下消息之前：一次尝试（取文件地址加下载）最多多久 */
  attemptMs: number;
  /** 记下消息之前：一个文件连同几次尝试最多多久 */
  receiveMs: number;
  /** 记下消息之前：赶在等它的上限之前多久收尾，给写进历史留时间 */
  reserveMs: number;
  /**
   * 等不起的时候也下载这么久，不然好好的图也变成占位：上限快到了、已经过了的消息（排在别的后面处理得晚），和
   * troubleMs 之内刚有文件没拿到的
   */
  leastMs: number;
  /**
   * 刚有文件没拿到，之后这么久里开始下载的都只等 leastMs：网络坏着时，分开发的几张图一张张处理，每张都等满的话，她很久
   * 才回，还会回好几次
   */
  troubleMs: number;
  /** 后台的一次尝试最多多久：没有人等，大文件、慢的时候也要下得完 */
  lateAttemptMs: number;
  /** 第一次失败以后隔多久再试，之后每次翻倍 */
  waitMs: number;
  /** 一轮里最多重试几次 */
  retries: number;
  /** 一轮都不成以后：从第一次失败起，每过这么久再来一轮，最多几轮 */
  roundMs: number;
  rounds: number;
};

export const defaultTiming: Readonly<DownloadTiming> = Object.freeze({
  attemptMs: 8_000,
  receiveMs: 15_000,
  reserveMs: 1_000,
  leastMs: 3_000,
  troubleMs: 30_000,
  lateAttemptMs: 30_000,
  waitMs: 1_000,
  retries: 10,
  roundMs: 24 * 60 * 60_000,
  rounds: 3,
});

/** 系统的时钟。计时不 unref：退出时要等的下载正隔着一会儿，进程不能先走了 */
export const downloadClock: Clock = {
  now: () => Date.now(),
  later(fn, ms) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

/** 要下载后作为图片交给模型的文件 */
export type ImageRef = {
  kind: 'photo' | 'sticker' | 'document';
  fileId: string;
  /** 这个文件不变的标识，贴纸才有：同一张贴纸不重复下载（照片、图片文件很少再来一次，不记） */
  uniqueId?: string;
  /** 声明的类型，下载到的内容要对得上；没有时（贴纸的缩略图）按下载到的内容认 */
  mediaType?: string;
  /** 字节数，Telegram 给出时才有 */
  size?: number;
  /** 下载到的内容不是这种图片（伪造或损坏）时记的占位 */
  fallback: string;
  /** 贴纸自带的 emoji（Telegram 给了才有） */
  emoji?: string;
  /**
   * 动态、视频贴纸才有：贴纸的原文件。模型看不了它，这张图是它的静态缩略图；原文件另外存下来给面板播放。没有图可用时
   * 照旧当它是一张看不了的贴纸：下载失败也记 fallback（「[贴纸 😂]」），被回复时内容里写的也是它
   */
  motion?: MotionRef;
};

/** 动态贴纸（.tgs）、视频贴纸（.webm）的原文件 */
export type MotionRef = { fileId: string; uniqueId?: string; mediaType: string; size?: number };

/** 动态、视频贴纸的原文件超过它就不存 */
export const maxMotionBytes = 1024 * 1024;

const downloadFailed = '[图片下载失败]';

/**
 * 下载好的一张图：贴纸带上 sticker（连同自带的 emoji、动态和视频贴纸的原文件），交给核心时标明是贴纸；相册里的
 * 带上 platformMessageId（它来自哪一条），核心据此认出别人回复的是相册里的哪一张
 */
export type LoadedImage = NewFile & {
  sticker?: { emoji?: string; motion?: NewFile };
  platformMessageId?: string;
};

/** 没下载到、过一会儿再试可能会好的：这一轮已经失败了几次、第一次是什么时候、下次什么时候试（毫秒） */
export type Attempts = { failures: number; firstFailedAt: number; nextAt: number };

/** 要补的一个文件：消息里的第几张图（见核心的 MissingImage）和它来自相册的哪一条，或者贴纸的原文件 */
export type LateFile =
  | { kind: 'image'; at: number; image: ImageRef; platformMessageId?: string }
  | { kind: 'motion'; motion: MotionRef };

/** 失败了几次、后台还试不试（日志用） */
export type FailureReport = Pick<DownloadFailure, 'reason' | 'status'> & {
  attempts: number;
  retrying: boolean;
};

/**
 * 贴纸的原文件没存的原因：下载失败、超过 maxMotionBytes、内容不是这种文件（后两种不再试）。size 是字节数（下载到了的是
 * 实际的，否则是 Telegram 说的，有时没有）
 */
export type MotionFailure = Omit<Partial<FailureReport>, 'reason'> & {
  reason: FailureReport['reason'] | 'mismatch';
  size?: number;
};

export type Download = (fileId: string, signal: AbortSignal) => Promise<Uint8Array>;

/**
 * 最近下载得怎么样：记下消息之前没拿到一个文件时，failedAt 是那一刻；之后拿到了任何一个（后台补到的也算）就清掉。
 * 再试也一样的失败（file_id 不对等）不算，那时 Telegram 是连得上的。接收和后台补图共用一份
 */
export type DownloadHealth = { failedAt?: number };

/** 下载图片要用的：下载，下载失败、内容不是图片时报告 */
export type Loader = {
  download: Download;
  /** 按 uniqueId 取以前存下的贴纸，没有、读不出来时是 undefined */
  stored?: (uniqueId: string) => Promise<Uint8Array | undefined>;
  /** 最晚到什么时候（毫秒的时刻），不管试了几次；没有时只看 receiveMs */
  until?: number;
  health?: DownloadHealth;
  onDownloadFailed: (image: ImageRef, failure: FailureReport) => void;
  /** 下载到的内容不是声明的图片；bytes 为实际字节数 */
  onImageRejected: (image: ImageRef, bytes: number) => void;
  /** 缩略图收下了、贴纸的原文件没存 */
  onMotionFailed: (failure: MotionFailure) => void;
  /** 默认是 defaultTiming */
  timing?: Partial<DownloadTiming>;
};

/** 一个文件下载到了，或者怎么失败的 */
export type Fetched = { data: Uint8Array } | { failure: DownloadFailure };

/** 同 Fetched，失败时连同下次什么时候试 */
export type Tried = { data: Uint8Array } | { failure: DownloadFailure; attempts: Attempts };

/**
 * 取一个文件，试一次，最多 ms 毫秒；存过的贴纸不下载。signal 中止时抛出它的原因
 */
export async function fetchOnce(
  { fileId, uniqueId }: { fileId: string; uniqueId?: string },
  {
    download,
    stored,
    health,
    clock,
    ms,
    signal,
  }: Pick<Loader, 'download' | 'stored' | 'health'> & {
    clock: Clock;
    ms: number;
    signal?: AbortSignal;
  },
): Promise<Fetched> {
  const known = uniqueId === undefined ? undefined : await stored?.(uniqueId);
  if (known) return { data: known };
  const limit = new AbortController();
  const cancel = clock.later(() => limit.abort(new Error('下载过了时限')), ms);
  const ending = signal ? AbortSignal.any([signal, limit.signal]) : limit.signal;
  try {
    const data = await untilAborted(download(fileId, ending), ending);
    delete health?.failedAt;
    return { data };
  } catch (error) {
    signal?.throwIfAborted();
    if (limit.signal.aborted) return { failure: { reason: 'timeout', retry: true } };
    return { failure: downloadFailure(error) };
  } finally {
    cancel();
  }
}

/** 连着失败了 failures 次以后，隔多久再试；Telegram 说了要等更久的照它的 */
export function waitAfter(
  failures: number,
  { retryAfterMs = 0 }: Pick<DownloadFailure, 'retryAfterMs'>,
  { waitMs }: DownloadTiming,
): number {
  return Math.max(waitMs * 2 ** (failures - 1), retryAfterMs);
}

/** 记下消息之前取一个文件：失败了隔一会儿再试，到不了下一次时就不等了 */
async function fetchSoon(
  file: { fileId: string; uniqueId?: string },
  loader: Loader,
  signal?: AbortSignal,
): Promise<Tried> {
  const timing = { ...defaultTiming, ...loader.timing };
  const clock = downloadClock;
  const { health = {} } = loader;
  const start = clock.now();
  const trouble = health.failedAt !== undefined && start - health.failedAt < timing.troubleMs;
  const until = Math.min(
    start + (trouble ? timing.leastMs : timing.receiveMs),
    loader.until ?? Infinity,
  );
  let failure: DownloadFailure = { reason: 'timeout', retry: true };
  const attempts: Attempts = { failures: 0, firstFailedAt: start, nextAt: start };
  while (attempts.nextAt < until) {
    const pause = attempts.nextAt - clock.now();
    if (pause > 0) await new Promise<void>((resolve) => clock.later(resolve, pause));
    signal?.throwIfAborted();
    const ms = Math.min(timing.attemptMs, until - clock.now());
    const got = await fetchOnce(file, { ...loader, clock, ms, signal });
    if ('data' in got) return got;
    ({ failure } = got);
    const now = clock.now();
    if (attempts.failures === 0) attempts.firstFailedAt = now;
    attempts.failures += 1;
    attempts.nextAt = now + waitAfter(attempts.failures, failure, timing);
    if (!failure.retry) break;
  }
  if (failure.retry && attempts.failures > 0) health.failedAt = clock.now();
  return { failure, attempts };
}

/** 没拿到的一张图：正文里替它写的占位；以后再试可能会好时带上 attempts */
export type FailedImage = { placeholder: string; attempts?: Attempts };

/**
 * 下载一张图片、按内容核对格式。成了是附件；没下载到时占位是「[图片下载失败]」（动态、视频贴纸的缩略图是它的 fallback），
 * 不是这种图片时是它的 fallback。late：没下载到的后台还试不试（只给日志）
 */
export async function load(
  image: ImageRef,
  loader: Loader,
  { late }: { late: boolean },
): Promise<LoadedImage | FailedImage> {
  const got = await fetchSoon(image, loader);
  if ('failure' in got) {
    const { failure, attempts } = got;
    loader.onDownloadFailed(image, reportOf(failure, attempts, late));
    return {
      placeholder: image.motion ? image.fallback : downloadFailed,
      ...(failure.retry ? { attempts } : {}),
    };
  }
  const loaded = checkImage(image, got.data);
  if (loaded) return loaded;
  loader.onImageRejected(image, got.data.length);
  return { placeholder: image.fallback };
}

const reportOf = (
  { reason, status, retry }: DownloadFailure,
  { failures }: Attempts,
  late = true,
): FailureReport => ({
  reason,
  ...(status === undefined ? {} : { status }),
  attempts: failures,
  retrying: retry && late,
});

/**
 * 下载收到的消息里的一张图（见 load）。动态、视频贴纸同时下载原文件，一起交给核心存；原文件没拿到时报告给
 * onMotionFailed，图照收，以后再试可能会好时带上 motionAttempts。图没拿到时原文件也不要，不等它
 */
export async function loadReceived(
  image: ImageRef,
  loader: Loader,
): Promise<{ image: LoadedImage | FailedImage; motionAttempts?: Attempts }> {
  const unwanted = new AbortController();
  const downloading =
    image.motion && loadMotion(image.motion, (file) => fetchSoon(file, loader, unwanted.signal));
  // 图没拿到时不等它，它以中止结束
  downloading?.catch(() => {});
  const loaded = await load(image, loader, { late: true });
  if ('placeholder' in loaded) {
    unwanted.abort();
    return { image: loaded };
  }
  if (!downloading) return { image: loaded };
  const motion = await downloading;
  if ('file' in motion) {
    return { image: { ...loaded, sticker: { ...loaded.sticker, motion: motion.file } } };
  }
  loader.onMotionFailed(motion.failure);
  return { image: loaded, ...(motion.attempts ? { motionAttempts: motion.attempts } : {}) };
}

/** 下载（怎么下载由 fetch 定）、核对贴纸的原文件。以后再试可能会好时带上 attempts */
export async function loadMotion(
  motion: MotionRef,
  fetch: (file: MotionRef) => Promise<Tried>,
): Promise<{ file: NewFile } | { failure: MotionFailure; attempts?: Attempts }> {
  const { size } = motion;
  // Telegram 说了太大的不用下载
  if (size !== undefined && size > maxMotionBytes)
    return { failure: { reason: 'too-large', size } };
  const got = await fetch(motion);
  if ('data' in got) return checkMotion(motion, got.data);
  const { failure, attempts } = got;
  return {
    failure: { ...reportOf(failure, attempts), size },
    ...(failure.retry ? { attempts } : {}),
  };
}

/** 按内容核对下载到的图：成了是附件，贴纸标明是贴纸、带着自带的 emoji；不是这种图片时没有 */
export function checkImage(image: ImageRef, data: Uint8Array): LoadedImage | undefined {
  const mediaType =
    image.mediaType ??
    fileTypesMatching(data).find(({ category }) => category === 'image')?.mediaType;
  if (mediaType === undefined || !isSupportedImage({ data, mediaType })) return undefined;
  if (image.kind !== 'sticker') return { data, mediaType };
  return { data, mediaType, sticker: image.emoji === undefined ? {} : { emoji: image.emoji } };
}

/** 核对下载到的原文件：超过上限、不是这种文件的不能存 */
export function checkMotion(
  { mediaType }: MotionRef,
  data: Uint8Array,
): { file: NewFile } | { failure: MotionFailure } {
  const size = data.length;
  if (size > maxMotionBytes) return { failure: { reason: 'too-large', size } };
  if (!isStickerMotion({ data, mediaType })) return { failure: { reason: 'mismatch', size } };
  return { file: { data, mediaType } };
}
