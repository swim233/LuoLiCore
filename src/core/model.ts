import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel, LanguageModelUsage } from 'ai';
import type { Usage } from './message.js';
import { modelFetch } from './model-fetch.js';
import type { ModelCall } from './storage/types.js';
import { withUserAgent } from './user-agent.js';

export type ModelOptions = {
  baseURL: string;
  apiKey?: string;
  modelId: string;
  /**
   * 每个请求都附加的请求头（名称 → 值）。不含 Authorization、Content-Type 这些 provider 自己会带的（由调用方保证）
   */
  headers?: Readonly<Record<string, string>>;
  /** 发请求用的 fetch，默认 modelFetch；测试里换成假的服务端 */
  fetch?: typeof globalThis.fetch;
};

/**
 * provider 的名字：模型消息里按文件 id 引用一张图时，引用写在它下面（`{ type: 'reference', reference: { [providerName]:
 * 文件 id } }`，见 file-refs.ts）
 */
export const providerName = 'openai-compatible';

export function createModel({
  baseURL,
  apiKey,
  modelId,
  headers,
  fetch,
}: ModelOptions): Exclude<LanguageModel, string> {
  const provider = createOpenAICompatible({
    name: providerName,
    baseURL,
    apiKey,
    ...(headers ? { headers: { ...headers } } : {}),
    fetch: withUserAgent(fetch ?? modelFetch, headers),
    // 流式响应默认不带用量，要显式请求（stream_options.include_usage）
    includeUsage: true,
    // 工具结果带图片时，tool 消息的内容是文字加 image_url 部件（ADR-0006）。不是 Chat Completions
    // 的标准，用户的服务端实测可用。只影响以内容部件交出的结果，普通结果照旧是字符串
    supportsMultiPartToolContent: true,
    // 按文件 id 引用的图（Files API，见 file-refs.ts）：SDK 写成嵌套的 {"type":"file","file":{"file_id":…}}，DeepSeek 只认
    // 扁平的 {"type":"file","file_id":…}。没有这种部件时（Files API 关着时总是这样）一样都不改，请求体逐字节相同
    transformRequestBody: flattenFileRefs,
  });
  return provider(modelId);
}

/**
 * 请求体里按文件 id 引用的部件（只有 file_id 的 file）改成扁平的写法（就地修改，返回同一个对象）。别的部件（图片的
 * image_url、PDF 的 file_data）不动
 */
function flattenFileRefs(args: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(args.messages)) return args;
  for (const message of args.messages as unknown[]) {
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    message.content = (message.content as unknown[]).map((part) => {
      if (!isRecord(part) || part.type !== 'file' || !isRecord(part.file)) return part;
      const { file, ...rest } = part;
      const keys = Object.keys(file);
      if (keys.length !== 1 || typeof file.file_id !== 'string') return part;
      return { ...rest, file_id: file.file_id };
    });
  }
  return args;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * SDK 的用量换成存进历史的 Usage；服务端没报用量时返回 undefined。
 * openai-compatible 的 provider 在服务端没报缓存数（prompt_tokens_details.cached_tokens）、
 * 推理数（completion_tokens_details.reasoning_tokens）时也填 0；看原始用量区分「没报」和
 * 「报了 0」，没报时 cacheRead、reasoning 为 undefined
 */
export function toUsage(usage: LanguageModelUsage): Usage | undefined {
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return undefined;
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    total: usage.totalTokens,
    cacheRead: reportsCacheRead(usage.raw) ? usage.inputTokenDetails.cacheReadTokens : undefined,
    reasoning: reportsReasoning(usage.raw) ? usage.outputTokenDetails.reasoningTokens : undefined,
  };
}

/**
 * 一次调用各步的用量合成一份：输入、输出、总数等取 SDK 的合计（total）；缓存命中与推理 token
 * 按每一步的原始用量判断服务端报没报。SDK 合计多步时不保留原始用量，而 openai-compatible 在
 * 服务端没报时也填 0，只看合计会把「没报」记成 0。任何一步报了就是报了的各步之和，
 * 没有一步报为 undefined。结果不带原始用量：toUsage、toCallTokens 直接用这两个数
 */
