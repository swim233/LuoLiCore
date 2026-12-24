import { createHash } from 'node:crypto';
import { APICallError, type LanguageModelMiddleware } from 'ai';
import { fileTypeOf, imageUrlOf } from './files.js';
import type { Logger } from './logger.js';
import { providerName } from './model.js';
import { requestIdOf } from './request-id.js';
import type { FileRefImage } from './request-log/body.js';
import { withFileRefs } from './request-log/capture.js';
import type { FileUpload, Storage } from './storage/types.js';
import { withUserAgent } from './user-agent.js';

// 通过 Files API 发送图片（开关开着时；关着时这里一样都不用，请求和没有这一项时逐字节相同）：请求里要以原图发出的图先上传到
// 模型服务（POST {baseURL}/files），请求里只引用文件 id，不再每一步、每次重试都带着图片的数据。只省请求体的字节，
// token、缓存都不变（DeepSeek 实测，见 ADR-0033）。
//
// 文件 id 存在主库（file_uploads），按账号（base URL 加 API key 的哈希，不存 key）和图的内容哈希：同一张图在保留时间
// 内只传一次，重启以后照样用；离过期不到 1 小时的当作已过期，重新上传。同一张图同时有几个请求要传时共用一次上传。
// 上传失败（出错、超时、服务端没有这个接口）时这张图这一次照发数据，记一行 warn；下一张照样先试（用户定的）。
//
// 引用写在模型消息的文件部件上（provider 的 reference），provider 写成嵌套的写法，createModel 的 transformRequestBody
// 改成 DeepSeek 认的扁平写法（见 model.ts）。文件 id 过期、被删、换了账号时模型服务回 400（和拒收图片同一个状态码），
// 在这里先接住：删掉这次用到的 id，用图片的数据原样重发一次，不算拒收、不改「[图片无法读取]」的标记（见
// fileRefsMiddleware）。

/** 离过期还不到这么久（毫秒）的文件 id 当作已过期：长过一次回复，回复中途不会过期 */
export const expiryMarginMs = 60 * 60 * 1000;

/** 上传一张图最多等多久（毫秒）：比等首段的时限短，传不上去就照发数据 */
const uploadTimeoutMs = 20_000;

/** 账号的标识：base URL（去掉末尾的斜杠）加 API key 的 SHA-256（十六进制），不存 key 本身 */
export function accountOf(baseURL: string, apiKey: string | undefined): string {
  return createHash('sha256')
    .update(`${baseURL.replace(/\/+$/, '')}\n${apiKey ?? ''}`)
    .digest('hex');
}

/** 请求里的一张图：内容的 SHA-256、数据、媒体类型 */
export type UploadImage = { hash: string; data: Uint8Array; mediaType: string };

/** 一个账号的上传（见 createFileUploads） */
export type FileUploads = {
  /** 账号的标识（见 accountOf） */
  readonly account: string;
  /**
   * 这张图的文件 id：表里有、离过期还有 1 小时以上的直接给；没有、快过期的上传，记下再给（同一张图同时只传一次）。
   * 上传失败时为 undefined（记一行 warn），这一次照发数据。从不抛错
   */
  idOf(image: UploadImage): Promise<string | undefined>;
  /** 这几个文件 id 失效了（模型服务说不存在）：从表里删掉，下次要用时重新上传 */
  forget(fileIds: readonly string[]): Promise<void>;
};

/**
 * 一个账号的上传：地址、key、附加请求头同建模型对象的（不带会话请求头），有效期是保留时间（天）。fetch 默认全局的；
 * 测试里换成假的服务端
 */
