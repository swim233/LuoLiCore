import { STATUS_CODES } from 'node:http';
import { APICallError } from 'ai';
import {
  failureOf,
  failureText,
  requestIdOf,
  withUserAgent,
  type Secrets,
} from '../../core/index.js';
import { shortLine } from '../error-line.js';
import type { ListedModel, ModelListResponse } from '../types.js';
import { urlSecretsOf } from './mask-url.js';
import { modelIdOf, type SourceEndpoint } from './model-sources.js';
import { modelOptionsOf, modelSecretsOf } from './runtime.js';

/** 最长等多久 */
const listTimeoutMs = 30_000;

/** 回应最多读多少字节，再多的不当成模型列表 */
const maxListBytes = 5 * 1024 * 1024;

const maxListed = 5000;

/** 这几种状态码是说没有这个接口 */
const unsupportedStatus = new Set([404, 405, 501]);

/** 交给面板的结果，和记日志用的几样 */
export type ModelListOutcome = {
  response: ModelListResponse;
  durationMs: number;
  statusCode?: number;
  /** 失败的种类：核心的 FailureKind，或 aborted */
  failure?: string;
  requestId?: string;
};

export type ModelList = (request: {
  endpoint: SourceEndpoint;
  /** 客户端断开时中止 */
  signal: AbortSignal;
}) => Promise<ModelListOutcome>;

/**
 * 获取模型列表：请求一次 `GET <地址>/models`，带上 key、附加请求头，不带会话请求头。不重试；不跟随重定向，因为附加请求头里
 * 可能有密钥。送来的 key、附加请求头、地址里的凭据先记进秘密，再请求
 */
export function createModelList({
  secrets,
  timeoutMs = listTimeoutMs,
}: {
  secrets: Pick<Secrets, 'add' | 'redact'>;
  /** 测试里改短 */
  timeoutMs?: number;
}): ModelList {
  return async ({ endpoint, signal }) => {
    const { baseURL, apiKey, headers } = modelOptionsOf(endpoint, '');
    for (const secret of [...modelSecretsOf(apiKey, endpoint.headers), ...urlSecretsOf(baseURL)]) {
      secrets.add(secret);
    }
    const startedAt = Date.now();
    let requestId: { requestId?: string } = {};
    const done = (
      response: ModelListResponse,
      logged: { statusCode?: number; failure?: string },
    ) => ({
      response,
      durationMs: Date.now() - startedAt,
      ...logged,
      ...requestId,
    });
    const failed = (error: string, logged: { statusCode?: number; failure: string }) =>
      done({ result: 'failed', error: shortLine(secrets.redact(error)) }, logged);

    const timeout = AbortSignal.timeout(timeoutMs);
    let statusCode: number;
    let text: string | undefined;
    try {
      // 末尾的斜杠照 SDK 拼聊天接口的办法去掉
      const response = await withUserAgent(undefined, headers)(
        `${baseURL.replace(/\/$/, '')}/models`,
        {
          headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), ...headers },
          redirect: 'manual',
          signal: AbortSignal.any([signal, timeout]),
        },
      );
      statusCode = response.status;
      requestId = requestIdOf({ headers: response.headers });
      text = await textIn(response);
      if (!response.ok) {
        requestId = requestIdOf({ headers: response.headers, errorBody: text });
      }
    } catch (error) {
      if (signal.aborted) return failed('已中止', { failure: 'aborted' });
      if (timeout.aborted) return failed(`${timeoutMs / 1000} 秒内未完成`, { failure: 'timeout' });
      return failed(failureText(callError(error)), { failure: 'unreachable' });
    }

    if (unsupportedStatus.has(statusCode)) return done({ result: 'unsupported' }, { statusCode });
    if (statusCode < 200 || statusCode >= 300) {
      const error = callError(undefined, statusCode, text);
      // 重定向（没有跟随）没有自己的说法
      const line = statusCode < 400 ? `请求失败（${statusCode}）` : failureText(error);
      return failed(line, { statusCode, failure: failureOf(error).kind });
    }
    const models = text === undefined ? undefined : modelsIn(text);
    if (!models) return done({ result: 'unsupported' }, { statusCode });
    if (models.length === 0) return done({ result: 'empty' }, { statusCode });
    return done({ result: 'ok', models }, { statusCode });
  };
}

/** 失败写成 SDK 的错误，原因就能照回复失败的那几句写；没有状态码的是连不上 */
const callError = (cause: unknown, statusCode?: number, responseBody?: string) =>
  new APICallError({
    message: STATUS_CODES[statusCode ?? 0] ?? '',
    url: '',
    requestBodyValues: {},
    cause,
    statusCode,
    responseBody,
  });

/** 回应的正文；超过 maxListBytes 时停下，给 undefined */
async function textIn(response: Response): Promise<string | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    // 跳出循环会取消这个流，不再读后面的
    if (size > maxListBytes) return undefined;
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** 从正文里认出模型：`{"data":[…]}` 或最外层就是数组。不是这两种、里面一个有 id 的都没有时为 undefined */
function modelsIn(text: string): ListedModel[] | undefined {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return undefined;
  }
  const entries: unknown = Array.isArray(content) ? content : fieldOf(content, 'data');
  if (!Array.isArray(entries)) return undefined;
  const models = new Map<string, ListedModel>();
  for (const entry of entries as unknown[]) {
    const id = modelIdOf(fieldOf(entry, 'id'));
    if (id === undefined || models.has(id)) continue;
    models.set(id, { id, ...contextLimitIn(entry), ...imagesIn(entry) });
    if (models.size === maxListed) break;
  }
  return models.size === 0 && entries.length > 0 ? undefined : [...models.values()];
}

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)[name]
    : undefined;

/** 上下文长度，往下取到 1000 的整数倍；不到 1000 的当没给 */
function contextLimitIn(entry: unknown): Pick<ListedModel, 'contextLimit'> {
  const length = ['context_window', 'context_length']
    .map((name) => fieldOf(entry, name))
    .find((value) => Number.isSafeInteger(value) && (value as number) > 0) as number | undefined;
  return length !== undefined && length >= 1000
    ? { contextLimit: Math.floor(length / 1000) * 1000 }
    : {};
}

function imagesIn(entry: unknown): Pick<ListedModel, 'images'> {
  const modalities = [entry, fieldOf(entry, 'architecture')]
    .map((from) => fieldOf(from, 'input_modalities'))
    .find((value) => Array.isArray(value)) as unknown[] | undefined;
  return modalities ? { images: modalities.includes('image') } : {};
}
