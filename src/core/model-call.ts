import type { LanguageModelUsage } from 'ai';
import type { AttemptTracker } from './attempts.js';
import { errorKind, summarizeError } from './errors.js';
import type { Logger } from './logger.js';
import { toCallTokens } from './model.js';
import type { MemoryChanges } from './segments.js';
import type { ConversationStore, Memory, ModelCall } from './storage/types.js';

// 几种模型调用（回复、摘要、整理记忆、合并记忆、描述图片）共用的几样：超时的说明、读完流、按步判断结果、在模型调用表
// 记一行；整理记忆、合并记忆前后比出改了几条

/** 等模型输出超时的说明：看超时那次请求有没有输出过，分首段超时与段间超时（秒数取这次调用的设置） */
export function chunkTimeoutText(
  { firstChunkMs, chunkMs }: { firstChunkMs: number; chunkMs: number },
  hadOutput: boolean,
): string {
  return `等待模型输出超时：${
    hadOutput
      ? `两段输出之间超过 ${chunkMs / 1000} 秒`
      : `${firstChunkMs / 1000} 秒内没有收到第一段输出`
  }`;
}

/**
 * 读完一次调用的流。出错、超时、中止都以流里的段告知：读完以后抛最先到的那一段的错。error 段原样抛；abort 段
 * （调用方中止，或者超时）换成 aborted() 给的错误，在这个段到来时才问
 */
export async function drainStream(
  stream: AsyncIterable<{ type: string; error?: unknown }>,
  aborted: () => Error,
): Promise<void> {
  let failure: { error: unknown } | undefined;
  for await (const part of stream) {
    if (part.type === 'error') failure ??= { error: part.error };
    if (part.type === 'abort') failure ??= { error: aborted() };
  }
  if (failure) throw failure.error;
}

/** 正常结束的一次调用：有一步说了话（去掉首尾空白不是空的）或者调了工具算 completed，什么都没有算 empty */
export function stepsOutcome(
  steps: readonly { text: string; toolCalls: readonly unknown[] }[],
): 'completed' | 'empty' {
  return steps.some((step) => step.text.trim() !== '' || step.toolCalls.length > 0)
    ? 'completed'
    : 'empty';
}

/**
 * 一次调用结束：在模型调用表记一行。正常结束（completed、empty）才记结束原因与用量，失败才记错误的种类；请求次数、
 * 步数、首段输出的时间（从 startedAt 算起）取 tracker。写入出错（如退出时数据库已关闭）只记一行
 * model_call.record_failed（logFields 加上错误），从不抛出
 */
export async function recordModelCall(
  store: Pick<ConversationStore, 'recordCall'>,
  {
    kind,
    model,
    startedAt,
    durationMs,
    tracker,
    outcome,
    finishReason,
    usage,
    error,
    toolCalls,
  }: {
    /** 模型调用表里区分用途的几列 */
    kind: Pick<ModelCall, 'purpose' | 'summaryReason' | 'replyId'>;
    model: string;
    /** 开始的时间（Date.now()） */
    startedAt: number;
    durationMs: number;
    tracker: Pick<AttemptTracker, 'stats' | 'firstOutputAt' | 'steps'>;
    outcome: ModelCall['outcome'];
    finishReason?: string | undefined;
    /** 各步之和 */
    usage?: LanguageModelUsage | undefined;
    error?: unknown;
    toolCalls: number;
  },
  { logger, logFields }: { logger: Logger; logFields: object },
): Promise<void> {
  const firstOutputAt = tracker.firstOutputAt();
  const finished = outcome === 'completed' || outcome === 'empty';
  const row: ModelCall = {
    ...kind,
    model,
    startedAt: new Date(startedAt).toISOString(),
    durationMs,
    firstOutputMs: firstOutputAt === undefined ? undefined : firstOutputAt - startedAt,
    attempts: tracker.stats.attempts,
    outcome,
    ...(finished ? { finishReason, ...(usage && toCallTokens(usage)) } : {}),
    ...(outcome === 'failed' ? { error: errorKind(error) } : {}),
    steps: tracker.steps(),
    toolCalls,
  };
  try {
    await store.recordCall(row);
  } catch (writeError) {
    logger.error({ ...logFields, error: summarizeError(writeError) }, 'model_call.record_failed');
  }
}

/**
 * 前后的普通记忆比出改了几条（按编号）：after 里新的是新增，before 里有、after 里没了的是删除，两边都有、内容或改动的
 * 时间变了的是更新
 */
export function memoryChanges(before: readonly Memory[], after: readonly Memory[]): MemoryChanges {
  const old = new Map(before.map((memory) => [memory.ref, memory]));
  const kept = new Set<string>();
  let added = 0;
  let updated = 0;
  for (const memory of after) {
    const previous = old.get(memory.ref);
    if (!previous) {
      added++;
      continue;
    }
    kept.add(memory.ref);
    if (previous.content !== memory.content || previous.updatedAt !== memory.updatedAt) updated++;
  }
  return { added, updated, deleted: before.length - kept.size };
}
