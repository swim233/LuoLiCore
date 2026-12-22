import { formatRef, imageSize, parseRef, type Logger } from '../../core/index.js';
import { FetchError, type FetchResponse, type Requester } from '../../net/index.js';
import {
  recognizeDownload,
  extensionsOf,
  isDynamicPageExtension,
  isKnownExtension,
  movieDuration,
  movieSize,
  telegramSendOf,
} from './file-kind.js';
import {
  dispositionFileName,
  extensionOf,
  sanitizeFileName,
  urlFileName,
  withExtension,
} from './file-name.js';
import type { SavedFiles } from './saved-files.js';
import type { FailedUrl, PreparedFile, SavedFile, UrlPreparation } from './types.js';

// 网址的准备（send_file、worker 的 save_file，ADR-0024）：经安全请求下载、认类型、取文件名、算合计。不投递，不存。
// send_file 还收 worker 存的文件的编号，和网址混着填，在这里一起算合计

/** 单个文件最多多少字节 */
export const maxFileBytes = 50 * 1024 * 1024;
/** 一次调用合计最多多少字节 */
const maxTotalBytes = 100 * 1024 * 1024;
/**
 * 一次调用里所有下载合起来最多读多少字节：合计的上限加一个文件的上限。同时下载时内存里最多留这么多，
 * 读完的再照先后算合计
 */
const maxReadBytes = maxTotalBytes + maxFileBytes;
/** 每个网址下载的时限（毫秒）：从发出请求到读完正文，含跳转与换 User-Agent 重发 */
const downloadTimeoutMs = 120_000;

/** 没准备成的原因（发给模型的原文，用户审过） */
export const downloadReasons = {
  invalidUrl: '网址无效',
  blocked: '不能访问内网地址',
  http: (status: number) => `下载失败（HTTP ${status}）`,
  network: '下载失败：网络错误',
  timeout: '下载超时',
  webpage: '网址指向网页，不是文件；请用 fetch 读取',
  unsupported: '不支持此类型的文件',
  tooLarge: '文件超过 50 MB',
  overTotal: '超出一次合计 100 MB 的上限',
} as const;

/**
 * 编号认不出文件的原因，写成「文件 #5e1b90 不存在或已过期」（.grill/worker/brief-r4.md 的 Q6）：没有、过期、别的会话的、
 * 文件不在了，不分是哪一种
 */
export const noSuchFile = '不存在或已过期';

/** 每个网址下载完的那一行日志里的结果 */
export type DownloadOutcome =
  | 'ok'
  | 'blocked'
  | 'http'
  | 'network'
  | 'timeout'
  | 'too-large'
  | 'webpage'
  | 'unsupported'
  | 'over-total'
  | 'aborted';

/**
 * 去掉首尾空白；没写协议的（example.com/a、www.example.com）补成 https，以 // 开头的（省略协议的写法）补成
 * https: 加原文；只认 http、https。
 * 给出补上协议以后的写法（给她看）和解析好的网址（去重、下载用）；拼不出网址、协议不对时为 undefined
 */
export function normalizeUrl(raw: string): { text: string; url: URL } | undefined {
  const trimmed = raw.trim();
  if (trimmed === '') return undefined;
  // 冒号后面是数字的是端口（example.com:8080），不是协议
  const text = /^[a-z][a-z\d+.-]*:(?!\d)/i.test(trimmed)
    ? trimmed
    : trimmed.startsWith('//')
      ? `https:${trimmed}`
      : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? { text, url } : undefined;
}

/**
 * 准备她给的网址（个数由工具检查）：
 * - 补全、检查网址（见 normalizeUrl），不对的原因是「网址无效」；补全以后相同的（片段不算）只算一个，留第一次出现的
 *   位置；
 * - 各网址同时下载（见 downloadOne）。所有下载合起来读到的字节数会超过 150 MB（maxReadBytes）时，停掉还在进行的
 *   下载，它们的原因是「超出一次合计 100 MB 的上限」；
 * - 全部下载、检查完才算合计：读完的照她给的先后累加，会让合计超过 100 MB 的那一个跳过（原因同上），接着看下一个，
 *   后面加上还不超的照样准备好。
 * 给了 saved 时，能认成编号的（见核心的 parseRef）当作编号：重复的只算一个；大小照记着的，和下载好的一起照先后累加，
 * 放得下的才读进内存。没有给时（worker 的 save_file）照网址处理。
 * 被中止（signal：核心的中止、工具超时）时抛出安全请求的中止错误，不算某个网址的原因。
 * 每个网址下载完记一行日志 send_file.download（给了 logger 时），不记网址和文件名
 */
