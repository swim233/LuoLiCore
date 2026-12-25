import { STATUS_CODES } from 'node:http';
import {
  APICallError,
  InvalidResponseDataError,
  JSONParseError,
  RetryError,
  StreamProviderError,
  ToolChoiceViolationError,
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
 * - interrupted：开始返回以后出错，又不属于上面任何一种；不许调用工具时模型仍调用了也算；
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

/** 这种失败说明整个来源都用不了，换它的别的模型也一样：连不上、key 不对、余额不足。403 可能只是不许用这一个模型，不算 */
export const isSourceDown = ({ kind, statusCode }: Failure): boolean =>
  kind === 'unreachable' || kind === 'balance' || (kind === 'auth' && statusCode !== 403);

const filterWords = ['content_filter', 'content_policy_violation'];
const tooLongWords = ['context_length_exceeded', 'context length', 'maximum context'];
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

/** 模型服务的报错里写明了上下文太长。没写明的认不出 */
export function isTooLong(error: unknown): boolean {
  if (RetryError.isInstance(error)) return isTooLong(error.lastError);
  if (!isServiceError(error)) return false;
  const { message, code, type } = saidBy(error);
  return [message.toLowerCase(), code, type].some((text) =>
    tooLongWords.some((word) => text.includes(word)),
  );
}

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

/**
 * 模型的流里报的错，中间件看到的是对方发来的普通对象。换成 SDK 整理出来的那种错误（StreamProviderError），后面认种类、写原因、
 * 判断断没断才和 SDK 交给我们的一样；照搬 SDK 的 normalizeStreamProviderError，它没有导出。已经是错误的、认不出说明的原样返回
 */
export function streamError(raw: unknown): unknown {
  const outer = recordOf(raw);
  if (raw instanceof Error || !outer) return raw;
  const inner = recordOf(recordOf(outer.response)?.error) ?? recordOf(outer.error) ?? outer;
  const { message } = inner;
  if (typeof message !== 'string') return raw;
  const first = <T>(names: readonly string[], as: (value: unknown) => T | undefined) =>
    names
      .flatMap((name) => [as(inner[name]), as(outer[name])])
      .find((value) => value !== undefined);
  // 只有这几句说明，SDK 不等对方写状态码就认得
  const implied = /^(overloaded( error)?|model overloaded|service unavailable)$/i.test(
    message.trim(),
  )
    ? 503
    : /^internal server error$/i.test(message.trim())
      ? 500
      : undefined;
  const statusCode =
    first(['statusCode', 'status_code', 'status', 'code'], (value) => {
      const code = typeof value === 'string' && /^\d{3}$/.test(value) ? Number(value) : value;
      return typeof code === 'number' && Number.isInteger(code) && code >= 400 && code <= 599
        ? code
        : undefined;
    }) ?? implied;
  return new StreamProviderError({
    message,
    type: first(['type'], (value) => (typeof value === 'string' ? value : undefined)),
    code: first(['code'], (value) =>
      typeof value === 'string' || typeof value === 'number' ? value : undefined,
    ),
    statusCode,
    isRetryable:
      first(['isRetryable', 'is_retryable'], (value) =>
        typeof value === 'boolean' ? value : undefined,
      ) ??
      (statusCode !== undefined && ([408, 409, 429].includes(statusCode) || statusCode >= 500)),
    data: raw,
  });
}

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;

/** 模型服务回的错误，或者没连上它 */
const isServiceError = (error: unknown): error is APICallError | StreamProviderError =>
  APICallError.isInstance(error) || StreamProviderError.isInstance(error);

/** 输出读不懂、没说完就结束了、不许调用工具时仍调用了：SDK 读模型的流时给出的几种 */
const isBrokenOutput = (error: unknown): boolean =>
  JSONParseError.isInstance(error) ||
  TypeValidationError.isInstance(error) ||
  InvalidResponseDataError.isInstance(error) ||
  ToolChoiceViolationError.isInstance(error);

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
  else if (message === STATUS_CODES[error.statusCode ?? 0] || redirectStatus(error)) message = '';
  return { message, code: label(body?.code), type: label(body?.type), statusCode };
}

/**
 * 没有跟过去的重定向（见 model-fetch.ts）的状态码，failureOf 不给它。对方没写说明时 SDK 充数的原因短语各家写得不一样
 * （nginx 的 302 是「Moved Temporarily」），一律不算说明
 */
const redirectStatus = (error: unknown): number | undefined =>
  APICallError.isInstance(error) && error.statusCode && Math.floor(error.statusCode / 100) === 3
    ? error.statusCode
    : undefined;

// 每一种失败的说法（用户定的字）只写在这里；没有列的几种（超时、输出中断、别的）见下面两个函数
const phrases: Partial<Record<FailureKind, string>> = {
  'content-filter': '内容被模型服务拒绝',
  balance: '模型服务余额不足',
  auth: 'API key 无效或无权限',
  'not-found': '接口地址或模型有误',
  'rate-limit': '请求过于频繁',
  server: '模型服务出错',
  unreachable: '无法连接模型服务',
};
const requestFailed = '请求失败';
const outputBroken = '模型输出中断';

const withStatus = (phrase: string, statusCode: number | undefined): string =>
  statusCode === undefined ? phrase : `${phrase}（${statusCode}）`;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** 几家来源都失败时，一家的原因。name 是来源的名称；没有请求、因为上下文超过它的上限跳过的，error 是 ContextLimitError */
export type SourceFailure = { name: string; error: unknown };

/** 上下文超过这一家的上限，没有请求就跳过了。说明写进失败的原因（用户定的字） */
export class ContextLimitError extends Error {
  constructor() {
    super('上下文超过上限');
    this.name = 'ContextLimitError';
  }
}

