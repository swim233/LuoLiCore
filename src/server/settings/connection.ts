import { APICallError, RetryError, streamText } from 'ai';
import { errorKind, type Secrets } from '../../core/index.js';
import { errorLine } from '../error-line.js';
import { urlSecretsOf } from './mask-url.js';
import { modelSecretsOf, type Model, type ModelOptions } from './runtime.js';

/** 测试连接最长等多久 */
const connectionTestMs = 30_000;

/** 测试连接发给模型的那一条用户消息 */
const pingText = 'ping';

/**
 * 测试连接的结果。不通时 error 是给人看的一句话；statusCode、errorType 只记日志（状态码、错误的类别），
 * 不交给面板
 */
export type ConnectionTestResult =
  | { ok: true; model: string; durationMs: number }
  | {
      ok: false;
      durationMs: number;
      error: string;
      statusCode?: number;
      errorType: string;
    };

export type ConnectionTest = (
  request: ModelOptions & {
    /** 附加请求头的整份文字（headers 是拆好的）：只用来记进秘密 */
    headersText?: string;
    /** 这次请求另附的请求头（会话请求头开着时是一个现生成的 session id，见 runtime.ts 的 sessionHeadersOf） */
    requestHeaders?: Readonly<Record<string, string>>;
    /** 客户端断开时中止 */
    signal: AbortSignal;
  },
) => Promise<ConnectionTestResult>;

/**
 * 测试连接（ADR-0016）：拿送来的地址、key、模型、附加请求头发一次最小的请求，和回复用同一种（流式）：一条用户消息
 * `ping`，没有 system、工具，输出最多 16 个 token，不重试，等它结束；最长 timeoutMs，客户端断开就中止。
 * 和回复一样另附 requestHeaders（会话请求头）。
 * 不经过核心：不写模型调用表、会话历史；createModel 建的模型对象不经请求记录的那一层。
 * 送来的 key、附加请求头、地址里的凭据（见 urlSecretsOf）先记进秘密，再用（出错文字里回显它们时抹成 ***）
 */
export function createConnectionTest({
  secrets,
  createModel,
  timeoutMs = connectionTestMs,
}: {
  secrets: Pick<Secrets, 'add' | 'redact'>;
  createModel: (options: ModelOptions) => Model;
  /** 测试里改短 */
  timeoutMs?: number;
}): ConnectionTest {
  return async ({ baseURL, apiKey, modelId, headers, headersText, requestHeaders, signal }) => {
    for (const secret of [...modelSecretsOf(apiKey, headersText), ...urlSecretsOf(baseURL)]) {
      secrets.add(secret);
    }
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const startedAt = Date.now();
    let failure: { error: unknown } | undefined;
    let finished = false;
    let answered: string | undefined;
    try {
      const result = streamText({
        model: createModel({ baseURL, apiKey, modelId, ...(headers ? { headers } : {}) }),
        messages: [{ role: 'user', content: pingText }],
        maxOutputTokens: 16,
        maxRetries: 0,
        abortSignal: AbortSignal.any([signal, timeout.signal]),
        ...(requestHeaders ? { headers: { ...requestHeaders } } : {}),
        // 错误经 stream 交出；不传时 SDK 把整个错误对象打到 stderr
        onError: () => {},
      });
      for await (const part of result.stream) {
        if (part.type === 'error') failure ??= { error: part.error };
        else if (part.type === 'finish-step') answered ??= part.response.modelId;
        else if (part.type === 'finish') finished = true;
      }
    } catch (error) {
      failure ??= { error };
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Date.now() - startedAt;
    if (finished && !failure) return { ok: true, model: answered || modelId, durationMs };
    if (signal.aborted) return { ok: false, durationMs, error: '已中止', errorType: 'aborted' };
    if (timeout.signal.aborted) {
      return {
        ok: false,
        durationMs,
        error: `${timeoutMs / 1000} 秒内未完成`,
        errorType: 'timeout',
      };
    }
    const error = failure?.error;
    return { ok: false, durationMs, ...describeFailure(error, secrets.redact) };
  };
}

/**
 * 出错写成一句话：说明里认出状态码时是「请求失败（401）」，否则是说明的第一行（见 error-line.ts），抹掉秘密。错误带着
 * 状态码、说明里又没认出来时（服务说了原因），写成「请求失败（401）：原因」。向量服务的测试连接、后台计算失败的原因也用它。
 * 「此刻」里回复出错的那一句不是这样写的，见 core/failure.ts
 */
export function describeFailure(
  error: unknown,
  redact: (text: string) => string,
): { error: string; statusCode?: number; errorType: string } {
  const inner = RetryError.isInstance(error) ? error.lastError : error;
  const statusCode = APICallError.isInstance(inner) ? inner.statusCode : undefined;
  const message = redact(inner instanceof Error ? inner.message : String(inner ?? ''));
  const line = errorLine(message);
  const errorType = errorKind(error);
  if (statusCode === undefined || line.statusCode !== undefined) {
    return { error: line.text, statusCode: line.statusCode ?? statusCode, errorType };
  }
  const reason = message.trim() ? `：${line.text}` : '';
  return { error: `请求失败（${statusCode}）${reason}`, statusCode, errorType };
}