export async function prepareUrls(
  urls: readonly string[],
  {
    requester,
    signal,
    logger,
    timeoutMs = downloadTimeoutMs,
    saved,
  }: {
    requester: Requester;
    signal?: AbortSignal;
    logger?: Logger;
    /** 每个网址下载的时限，默认 downloadTimeoutMs（测试里改短） */
    timeoutMs?: number;
    /** 找这个会话里 worker 存的文件，读它的内容 */
    saved?: { find(ref: string): SavedFile | undefined; read: SavedFiles['read'] };
  },
): Promise<UrlPreparation> {
  signal?.throwIfAborted();
  const failed: FailedUrl[] = [];
  const pending: Array<{ index: number; text: string; url: URL }> = [];
  const stored: Array<{ index: number; url: string; saved: SavedFile; bytes: number }> = [];
  const seen = new Set<string>();
  urls.forEach((raw, index) => {
    const ref = saved && parseRef(raw);
    if (ref !== undefined) {
      const url = formatRef(ref);
      if (seen.has(url)) return;
      seen.add(url);
      const file = saved!.find(ref);
      if (file) stored.push({ index, url, saved: file, bytes: file.bytes });
      else failed.push({ index, url, reason: noSuchFile });
      return;
    }
    const normalized = normalizeUrl(raw);
    if (!normalized) {
      failed.push({ index, url: raw.trim(), reason: downloadReasons.invalidUrl });
      return;
    }
    // 片段（# 之后）不发给服务器，只差片段的是同一个文件
    const key = new URL(normalized.url);
    key.hash = '';
    if (seen.has(key.href)) return;
    seen.add(key.href);
    pending.push({ index, ...normalized });
  });

  const budget = readBudget(maxReadBytes);
  const results = await Promise.all(
    pending.map((item) => downloadOne(item, { requester, signal, logger, timeoutMs, budget })),
  );

  const files: PreparedFile[] = [];
  let total = 0;
  for (const result of [...results, ...stored].sort((a, b) => a.index - b.index)) {
    if ('reason' in result) {
      failed.push(result);
      continue;
    }
    const { index, url } = result;
    if (total + result.bytes > maxTotalBytes) {
      failed.push({ index, url: url!, reason: downloadReasons.overTotal });
      continue;
    }
    if ('saved' in result) {
      signal?.throwIfAborted();
      const data = await saved!.read(result.saved);
      if (!data) {
        failed.push({ index, url: result.url, reason: noSuchFile });
        continue;
      }
      const { ref, ...file } = result.saved;
      files.push({ ...file, index, data, url: formatRef(ref) });
    } else {
      files.push(result);
    }
    total += result.bytes;
  }
  failed.sort((a, b) => a.index - b.index);
  return { files, failed };
}

/** 几个同时进行的下载共用的读取额度 */
type ReadBudget = {
  /** 一个下载开始：给它一个停下用的控制器（额度已经用完时是已经停下的） */
  start(): AbortController;
  /** 一个下载读完了（或结束了）：之后不会再被停掉 */
  end(stop: AbortController): void;
  /** 读到了这么多字节；合起来超过上限时停掉还在进行的下载 */
  add(bytes: number): void;
};

function readBudget(limit: number): ReadBudget {
  let read = 0;
  const active = new Set<AbortController>();
  return {
    start() {
      const stop = new AbortController();
      if (read > limit) stop.abort();
      else active.add(stop);
      return stop;
    },
    end: (stop) => active.delete(stop),
    add(bytes) {
      read += bytes;
      if (read <= limit) return;
      for (const stop of active) stop.abort();
      active.clear();
    },
  };
}

/**
 * 下载、检查一个网址：经安全请求（防内网、跟随跳转最多 5 次、默认的 User-Agent），时限 timeoutMs。
 * 读到的字节数算进共用的额度（budget），额度用完时被停掉的原因是「超出一次合计 100 MB 的上限」。
 * 2xx 以外是「下载失败（HTTP 状态码）」；Content-Length 写着超过 50 MB 的不读，读的时候超过 50 MB 就停下，
 * 都是「文件超过 50 MB」；再认类型（见 recognizeDownload）、取文件名，算宽高、时长、Telegram 的发法
 */
async function downloadOne(
  item: { index: number; text: string; url: URL },
  {
    requester,
    signal,
    logger,
    timeoutMs,
    budget,
  }: {
    requester: Requester;
    signal?: AbortSignal;
    logger?: Logger;
    timeoutMs: number;
    budget: ReadBudget;
  },
): Promise<PreparedFile | FailedUrl> {
  const stop = budget.start();
  try {
    return await download(item, { requester, signal, logger, timeoutMs, budget, stop });
  } finally {
    budget.end(stop);
  }
}