export function createFileUploads({
  storage,
  baseURL,
  apiKey,
  headers,
  fetch,
  days,
  logger,
  timeoutMs = uploadTimeoutMs,
  now = Date.now,
}: {
  storage: Pick<Storage, 'fileUpload' | 'putFileUpload' | 'deleteFileUploads'>;
  baseURL: string;
  apiKey?: string;
  headers?: Readonly<Record<string, string>>;
  fetch?: typeof globalThis.fetch;
  /** 保留时间（天）：上传时的有效期 */
  days: number;
  logger: Logger;
  timeoutMs?: number;
  now?: () => number;
}): FileUploads {
  const account = accountOf(baseURL, apiKey);
  const url = `${baseURL.replace(/\/+$/, '')}/files`;
  const seconds = days * 24 * 60 * 60;
  const send = withUserAgent(fetch, headers);
  // 正在上传的，按图的内容哈希：同一张图同时只传一次
  const uploading = new Map<string, Promise<string | undefined>>();

  /** 发出上传一张图的请求 */
  function post(image: UploadImage): Promise<Response> {
    const form = new FormData();
    // 有效期两项一起给（都不给时文件永久有效）；过期时间照自己算的（见 fresh），不读回应里的 expires_at
    form.append('purpose', 'user_data');
    form.append('expires_after[anchor]', 'created_at');
    form.append('expires_after[seconds]', String(seconds));
    const extension = fileTypeOf(image.mediaType)?.extension ?? 'bin';
    form.append(
      'file',
      new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.mediaType }),
      `${image.hash}.${extension}`,
    );
    return send(url, {
      method: 'POST',
      headers: { ...headers, ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  /** 上传的回应里的文件 id；失败时抛错 */
  async function fileIdIn(response: Response): Promise<string> {
    if (!response.ok) {
      await response.body?.cancel();
      throw new UploadError(response.status);
    }
    const body = (await response.json()) as { id?: unknown };
    if (typeof body.id !== 'string' || body.id === '') throw new UploadError(response.status);
    return body.id;
  }

  async function fresh(image: UploadImage): Promise<string | undefined> {
    const stored = await storage.fileUpload(account, image.hash);
    if (stored && Date.parse(stored.expiresAt) - now() > expiryMarginMs) return stored.fileId;
    // 过期时间从开始上传算：不晚于模型服务那边的
    const startedAt = now();
    let requestId: { requestId?: string } = {};
    try {
      const response = await post(image);
      requestId = requestIdOf({ headers: response.headers });
      const fileId = await fileIdIn(response);
      const row: FileUpload = {
        account,
        hash: image.hash,
        fileId,
        expiresAt: new Date(startedAt + seconds * 1000).toISOString(),
      };
      await storage.putFileUpload(row);
      logger.info(
        {
          image: image.hash.slice(0, 8),
          bytes: image.data.length,
          ms: now() - startedAt,
          ...requestId,
        },
        'files.uploaded',
      );
      return fileId;
    } catch (error) {
      logger.warn(
        {
          image: image.hash.slice(0, 8),
          ...(error instanceof UploadError
            ? { status: error.status }
            : { errorType: error instanceof Error ? error.name : typeof error }),
          ...requestId,
        },
        'files.upload_failed',
      );
      return undefined;
    }
  }

  return {
    account,
    idOf(image) {
      let pending = uploading.get(image.hash);
      if (!pending) {
        pending = fresh(image)
          .catch((error: unknown) => {
            // 读写表出错：这一次照发数据
            logger.warn(
              {
                image: image.hash.slice(0, 8),
                errorType: error instanceof Error ? error.name : typeof error,
              },
              'files.upload_failed',
            );
            return undefined;
          })
          .finally(() => uploading.delete(image.hash));
        uploading.set(image.hash, pending);
      }
      return pending;
    },
    async forget(fileIds) {
      await storage.deleteFileUploads(account, fileIds);
    },
  };
}

/** 上传的回应不是 2xx，或者没有文件 id */
class UploadError extends Error {
  constructor(readonly status: number) {
    super(`上传失败（HTTP ${status}）`);
    this.name = 'UploadError';
  }
}

/**
 * 模型服务说文件 id 不存在：400 且消息里说这些文件 id 不存在、不在这个账号下（过期、被删、换了账号），或 422 的
 * invalid file_id（DeepSeek 实测的两种）
 */
function isFileIdError(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false;
  const text = `${error.message}\n${error.responseBody ?? ''}`;
  if (error.statusCode === 400) {
    return /file_ids?\b[\s\S]*(do(es)? not exist|not created under your account)/i.test(text);
  }
  return error.statusCode === 422 && /invalid file_id/i.test(text);
}

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type CallParams = Parameters<WrapStream>[0]['params'];
type FilePart = Extract<CallParams['prompt'][number]['content'][number], { type: 'file' }>;

/**
 * 请求里的图换成文件 id 的引用（套在模型外层的中间件，排在拒收图片的兜底和计数之间）：用户消息、工具结果里带着数据
 * 的图片部件，按内容哈希找文件 id（见 FileUploads 的 idOf），找到的换成引用，没找到的照发数据。等上传时这次请求被
 * 中止，照中止结束。
 * 请求返回文件 id 不存在（见 isFileIdError）时：这次用到的 id 全部从表里删掉，调 onExpired，用图片的数据原样立即
 * 重发一次；重发的结果（成功、出错）照原样交出，拒收图片的兜底照常接着处理。这次引用了哪些图带给请求记录（文件 id
 * 换回文件存储的地址，见 withFileRefs）
 */
export function fileRefsMiddleware({
  uploads,
  onExpired,
}: {
  uploads: FileUploads;
  /** 文件 id 失效、用数据重发之前：ids 是删掉的文件 id */
  onExpired: (ids: string[], error: unknown) => void;
}): LanguageModelMiddleware {
  return {
    wrapStream: async ({ params, model }) => {
      const images = new Map<string, UploadImage>();
      for (const part of fileParts(params)) {
        const image = imageOf(part);
        if (image && !images.has(image.hash)) images.set(image.hash, image);
      }
      if (images.size === 0) return model.doStream(params);
      const ids = new Map<string, string>();
      await abortable(
        Promise.all(
          [...images.values()].map(async (image) => {
            const id = await uploads.idOf(image);
            if (id !== undefined) ids.set(image.hash, id);
          }),
        ),
        params.abortSignal,
      );
      if (ids.size === 0) return model.doStream(params);
      const fileRefs = new Map<string, FileRefImage>();
      for (const [hash, id] of ids) {
        const { data, mediaType } = images.get(hash)!;
        const url = imageUrlOf({ data, mediaType });
        fileRefs.set(id, { ...(url ? { url } : {}), mediaType, bytes: data.length });
      }
      try {
        return await withFileRefs(fileRefs, () => model.doStream(withRefs(params, ids)));
      } catch (error) {
        if (!isFileIdError(error)) throw error;
        const used = [...ids.values()];
        await uploads.forget(used);
        onExpired(used, error);
        return model.doStream(params);
      }
    },
  };
}

/** 等 promise；signal 中止时以中止的原因结束（promise 照常在后台走完） */
async function abortable<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort!);
  }
}

