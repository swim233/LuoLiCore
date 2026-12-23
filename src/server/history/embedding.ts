import { createHash } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, embedMany, InvalidResponseDataError } from 'ai';
import { withUserAgent } from '../../core/index.js';
import type { SettingValues } from '../settings/definitions.js';
import { urlSecretsOf } from '../settings/mask-url.js';

// 语义检索的向量服务（docs/behavior/history.md「向量」）：一个 OpenAI 兼容的 embedding 接口，地址、模型、key、两个前缀
// 是核心服务的五项设置。只认 OpenAI 兼容的接口（经装着的 @ai-sdk/openai-compatible），不为哪一家写专门的适配

/** 向量服务的配置：地址、模型都填了才有 */
export type EmbeddingConfig = {
  baseURL: string;
  modelId: string;
  apiKey?: string;
  /** 查询前缀（检索时加在查询前面；不影响已存的向量） */
  queryPrefix: string;
  /** 文档前缀（算块的向量时加在块的文字前面） */
  documentPrefix: string;
  /**
   * 算块的向量的那一份配置的指纹：地址、模型、文档前缀。存在每个向量上，这几样一改旧的就不用了，改回来时按它认出
   * 还能用的（key 不算在里面：换 key 算出来的向量一样）
   */
  fingerprint: string;
};

/** 此刻的设置里的向量服务；地址、模型有一项没填时没有（未启用） */
export function embeddingConfigOf(values: SettingValues): EmbeddingConfig | undefined {
  const baseURL = values.LUOLI_EMBEDDING_BASE_URL;
  const modelId = values.LUOLI_EMBEDDING_MODEL;
  if (baseURL === undefined || modelId === undefined) return undefined;
  const documentPrefix = values.LUOLI_EMBEDDING_DOCUMENT_PREFIX;
  return {
    baseURL,
    modelId,
    ...(values.LUOLI_EMBEDDING_API_KEY === undefined
      ? {}
      : { apiKey: values.LUOLI_EMBEDDING_API_KEY }),
    queryPrefix: values.LUOLI_EMBEDDING_QUERY_PREFIX,
    documentPrefix,
    fingerprint: createHash('sha256')
      .update(JSON.stringify([baseURL, modelId, documentPrefix]))
      .digest('base64url')
      .slice(0, 16),
  };
}

/** 前缀和正文之间隔一个空格；前缀是空的时不加前缀也不加空格 */
export function withPrefix(prefix: string, text: string): string {
  return prefix === '' ? text : `${prefix} ${text}`;
}

/** 连向量服务要的三样 */
export type EmbeddingEndpoint = Pick<EmbeddingConfig, 'baseURL' | 'modelId' | 'apiKey'>;

/** 服务回了 2xx、内容却不是一批向量时的说法（测试连接、后台计算的失败原因） */
export const notVectors = '返回的不是向量';

/**
 * 连不上向量服务（拒绝连接、找不到主机、连接被断开、证书不对）：说法是用户审过的「无法连接到接口地址」（测试连接、
 * 状态一行）。日志里的类别是 CannotConnect，另记原始的原因（detail，见 connectDetail）
 */
export class CannotConnect extends Error {
  override name = 'CannotConnect';
  /**
   * 原始的原因：错误链里最里面那个带 code 的错误（没有时是最里面那个）的类别、码和说明，如
   * 「Error ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:1」。只记日志，记之前抹密钥
   */
  readonly detail: string;
  constructor(cause: unknown) {
    super('无法连接到接口地址', { cause });
    this.detail = detailOf(cause);
  }
}

function detailOf(error: unknown): string {
  let coded: Error | undefined;
  let innermost: Error | undefined;
  const seen = new Set<unknown>();
  for (let current = error; current instanceof Error && !seen.has(current);) {
    seen.add(current);
    innermost = current;
    if (typeof (current as { code?: unknown }).code === 'string') coded = current;
    current = current.cause;
  }
  const picked = coded ?? innermost;
  if (!picked) return String(error);
  const code = (picked as { code?: unknown }).code;
  return `${picked.name}${typeof code === 'string' ? ` ${code}` : ''}: ${picked.message}`;
}

/** 日志里另记的原始原因：连不上时有（抹掉密钥），别的错误没有 */
export function connectDetail(
  error: unknown,
  redact: (text: string) => string,
): { cause: string } | Record<string, never> {
  return error instanceof CannotConnect ? { cause: redact(error.detail) } : {};
}

/**
 * 算一批文字的向量：一次请求，不重试。返回的条数、每条都是有限的数时给出，不然抛错（「返回的不是向量」）
 */
export type Embed = (
  endpoint: EmbeddingEndpoint,
  values: readonly string[],
  signal: AbortSignal,
) => Promise<number[][]>;