async function download(
  item: { index: number; text: string; url: URL },
  {
    requester,
    signal,
    logger,
    timeoutMs,
    budget,
    stop,
  }: {
    requester: Requester;
    signal?: AbortSignal;
    logger?: Logger;
    timeoutMs: number;
    budget: ReadBudget;
    stop: AbortController;
  },
): Promise<PreparedFile | FailedUrl> {
  const startedAt = Date.now();
  const log = (outcome: DownloadOutcome, fields: object = {}) =>
    logger?.info({ outcome, ...fields, durationMs: Date.now() - startedAt }, 'send_file.download');
  const fail = (outcome: DownloadOutcome, reason: string, fields: object = {}): FailedUrl => {
    log(outcome, fields);
    return { index: item.index, url: item.text, reason };
  };
  const overTotal = () => fail('over-total', downloadReasons.overTotal);
  /** 安全请求抛的错：被中止照原样抛出，被额度停掉的是超出合计，别的换成原因 */
  const failure = (error: unknown): FailedUrl => {
    if (signal?.aborted) {
      log('aborted');
      throw error;
    }
    if (stop.signal.aborted) return overTotal();
    if (error instanceof FetchError && error.kind === 'aborted') {
      log('aborted');
      throw error;
    }
    if (error instanceof FetchError && error.kind === 'blocked') {
      return fail('blocked', downloadReasons.blocked);
    }
    if (error instanceof FetchError && error.kind === 'timeout') {
      return fail('timeout', downloadReasons.timeout);
    }
    return fail('network', downloadReasons.network, {
      errorType: error instanceof FetchError ? error.kind : 'unknown',
    });
  };

  let response: FetchResponse;
  try {
    // 要的是文件本身：不偏好 Markdown、网页
    response = await requester.get(item.url, {
      signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
      timeoutMs,
      headers: { accept: '*/*' },
    });
  } catch (error) {
    return failure(error);
  }
  if (response.status < 200 || response.status > 299) {
    await discard(response);
    return fail('http', downloadReasons.http(response.status), { status: response.status });
  }
  const declared = declaredBytes(response);
  if (declared !== undefined && declared > maxFileBytes) {
    await discard(response);
    return fail('too-large', downloadReasons.tooLarge);
  }
  let body: { bytes: Uint8Array; truncated: boolean };
  try {
    body = await response.bytes({ maxBytes: maxFileBytes, onData: budget.add });
  } catch (error) {
    return failure(error);
  }
  // 读完了，之后别的下载用完额度时不再停它；最后一块正好让额度超出的，读完了也算被停掉
  budget.end(stop);
  if (stop.signal.aborted) return overTotal();
  if (body.truncated) return fail('too-large', downloadReasons.tooLarge);
  const data = body.bytes;

  const dispositionName = dispositionFileName(response.headers.get('content-disposition'));
  const rawName = dispositionName ?? urlFileName(response.url);
  const cleanName = rawName === undefined ? undefined : sanitizeFileName(rawName);
  const nameExtension = cleanName === undefined ? undefined : extensionOf(cleanName);
  // 文件名取自网址、最后一段是动态网页（export.php?format=csv）时，扩展名说明不了文件的类型：当作没有，文本照
  // 服务器报的类型认；二进制照旧按内容认（这几个扩展名本来就挑不出类型），名字里的扩展名照样换掉
  const extension =
    nameExtension !== undefined &&
    dispositionName === undefined &&
    isDynamicPageExtension(nameExtension)
      ? undefined
      : nameExtension;
  const type = recognizeDownload({
    data,
    ...(extension !== undefined ? { extension } : {}),
    ...(response.mimeType ? { declaredType: response.mimeType } : {}),
  });
  if (type === 'webpage') return fail('webpage', downloadReasons.webpage, { bytes: data.length });
  if (type === 'unsupported') {
    return fail('unsupported', downloadReasons.unsupported, { bytes: data.length });
  }

  const name = withExtension(cleanName, {
    standard: type.extension,
    accepted: extensionsOf(type),
    replaceable: isKnownExtension,
  });
  // 宽高：图片照图片读；MP4、MOV 读视频轨显示的宽高（WebM 不读）
  const movie = type.mediaType === 'video/mp4' || type.mediaType === 'video/quicktime';
  const size = type.category === 'image' ? imageSize(data) : movie ? movieSize(data) : undefined;
  const duration = movie ? movieDuration(data) : undefined;
  log('ok', { bytes: data.length, mediaType: type.mediaType });
  return {
    index: item.index,
    name,
    mediaType: type.mediaType,
    category: type.category,
    bytes: data.length,
    data,
    ...(size ? { width: size.width, height: size.height } : {}),
    ...(duration === undefined ? {} : { duration }),
    send: telegramSendOf({ mediaType: type.mediaType, bytes: data.length, ...size }),
    url: item.text,
  };
}

/**
 * Content-Length 写的字节数；没写、写错了、响应压缩过（Content-Length 是压缩后的大小）时为 undefined
 */
function declaredBytes(response: FetchResponse): number | undefined {
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  if (encoding && encoding !== 'identity') return undefined;
  const value = response.headers.get('content-length');
  const length = value === null ? NaN : Number(value);
  return Number.isSafeInteger(length) && length >= 0 ? length : undefined;
}

/** 不读正文、释放连接；出错（如已被中止）不管 */
async function discard(response: FetchResponse): Promise<void> {
  try {
    await response.discard();
  } catch {
    // 释放连接失败不影响结果
  }
}