/** 请求里用户消息、工具结果里的文件部件 */
function fileParts(params: CallParams): FilePart[] {
  return params.prompt.flatMap((message): FilePart[] => {
    if (message.role === 'user') {
      return message.content.filter((part): part is FilePart => part.type === 'file');
    }
    if (message.role !== 'tool') return [];
    return message.content.flatMap((part): FilePart[] =>
      part.type === 'tool-result' && part.output.type === 'content'
        ? (part.output.value.filter((item) => item.type === 'file') as FilePart[])
        : [],
    );
  });
}

// 算过的图（按部件的数据对象）：同一个部件找图、换引用时只算一次哈希
const computed = new WeakMap<object, UploadImage>();

/** 带着数据的图片部件里的图（内容哈希、数据、媒体类型）；别的部件为 undefined */
function imageOf(part: FilePart): UploadImage | undefined {
  if (!part.mediaType.startsWith('image/') || part.data.type !== 'data') return undefined;
  const cached = computed.get(part.data);
  if (cached) return cached;
  const raw = part.data.data;
  const data = typeof raw === 'string' ? Buffer.from(raw, 'base64') : raw;
  const hash = createHash('sha256').update(data).digest('hex');
  const image = { hash, data, mediaType: part.mediaType };
  computed.set(part.data, image);
  return image;
}

/** 请求的副本：ids 里有的图（按内容哈希）换成文件 id 的引用，别的不动 */
function withRefs(params: CallParams, ids: ReadonlyMap<string, string>): CallParams {
  const refer = <P extends { type: string }>(part: P): P => {
    if (part.type !== 'file') return part;
    const image = imageOf(part as unknown as FilePart);
    const id = image && ids.get(image.hash);
    if (id === undefined) return part;
    return { ...part, data: { type: 'reference', reference: { [providerName]: id } } };
  };
  return {
    ...params,
    prompt: params.prompt.map((message) => {
      if (message.role === 'user') return { ...message, content: message.content.map(refer) };
      if (message.role !== 'tool') return message;
      return {
        ...message,
        content: message.content.map((part) =>
          part.type === 'tool-result' && part.output.type === 'content'
            ? { ...part, output: { ...part.output, value: part.output.value.map(refer) } }
            : part,
        ),
      };
    }),
  };
}