/** 经 @ai-sdk/openai-compatible 的 embedding 模型请求；fetch 测试里可以换 */
export function createEmbed(fetch?: typeof globalThis.fetch): Embed {
  return async ({ baseURL, modelId, apiKey }, values, signal) => {
    const provider = createOpenAICompatible({
      name: 'embedding',
      baseURL,
      ...(apiKey === undefined ? {} : { apiKey }),
      fetch: withUserAgent(fetch),
    });
    let embeddings: number[][];
    try {
      ({ embeddings } = await embedMany({
        model: provider.embeddingModel(modelId),
        values: [...values],
        maxRetries: 0,
        abortSignal: signal,
      }));
    } catch (error) {
      // 回了 2xx 却解析不出（不是 JSON、形状不对）、条数不对：SDK 的说法是「Invalid JSON response」之类，换成一句
      // 看得懂的
      const status = APICallError.isInstance(error) ? error.statusCode : undefined;
      if (
        InvalidResponseDataError.isInstance(error) ||
        (status !== undefined && status >= 200 && status < 300)
      ) {
        throw new Error(notVectors, { cause: error });
      }
      // SDK 把连不上（fetch 本身失败：拒绝连接、找不到主机、连接被断开等）包成没有状态码的 APICallError
      if (APICallError.isInstance(error) && status === undefined) throw new CannotConnect(error);
      throw error;
    }
    if (
      embeddings.length !== values.length ||
      embeddings.some(
        (vector) =>
          !Array.isArray(vector) ||
          vector.length === 0 ||
          vector.some((x) => typeof x !== 'number' || !Number.isFinite(x)),
      )
    ) {
      throw new Error(notVectors);
    }
    return embeddings;
  };
}

/**
 * 对哪一批都一样的 4xx：key、权限、地址、模型、代理认证、请求超时、限流。拆开逐条发也一样被拒，不拆
 */
const serviceStatuses = new Set([401, 403, 404, 405, 407, 408, 429]);

/**
 * 服务拒了这一批的内容（4xx，除了上面那几种）时的状态码；别的失败（连不上、超时、5xx、key 不对等）没有。只有这种
 * 失败值得拆开逐条重发：多半是其中某一块太长之类，换一批照样被拒
 */
export function rejectedStatus(error: unknown): number | undefined {
  if (!APICallError.isInstance(error)) return undefined;
  const status = error.statusCode;
  if (status === undefined || status < 400 || status >= 500) return undefined;
  return serviceStatuses.has(status) ? undefined : status;
}

/** 归一化成 float32；长度为 0（全是 0）时没有 */
export function normalized(vector: readonly number[]): Float32Array | undefined {
  let sum = 0;
  for (const x of vector) sum += x * x;
  const norm = Math.sqrt(sum);
  if (!(norm > 0)) return undefined;
  return Float32Array.from(vector, (x) => x / norm);
}

/** 向量服务的测试连接最长等多久 */
export const embeddingTestMs = 10_000;

/** 测试连接算向量的那段文字 */
const pingText = 'ping';

/** 向量服务的测试连接的结果。不通时 error 是给人看的一句话；statusCode、errorType 只记日志 */
export type EmbeddingTestResult =
  | { ok: true; dimensions: number; durationMs: number }
  | {
      ok: false;
      durationMs: number;
      error: string;
      statusCode?: number;
      errorType: string;
      /** 连不上时原始的原因（抹掉了密钥），只记日志 */
      cause?: string;
    };

export type EmbeddingTest = (
  request: EmbeddingEndpoint & { signal: AbortSignal },
) => Promise<EmbeddingTestResult>;

/**
 * 向量服务的测试连接：拿送来的地址、模型、key 算一段很短的文字（不加前缀），一次请求，不重试，最长 timeoutMs，
 * 客户端断开就中止。送来的 key 先记进秘密，再用（出错文字里回显它时抹成 ***）。不写请求记录
 */
export function createEmbeddingTest({
  secrets,
  embed,
  describe,
  timeoutMs = embeddingTestMs,
}: {
  secrets: { add(value: string | undefined): void; redact(text: string): string };
  embed: Embed;
  /** 出错写成一句话（同模型的测试连接，见 settings/connection.ts 的 describeFailure） */
  describe: (
    error: unknown,
    redact: (text: string) => string,
  ) => { error: string; statusCode?: number; errorType: string };
  /** 测试里改短 */
  timeoutMs?: number;
}): EmbeddingTest {
  return async ({ signal, ...endpoint }) => {
    secrets.add(endpoint.apiKey);
    // 地址里的凭据（ADR-0034）：带用户名、密码的地址 fetch 不收，抛的错里是整段原地址
    for (const secret of urlSecretsOf(endpoint.baseURL)) secrets.add(secret);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
      const [vector] = await embed(endpoint, [pingText], AbortSignal.any([signal, timeout.signal]));
      return { ok: true, dimensions: vector!.length, durationMs: Date.now() - startedAt };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      if (signal.aborted) return { ok: false, durationMs, error: '已中止', errorType: 'aborted' };
      if (timeout.signal.aborted) {
        return {
          ok: false,
          durationMs,
          error: `${timeoutMs / 1000} 秒内未完成`,
          errorType: 'timeout',
        };
      }
      return {
        ok: false,
        durationMs,
        ...describe(error, secrets.redact),
        ...connectDetail(error, secrets.redact),
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
