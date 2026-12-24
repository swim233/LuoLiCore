import { STATUS_CODES } from 'node:http';
import {
  APICallError,
  InvalidResponseDataError,
  JSONParseError,
  RetryError,
  StreamProviderError,
  TypeValidationError,
} from 'ai';
import { bodyError } from './errors.js';

// 请求模型失败属于哪一种：重不重试、是不是图的问题、worker 接不接着做、面板上怎么写、日志里的 failure，都照这里认的来

/**
 * 失败的种类，也是日志里 failure 字段的值：
 * - content-filter：内容过滤；
 * - balance：余额不足；
 * - auth：key 无效或无权限（401、403）；
 * - not-found：地址或模型有误（404）；
 * - rate-limit：请求过于频繁（429）；
 * - server：服务出错（5xx）；
 * - unreachable：连不上，请求没拿到回应；
 * - timeout：核心自己的超时；
 * - interrupted：开始返回以后出错，又不属于上面任何一种；
 * - other：别的，包括不是模型服务的错（提示词文件有误、读写库出错等）
 */
export type FailureKind =
  | 'content-filter'
  | 'balance'
  | 'auth'
  | 'not-found'
  | 'rate-limit'
  | 'server'
  | 'unreachable'
  | 'timeout'
  | 'interrupted'
  | 'other';

export type Failure = {
  kind: FailureKind;
  /** 错误对象上的状态码，400 到 599 才有；说明的文字里碰巧出现的数字不算 */
  statusCode?: number;
};

const filterWords = ['content_filter', 'content_policy_violation'];
const quotaCodes = ['insufficient_quota', 'insufficient_user_quota'];

/**
 * 从错误认出失败的种类。先看内容过滤，再看余额，再看状态码：网关把几家的错误转成自己的，状态码不一定对得上。
 * 重试过的看最后一次的。streaming：这是模型的流里报的错，还没经过 SDK 整理（中间件看到的），可能只是一个普通的对象
 */
export function failureOf(error: unknown, { streaming = false } = {}): Failure {
  if (RetryError.isInstance(error)) return failureOf(error.lastError, { streaming });
  if (error instanceof DOMException && error.name === 'TimeoutError') return { kind: 'timeout' };
  if (!streaming && !isServiceError(error)) {
    return { kind: isBrokenOutput(error) ? 'interrupted' : 'other' };
  }
  const { message, code, type, statusCode } = saidBy(error);
  return {
    kind: kindOf(message, [code, type], statusCode) ?? restOf(error, streaming),
    ...(statusCode === undefined ? {} : { statusCode }),
  };
}

/** 被模型服务的内容过滤拒绝 */
export const isContentFilter = (error: unknown): boolean =>
  failureOf(error).kind === 'content-filter';

/** 按说明、code 和 type、状态码认；都认不出时为 undefined */
function kindOf(
  message: string,
  labels: readonly string[],
  statusCode: number | undefined,
): FailureKind | undefined {
  const text = message.toLowerCase();
  if (filterWords.some((word) => [text, ...labels].some((item) => item.includes(word)))) {
    return 'content-filter';
  }
  if (
    statusCode === 402 ||
    labels.some((label) => quotaCodes.includes(label)) ||
    text.trim() === 'insufficient balance'
  ) {
    return 'balance';
  }
  if (statusCode === undefined) return undefined;
  if (statusCode === 401 || statusCode === 403) return 'auth';
  if (statusCode === 404) return 'not-found';
  if (statusCode === 429) return 'rate-limit';
  return statusCode >= 500 ? 'server' : undefined;
}

/** 说明、状态码都认不出的：没拿到回应的是连不上，开始返回以后的是输出中断 */
function restOf(error: unknown, streaming: boolean): FailureKind {
  if (streaming || !APICallError.isInstance(error)) return 'interrupted';
  if (error.statusCode === undefined) return 'unreachable';
  // 开始返回以后连接断了，错误带的是成功的状态码
  return error.statusCode < 300 ? 'interrupted' : 'other';
}