export function combineSteps(
  total: LanguageModelUsage,
  steps: readonly LanguageModelUsage[],
): LanguageModelUsage {
  if (steps.length === 0) return total;
  const sumReported = (values: Array<number | undefined>) => {
    const reported = values.filter((value): value is number => value !== undefined);
    return reported.length === 0 ? undefined : reported.reduce((sum, value) => sum + value, 0);
  };
  return {
    ...total,
    inputTokenDetails: {
      ...total.inputTokenDetails,
      cacheReadTokens: sumReported(
        steps.map((step) =>
          reportsCacheRead(step.raw) ? step.inputTokenDetails.cacheReadTokens : undefined,
        ),
      ),
    },
    outputTokenDetails: {
      ...total.outputTokenDetails,
      reasoningTokens: sumReported(
        steps.map((step) =>
          reportsReasoning(step.raw) ? step.outputTokenDetails.reasoningTokens : undefined,
        ),
      ),
    },
    raw: undefined,
  };
}

/**
 * 两次调用的合计用量相加（摘要以调工具结束、用 none 再发一次时，两次合成一份）：每一项是两边报了的之和，
 * 两边都没报为 undefined。不带原始用量：缓存命中与推理数要区分「没报」时，再交给 combineSteps 按各步判断
 */
export function addUsage(a: LanguageModelUsage, b: LanguageModelUsage): LanguageModelUsage {
  const add = (x: number | undefined, y: number | undefined) =>
    x === undefined ? y : y === undefined ? x : x + y;
  return {
    inputTokens: add(a.inputTokens, b.inputTokens),
    inputTokenDetails: {
      noCacheTokens: add(a.inputTokenDetails.noCacheTokens, b.inputTokenDetails.noCacheTokens),
      cacheReadTokens: add(
        a.inputTokenDetails.cacheReadTokens,
        b.inputTokenDetails.cacheReadTokens,
      ),
      cacheWriteTokens: add(
        a.inputTokenDetails.cacheWriteTokens,
        b.inputTokenDetails.cacheWriteTokens,
      ),
    },
    outputTokens: add(a.outputTokens, b.outputTokens),
    outputTokenDetails: {
      textTokens: add(a.outputTokenDetails.textTokens, b.outputTokenDetails.textTokens),
      reasoningTokens: add(
        a.outputTokenDetails.reasoningTokens,
        b.outputTokenDetails.reasoningTokens,
      ),
    },
    totalTokens: add(a.totalTokens, b.totalTokens),
  };
}

/**
 * 几份存进历史的用量相加（一次回复里几个工具报告的、回复自己的加上工具的）：每一项是报了的之和，都没报时没有这一项；
 * 一份都没有时为 undefined
 */
export function sumUsage(...usages: ReadonlyArray<Usage | undefined>): Usage | undefined {
  let sum: Usage | undefined;
  for (const usage of usages) {
    if (!usage) continue;
    sum ??= {};
    for (const key of ['input', 'output', 'total', 'cacheRead', 'reasoning'] as const) {
      const value = usage[key];
      if (value !== undefined) sum[key] = (sum[key] ?? 0) + value;
    }
  }
  return sum;
}

/** 模型调用表的 4 个 token 列（ADR-0005） */
export type CallTokens = Pick<
  ModelCall,
  'inputTokens' | 'cacheReadTokens' | 'outputTokens' | 'reasoningTokens'
>;

/**
 * SDK 的用量换成模型调用表的 token 列；服务端没报用量时返回 undefined。
 * 4 列都取 toUsage 的结果，「没报」和「报了 0」的区分与它一致
 */
export function toCallTokens(usage: LanguageModelUsage): CallTokens | undefined {
  const reported = toUsage(usage);
  if (!reported) return undefined;
  return {
    inputTokens: reported.input,
    cacheReadTokens: reported.cacheRead,
    outputTokens: reported.output,
    reasoningTokens: reported.reasoning,
  };
}

function reportsCacheRead(raw: LanguageModelUsage['raw']): boolean {
  return reports(raw, 'prompt_tokens_details', 'cached_tokens');
}

function reportsReasoning(raw: LanguageModelUsage['raw']): boolean {
  return reports(raw, 'completion_tokens_details', 'reasoning_tokens');
}

/** 原始用量里报了 raw[details][field] 这个数 */
function reports(raw: LanguageModelUsage['raw'], details: string, field: string): boolean {
  // 没有原始用量（如测试用的 mock）时信任 SDK 给的值；有 openai 格式的原始用量时看它报没报
  if (raw === undefined || !('prompt_tokens' in raw)) return true;
  const value = raw[details];
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>)[field] === 'number'
  );
}
