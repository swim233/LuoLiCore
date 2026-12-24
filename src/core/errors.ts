import { APICallError, RetryError, StreamProviderError } from 'ai';

// 只取摘要字段，不把原始错误对象交给 logger：APICallError 的 requestBodyValues 含对话正文
export function summarizeError(error: unknown): object {
  if (RetryError.isInstance(error)) {
    return { ...summarizeError(error.lastError), retries: error.errors.length - 1 };
  }
  if (!(error instanceof Error)) return { message: String(error) };
  return {
    type: error.name,
    message: error.message,
    ...(APICallError.isInstance(error)
      ? { statusCode: error.statusCode, responseBody: summarizeResponseBody(error.responseBody) }
      : {}),
    ...(StreamProviderError.isInstance(error) ? { statusCode: error.statusCode } : {}),
    cause: error.cause instanceof Error ? error.cause.message : undefined,
  };
}

/**
 * 模型调用表的 error 列：错误类型，有状态码时加一个空格和状态码，如 `APICallError 429`、
 * `TimeoutError`。RetryError 取最后一次的错误；SDK 错误名的 `AI_` 前缀去掉。不含错误信息
 */
export function errorKind(error: unknown): string {
  if (RetryError.isInstance(error)) return errorKind(error.lastError);
  if (!(error instanceof Error)) return typeof error;
  const type = error.name.replace(/^AI_/, '');
  const statusCode = errorStatus(error);
  return statusCode === undefined ? type : `${type} ${statusCode}`;
}

/** 日志里写一个错误的两个字段：errorType 是类型（见 errorKind），error 是摘要（见 summarizeError） */
export function errorFields(error: unknown): { errorType: string; error: object } {
  return { errorType: errorKind(error), error: summarizeError(error) };
}

/** 模型服务回的状态码；RetryError 取最后一次的错误，没有状态码（连不上等）时为 undefined */
export function errorStatus(error: unknown): number | undefined {
  if (RetryError.isInstance(error)) return errorStatus(error.lastError);
  return APICallError.isInstance(error) || StreamProviderError.isInstance(error)
    ? error.statusCode
    : undefined;
}

// 服务端可能在错误响应里回显请求（含对话正文），所以 JSON 响应体只留错误字段
function summarizeResponseBody(body: string | undefined): unknown {
  return bodyError(body) ?? body?.slice(0, 500);
}

/** JSON 响应体里的错误字段；没有响应体、不是 JSON 对象时为 undefined */
export function bodyError(
  body: string | undefined,
): { message: unknown; code?: unknown; type?: unknown } | undefined {
  if (body === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const record = parsed as Record<string, unknown>;
  if (typeof record.error === 'string') return { message: record.error };
  const source = (
    typeof record.error === 'object' && record.error !== null ? record.error : record
  ) as Record<string, unknown>;
  return {
    message: source.message,
    code: source.code,
    type: source.type,
  };
}