/** 模型服务回的错误，或者没连上它 */
const isServiceError = (error: unknown): error is APICallError | StreamProviderError =>
  APICallError.isInstance(error) || StreamProviderError.isInstance(error);

/** 输出读不懂、没说完就结束了：SDK 读模型的流时给出的几种 */
const isBrokenOutput = (error: unknown): boolean =>
  JSONParseError.isInstance(error) ||
  TypeValidationError.isInstance(error) ||
  InvalidResponseDataError.isInstance(error);

/**
 * 对方说了什么：说明、小写的 code 和 type、出错的状态码。请求阶段的取响应体里的；流里报的取错误对象上的，状态码可能写在
 * code 里（SDK 整理时也这样认）。对方没写说明时，SDK 拿 HTTP 的原因短语（「Bad Request」）充数，不算说明
 */
function saidBy(error: unknown): {
  message: string;
  code: string;
  type: string;
  statusCode: number | undefined;
} {
  const fields = (typeof error === 'object' && error !== null ? error : {}) as Record<
    'message' | 'code' | 'type' | 'statusCode',
    unknown
  >;
  const statusCode = [fields.statusCode, fields.code]
    .map(Number)
    .find((code) => Number.isInteger(code) && code >= 400 && code <= 599);
  const label = (value: unknown) => String(value ?? '').toLowerCase();
  let message = typeof fields.message === 'string' ? fields.message : String(error);
  if (!APICallError.isInstance(error)) {
    return { message, code: label(fields.code), type: label(fields.type), statusCode };
  }
  const body = bodyError(error.responseBody);
  if (typeof body?.message === 'string' && body.message.trim() !== '') message = body.message;
  else if (message === STATUS_CODES[error.statusCode ?? 0]) message = '';
  return { message, code: label(body?.code), type: label(body?.type), statusCode };
}

/**
 * 回复失败时给人看的一句话（用户定的字）。不是模型服务的错写它自己的说明；对方的说明只取第一行，里面可能有密钥，
 * 由核心服务抹掉
 */
export function failureText(error: unknown): string {
  if (RetryError.isInstance(error)) return failureText(error.lastError);
  const { kind, statusCode } = failureOf(error);
  switch (kind) {
    case 'content-filter':
      return '内容被模型服务拒绝';
    case 'balance':
      return '模型服务余额不足';
    case 'auth':
      return 'API key 无效或无权限';
    case 'not-found':
      return '接口地址或模型有误';
    case 'rate-limit':
      return '请求过于频繁';
    case 'server':
      return `模型服务出错（${statusCode}）`;
    case 'unreachable':
      return '无法连接模型服务';
    case 'timeout':
    case 'interrupted':
    case 'other': {
      if (!isServiceError(error)) return error instanceof Error ? error.message : String(error);
      const line = saidBy(error).message.trim().split(/\r?\n/, 1)[0]!.trim();
      if (statusCode === undefined) return line;
      return `请求失败（${statusCode}）${line && `：${line}`}`;
    }
  }
}

/**
 * 请求阶段的错误该不该重试，SDK 照错误上的 isRetryable 决定。有两种和它认的不一样，换一个改了这一项的错误：内容过滤要
 * 重试（同样的内容隔几秒再发，有时能通过），余额不足不重试（有的服务回 429）。别的原样返回
 */
export function withRetryRule(error: unknown): unknown {
  if (!APICallError.isInstance(error)) return error;
  const { kind } = failureOf(error);
  const isRetryable =
    kind === 'content-filter' ? true : kind === 'balance' ? false : error.isRetryable;
  if (isRetryable === error.isRetryable) return error;
  const {
    message,
    cause,
    url,
    requestBodyValues,
    statusCode,
    responseHeaders,
    responseBody,
    data,
  } = error;
  return new APICallError({
    message,
    cause,
    url,
    requestBodyValues,
    statusCode,
    responseHeaders,
    responseBody,
    data,
    isRetryable,
  });
}
