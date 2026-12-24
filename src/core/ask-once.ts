import {
  streamText,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { trackAttempts } from './attempts.js';
import { errorKind, summarizeError } from './errors.js';
import { failureOf } from './failure.js';
import { fileRefsMiddleware, type FileUploads } from './file-refs.js';
import { isRejectedRequest } from './image-fallback.js';
import type { Logger } from './logger.js';
import { combineSteps, toUsage } from './model.js';
import { drainStream, type recordModelCall } from './model-call.js';

// 另开的、只问一次的模型调用（描述图片、概括）：没有工具、只有一步，关掉思考，整次有一个时限。这里只管发请求和重发，
// 回答怎么用、记账和开始、结束的日志由调用方管。

/**
 * 关掉思考：openai-compatible 的 provider 把 providerOptions 里以 provider 名字（核心建的是 openai-compatible，
 * 键用它的驼峰写法 openaiCompatible）为键的那一块里它不认识的键原样并进请求体，DeepSeek 认请求体里的
 * `thinking: { type: 'disabled' }`
 */
const noThinking = { openaiCompatible: { thinking: { type: 'disabled' } } };

/** 写进报错里的叫法 */
const labels = { caption: '描述图片', title: '概括' } as const;

/**
 * 问到的结果：text 是模型的回答，原样（可能是空的）；rejected 是模型服务拒收（见 isRejectedRequest），去掉关思考的参数
 * 再发一次仍被拒收；failed 是别的错误（内容过滤、余额不足也是）、超时；aborted 是被调用方中止
 */
export type Answer =
  | { type: 'text'; text: string }
  | { type: 'rejected' | 'failed'; error: unknown }
  | { type: 'aborted' };

/**
 * 问一次。模型服务拒收时去掉关思考的参数再发一次：不认它的服务端会对不认识的字段回 400。两次算同一次调用（模型调用表
 * 一行，请求记录照实两条），时限照算整次。从不抛错。
 *
 * 返回的 call 是在模型调用表记一行要的（另加用途和结果，见 recordModelCall），logFields 是结束那行日志要的：用时、请求
 * 次数、用量、错误等。这里自己记的日志：每次请求的 model.attempt，去掉参数重发时的 caption.retry_without_thinking、
 * title.retry_without_thinking，文件 id 失效时的 caption.file_refs_expired
 */
export async function askOnce({
  purpose,
  conversationId,
  model,
  maxRetries,
  fileUploads,
  instructions,
  messages,
  maxOutputTokens,
  timeoutMs,
  abortSignal,
  logger,
  logFields,
}: {
  purpose: keyof typeof labels;
  /** 请求记录里的会话 id；没有时请求不进请求记录 */
  conversationId: string | undefined;
  model: Exclude<LanguageModel, string>;
  maxRetries: number;
  /** 给了时消息里的图先上传，请求里只引用文件 id（见 file-refs.ts） */
  fileUploads?: FileUploads | undefined;
  instructions: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  /** 整次的时限（毫秒），含重试和重发 */
  timeoutMs: number;
  abortSignal?: AbortSignal | undefined;
  logger: Logger;
  logFields: object;
}): Promise<{
  answer: Answer;
  call: Omit<Parameters<typeof recordModelCall>[1], 'kind' | 'outcome'>;
  logFields: object;
}> {
  const startedAt = Date.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const timeoutText = `${labels[purpose]}超过 ${timeoutMs / 1000} 秒的时限`;
  const tracker = trackAttempts({
    logger,
    logFields: { ...logFields, purpose },
    maxRetries,
    abortSignal,
    firstChunkMs: timeoutMs,
    onFirstChunkTimeout: () => deadline.abort(),
    notify: () => {},
    request:
      conversationId === undefined
        ? undefined
        : { conversationId, purpose, timeoutText: () => timeoutText },
  });
  // 通过 Files API 发送图片：文件 id 失效时用数据重发一次，被接住的那次失败不算（同回复）
  const fileRefs =
    fileUploads &&
    fileRefsMiddleware({
      uploads: fileUploads,
      onExpired: (ids, error) => {
        tracker.discountFailure();
        logger.warn(
          { ...logFields, fileIds: ids.length, error: summarizeError(error) },
          `${purpose}.file_refs_expired`,
        );
      },
    });

  let usage: LanguageModelUsage | undefined;
  let finishReason: string | undefined;
  /** 发一次请求并读完，给出回答；出错、超时、中止时抛出 */
  const send = async (thinkingOff: boolean): Promise<string> => {
    const result = streamText({
      model: wrapLanguageModel({
        model,
        middleware: [...(fileRefs ? [fileRefs] : []), tracker.middleware],
      }),
      instructions,
      messages,
      maxRetries,
      streamRetries: maxRetries,
      maxOutputTokens,
      ...(thinkingOff ? { providerOptions: noThinking } : {}),
      abortSignal: AbortSignal.any([...(abortSignal ? [abortSignal] : []), deadline.signal]),
      // 错误经 stream 交给这里；不传时 SDK 把整个错误对象打到 stderr
      onError: () => {},
    });
    await drainStream(result.stream, () =>
      abortSignal?.aborted
        ? new DOMException(`${labels[purpose]}被中止`, 'AbortError')
        : new DOMException(timeoutText, 'TimeoutError'),
    );
    const [total, steps, text, reason] = await Promise.all([
      result.usage,
      result.steps,
      result.text,
      result.finishReason,
    ]);
    usage = combineSteps(
      total,
      steps.map((step) => step.usage),
    );
    finishReason = reason;
    return text;
  };
  /** 拒收：不是被中止、不是到了时限，模型服务拒收了请求 */
  const rejected = (error: unknown) =>
    !abortSignal?.aborted && !deadline.signal.aborted && isRejectedRequest(error);

  let answer: Answer;
  // 被拒收以后去掉了关思考的参数再发过一次
  let withoutThinking = false;
  try {
    let text: string;
    try {
      text = await send(true);
    } catch (error) {
      if (!rejected(error)) throw error;
      logger.warn(
        { ...logFields, error: summarizeError(error) },
        `${purpose}.retry_without_thinking`,
      );
      withoutThinking = true;
      tracker.restart();
      text = await send(false);
    }
    answer = { type: 'text', text };
  } catch (error) {
    answer = abortSignal?.aborted
      ? { type: 'aborted' }
      : { type: rejected(error) ? 'rejected' : 'failed', error };
  } finally {
    clearTimeout(timer);
  }

  const durationMs = Date.now() - startedAt;
  const error = 'error' in answer ? answer.error : undefined;
  return {
    answer,
    call: {
      model: model.modelId,
      startedAt,
      durationMs,
      tracker,
      finishReason,
      usage,
      error,
      toolCalls: 0,
    },
    logFields: {
      durationMs,
      attempts: tracker.stats.attempts,
      ...(withoutThinking ? { withoutThinking: true } : {}),
      ...(usage ? { usage: toUsage(usage) } : {}),
      ...(finishReason === undefined ? {} : { finishReason }),
      ...('error' in answer
        ? {
            errorType: errorKind(error),
            failure: failureOf(error).kind,
            error: summarizeError(error),
          }
        : {}),
    },
  };
}