/** 模型的输出以内容过滤结束（没有报错，结束原因是 content-filter），当作失败时的错误：对方没有给说明 */
export const filteredOutput = (): StreamProviderError =>
  new StreamProviderError({
    message: '',
    code: 'content_filter',
    isRetryable: false,
  });

/**
 * 回复失败时给人看的一句话（用户定的字）。不是模型服务的错写它自己的说明；对方的说明只取第一行，里面可能有密钥，
 * 由核心服务抹掉。几家来源都失败时给 sources（照试的先后），写成「名称：原因；名称：原因」；不给时没有名称
 */
export function failureText(error: unknown, sources: readonly SourceFailure[] = []): string {
  if (sources.length > 0) {
    return sources.map((source) => `${source.name}：${failureText(source.error)}`).join('；');
  }
  if (RetryError.isInstance(error)) return failureText(error.lastError);
  const { kind, statusCode = redirectStatus(error) } = failureOf(error);
  const phrase = phrases[kind];
  if (phrase !== undefined) return kind === 'server' ? withStatus(phrase, statusCode) : phrase;
  if (!isServiceError(error)) return messageOf(error);
  const line = saidBy(error).message.trim().split(/\r?\n/, 1)[0]!.trim();
  if (statusCode === undefined) return line;
  return `${withStatus(requestFailed, statusCode)}${line && `：${line}`}`;
}

/** 为什么换来源：前一家失败的种类，或者它的上下文上限不够 */
export type SwitchReason = FailureKind | 'context-limit';

/** 换来源时给人看的一句话（用户定的字）。from、to 是两家的名称，error 是前一家的错误，只用来取状态码 */
export function switchText(
  reason: SwitchReason,
  from: string,
  to: string,
  error?: unknown,
): string {
  const statusCode = failureOf(error).statusCode ?? redirectStatus(error);
  const reasons: Record<SwitchReason, string> = {
    'content-filter': `内容被「${from}」拒绝`,
    unreachable: `无法连接「${from}」`,
    balance: `「${from}」余额不足`,
    auth: `「${from}」的 API key 无效或无权限`,
    'not-found': `「${from}」的接口地址或模型有误`,
    'rate-limit': `「${from}」请求过于频繁`,
    server: withStatus(`「${from}」出错`, statusCode),
    timeout: `「${from}」响应超时`,
    interrupted: `「${from}」输出中断`,
    other: withStatus(`「${from}」请求失败`, statusCode),
    'context-limit': `上下文超过「${from}」的上限`,
  };
  return `${reasons[reason]}，已改用「${to}」`;
}

/** 回复失败的原因分成两半，给要分开写的前端（Telegram）用 */
export type FailureNotice = {
  /** 哪一种失败，只有我们自己的说法：谁都可以看 */
  reason: string;
  /**
   * 对方的说明，连不上时系统给的原因，或者错误自己的文字。原样的：没抹过密钥、没截短，可能有好几行，可能带着地址、
   * 文件名。没有时不带
   */
  detail?: string;
  /**
   * 几家来源都失败时各家的原因，照试的先后；reason、detail 是最后试的那一家的。来源的名称只在这里：和 detail 一样，不是谁都可以看
   */
  sources?: ReadonlyArray<{ name: string } & Omit<FailureNotice, 'sources'>>;
};

export function failureNotice(
  error: unknown,
  sources: readonly SourceFailure[] = [],
): FailureNotice {
  if (sources.length > 0) {
    return {
      ...failureNotice(error),
      sources: sources.map((source) => ({ name: source.name, ...failureNotice(source.error) })),
    };
  }
  if (RetryError.isInstance(error)) return failureNotice(error.lastError);
  if (error instanceof ContextLimitError) return { reason: error.message };
  const { kind, statusCode } = failureOf(error);
  // 超时的说明是核心自己写的，本身就是原因
  if (kind === 'timeout') return { reason: messageOf(error) };
  let reason: string;
  let detail: string;
  if (isServiceError(error)) {
    const phrase =
      phrases[kind] ??
      (kind === 'interrupted' && statusCode === undefined ? outputBroken : undefined);
    // 不在 400 到 599 里的状态码（没有跟的重定向）failureOf 不给，取错误上的
    reason =
      phrase === undefined
        ? withStatus(requestFailed, statusCode ?? error.statusCode)
        : withStatus(phrase, statusCode);
    const lost =
      APICallError.isInstance(error) && (kind === 'unreachable' || kind === 'interrupted');
    detail = (lost && systemReason(error)) || saidBy(error).message;
  } else {
    reason = kind === 'interrupted' ? outputBroken : '内部错误';
    detail = messageOf(error);
  }
  return { reason, ...(detail.trim() === '' ? {} : { detail }) };
}

/**
 * 连不上、说到一半断开的原因：SDK 和 fetch 包在外面的几层（「Cannot connect to API: 」「Failed to process successful
 * response」「terminated」）看不出是什么，取最里面有文字的一层，是系统给的（「connect ECONNREFUSED …」「other side
 * closed」）。主机名有几个地址（localhost）、都连不上时，那一层是没有文字的 AggregateError，取第一个地址的。
 * 底下没有文字时为空
 */
function systemReason(error: APICallError): string {
  let reason = '';
  let layer = error.cause;
  // 防 cause 绕成圈
  for (let depth = 0; layer instanceof Error && depth < 5; depth++) {
    if (layer.message.trim() !== '') reason = layer.message;
    layer = layer instanceof AggregateError ? layer.errors[0] : layer.cause;
  }
  return reason;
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
