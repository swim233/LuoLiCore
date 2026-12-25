import { setTimeout as sleep } from 'node:timers/promises';
import {
  streamText,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from 'ai';
import { retryDelay, trackAttempts } from './attempts.js';
import { errorKind, summarizeError } from './errors.js';
import { failureOf, isSourceDown, type FailureKind } from './failure.js';
import { fileRefsMiddleware } from './file-refs.js';
import { isRejectedRequest } from './image-fallback.js';
import type { Logger } from './logger.js';
import { combineSteps, toUsage } from './model.js';
import { drainStream, type recordModelCall } from './model-call.js';
import { logSwitch, sourceFields, type ModelSource, type SourceList } from './sources.js';

// 另开的、只问一次的模型调用（描述图片、概括）：没有工具、只有一步，关掉思考，每家来源有一个时限。这里只管发请求、重发和
// 换来源，回答怎么用、记账和开始、结束的日志由调用方管。
//
// 换来源是一家一家问：每家另起 streamText，照只有一家时的走完（含去掉关思考的参数再发），仍失败才问下一家。半截没有人看，
// 不用像回复那样在同一次 streamText 里换（见 sources.ts）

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
 * 再发一次仍被拒收，有几家来源时每一家都这样才算；failed 是别的错误（内容过滤、余额不足也是）、超时；aborted 是被调用方
 * 中止。有几家时 error 是最后一家的
 */
export type Answer =
  | { type: 'text'; text: string }
  | { type: 'rejected' | 'failed'; error: unknown }
  | { type: 'aborted' };

/**
 * 问一次。模型服务拒收时去掉关思考的参数再发一次：不认它的服务端会对不认识的字段回 400。两次算同一次调用（模型调用表
 * 一行，请求记录照实两条），时限照算这一家的。名单里前面的来源失败了问下一家，也算同一次调用，每家各算时限、各数重试
 * 次数，各自先关着思考问。从不抛错。
 *
 * 返回的 call 是在模型调用表记一行要的（另加用途和结果，见 recordModelCall），模型是最后问的那一家的；logFields 是结束
 * 那行日志要的：用时、请求次数、用量、错误等。这里自己记的日志：每次请求的 model.attempt，换来源的 model.switch，去掉参数
 * 重发时的 caption.retry_without_thinking、title.retry_without_thinking，文件 id 失效时的 caption.file_refs_expired
 */
export async function askOnce({
  purpose,
  conversationId,
  list: { sources, onFailed, onSucceeded },
  maxRetries,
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
  /** 不附加会话请求头；有 fileUploads 的来源，消息里的图先上传到它那里，请求里只引用文件 id（见 file-refs.ts） */
  list: SourceList;
  maxRetries: number;
  instructions: string;
  messages: ModelMessage[];
  maxOutputTokens: number;
  /** 每家来源的时限（毫秒），含重试和重发 */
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
  const timeoutError = () =>
    new DOMException(`${labels[purpose]}超过 ${timeoutMs / 1000} 秒的时限`, 'TimeoutError');
  // 正在问的这一家的时限
  let deadline = new AbortController();
  const tracker = trackAttempts({
    logger,
    logFields: { ...logFields, purpose },
    maxRetries,
    abortSignal,
    firstChunkMs: timeoutMs,
    onTimeout: () => deadline.abort(),
    timeoutText: () => timeoutError().message,
    notify: () => {},
    request: conversationId === undefined ? undefined : { conversationId, purpose },
  });

  let usage: LanguageModelUsage | undefined;
  let finishReason: string | undefined;
  /** 发一次请求（SDK 最多再试 retries 次）并读完，给出回答；出错、超时、中止时抛出 */
  const send = async (
    model: LanguageModel,
    { thinkingOff, retries }: { thinkingOff: boolean; retries: number },
  ): Promise<string> => {
    const result = streamText({
      model,
      instructions,
      messages,
      maxRetries: retries,
      streamRetries: retries,
      maxOutputTokens,
      ...(thinkingOff ? { providerOptions: noThinking } : {}),
      abortSignal: AbortSignal.any([...(abortSignal ? [abortSignal] : []), deadline.signal]),
      // 错误经 stream 交给这里；不传时 SDK 把整个错误对象打到 stderr
      onError: () => {},
    });
    await drainStream(result.stream, () =>
      abortSignal?.aborted
        ? new DOMException(`${labels[purpose]}被中止`, 'AbortError')
        : timeoutError(),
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
    tracker.runs.stepDone(usage);
    return text;
  };

  // 有一家拒收以后去掉了关思考的参数再发过一次
  let withoutThinking = false;
  /** 问一家，问到、或者在这一家不再试了为止。后面还有别家时，再不再试照换来源的规矩，由这里重发，不交给 SDK */
  const askSource = async (
    source: ModelSource,
    hasNext: boolean,
  ): Promise<{ answer: Answer; kind?: FailureKind }> => {
    // 通过 Files API 发送图片：文件 id 失效时用数据重发一次，被接住的那次失败不算（同回复）
    const fileRefs =
      source.fileUploads &&
      fileRefsMiddleware({
        uploads: source.fileUploads,
        onExpired: (ids, error) => {
          tracker.discountFailure();
          logger.warn(
            {
              ...logFields,
              ...sourceFields(source),
              fileIds: ids.length,
              error: summarizeError(error),
            },
            `${purpose}.file_refs_expired`,
          );
        },
      });
    const model = wrapLanguageModel({
      model: source.model,
      middleware: [
        ...(fileRefs ? [fileRefs] : []),
        tracker.forSource({
          id: source.id,
          hasNext: () => hasNext,
          logFields: sourceFields(source),
          onSucceeded: () => onSucceeded?.(source),
        }),
      ],
    });
    const failed = (error: unknown, type: 'rejected' | 'failed' = 'failed') => {
      const { kind } = failureOf(error);
      // 这一家的时限到了就是超时；别的照那次请求的日志写的，不照抛出来的错认：SDK 整理过，流里的错后面又断了的，抛的是后一个
      return {
        answer: { type, error },
        kind: kind === 'timeout' ? kind : (tracker.attemptFailure() ?? kind),
      };
    };
    const aborted = { answer: { type: 'aborted' } } as const;

    deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    let thinkingOff = true;
    try {
      for (;;) {
        try {
          const text = await send(model, { thinkingOff, retries: hasNext ? 0 : maxRetries });
          return { answer: { type: 'text', text } };
        } catch (error) {
          if (abortSignal?.aborted) return aborted;
          if (deadline.signal.aborted) return failed(error);
          const rejected = isRejectedRequest(error);
          if (rejected && thinkingOff) {
            logger.warn(
              { ...logFields, ...sourceFields(source), error: summarizeError(error) },
              `${purpose}.retry_without_thinking`,
            );
            withoutThinking = true;
            thinkingOff = false;
            tracker.restart();
            continue;
          }
          if (!hasNext || !tracker.retrying()) {
            return failed(error, rejected ? 'rejected' : 'failed');
          }
          // 流里报的错马上重来，请求阶段的等一会，都同 SDK
          const failures = tracker.requestFailures();
          if (failures === 0) continue;
          const signals = [...(abortSignal ? [abortSignal] : []), deadline.signal];
          try {
            await sleep(retryDelay(error, failures), undefined, {
              signal: AbortSignal.any(signals),
            });
          } catch {
            return abortSignal?.aborted ? aborted : failed(timeoutError());
          }
        }
      }
    } finally {
      clearTimeout(timer);
    }
  };

  let answer: Answer;
  let used: ModelSource;
  let allRejected = true;
  // 整个用不了的来源，后面它的别的模型不问了（见 sources.ts）
  const down = new Set<string>();
  let rest: readonly ModelSource[] = sources;
  for (;;) {
    used = rest[0]!;
    rest = rest.slice(1);
    const asked = await askSource(used, rest.length > 0);
    answer = asked.answer;
    // 问到了，或者被中止
    if (asked.kind === undefined) break;
    allRejected &&= answer.type === 'rejected';
    tracker.runs.failed(asked.kind);
    const statusCode = 'error' in answer ? failureOf(answer.error).statusCode : undefined;
    onFailed?.(used, asked.kind, statusCode);
    if (isSourceDown({ kind: asked.kind, statusCode })) {
      down.add(used.id);
    }
    rest = rest.filter(({ id }) => !down.has(id));
    const [next] = rest;
    if (!next) break;
    tracker.nextSource();
    logSwitch({ logger, logFields: { ...logFields, purpose } }, used, next, asked.kind);
  }
  // 有一家是别的原因失败的，不能当作几家都拒收
  if (answer.type === 'rejected' && !allRejected) answer = { ...answer, type: 'failed' };

  const durationMs = Date.now() - startedAt;
  const error = 'error' in answer ? answer.error : undefined;
  return {
    answer,
    call: {
      model: used.model.modelId,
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
