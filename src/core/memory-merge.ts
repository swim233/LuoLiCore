import {
  generateId,
  isStepCount,
  streamText,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelUsage,
} from 'ai';
import { trackAttempts } from './attempts.js';
import { errorKind, summarizeError } from './errors.js';
import { createMemoryFileStore, type FileStore } from './files.js';
import { silentLogger, type Logger } from './logger.js';
import { combineSteps, toCallTokens, toUsage } from './model.js';
import { localDay, mergeInput, mergeInstruction } from './prompt.js';
import { PromptFileError, type PromptSource, type PromptTexts } from './prompt-files.js';
import type { ConversationStore, Memory, ModelCall } from './storage/types.js';
import { createTransientImages } from './tool-content.js';
import { runTool, toToolSet, watchToolCalls, type InstalledTool } from './tools.js';

// 合并记忆：把一个会话里久远的事件类记忆合并成一段「往事」（每个会话至多一条，见 Memory 的 digest）。这里只管拼请求、
// 调模型、记账；合并什么、怎么检查、怎么写都在调用方给的工具里（核心服务的 merge_memories），核心不认识它。
//
// 另开的一次模型调用：instructions 是合并的指令（prompts/memory-merge.md，今天和 cutoff 写成「2026-12-19（周六）」），
// 消息里只有一条 user 消息，是往事和各条记忆（prompts/memory-merge-input.md）。不带人设、历史、system 里别的东西，
// 不带会话请求头（不属于哪一段对话；模型对象自带的附加请求头照常）。工具只有调用方给的那一个，toolChoice 是 auto；
// 最多请求 3 次，工具执行成功（含什么都没改）以后不再请求；她不调工具、只回文字，算不用合并。整次最多 10 分钟（开着
// 思考时一步就要两三分钟），重试、首段和段间超时同回复。记账：模型调用表一行、请求记录、工具调用表照常（用途都是
// merge）。

/** 几个定死的数：早于今天减几天的才合并、最多请求几次、整次最多多久（毫秒） */
export const memoryMergeDefaults = { days: 14, maxSteps: 3, timeoutMs: 600_000 } as const;

/**
 * 合并的两个日期，按本机时区：today 是今天的 0 点，cutoff 是今天减 14 天的 0 点（日期早于它的才合并）
 */
export function mergeDates(now: Date): { today: Date; cutoff: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  return { today: new Date(y, m, d), cutoff: new Date(y, m, d - memoryMergeDefaults.days) };
}

/**
 * 一条普通记忆够不够格发起合并：新增的日期（本机时区）早于 cutoff。会话里至少有一条够格的才发请求；
 * 请求里照样带全部记忆，合并什么由模型照指令定
 */
export function mergeable(memory: Pick<Memory, 'createdAt'>, now: Date): boolean {
  return localDay(memory.createdAt) < localDay(mergeDates(now).cutoff.toISOString());
}

/**
 * 合并的工具发现写之前的核对对不上（这次要动的记忆、往事在取快照以后被别人改过、删了）时抛它：这次请求到此结束，
 * 什么都不写，不交给模型重交
 */
export class MemoryMergeConflict extends Error {
  constructor() {
    super('合并期间记忆被修改');
    this.name = 'MemoryMergeConflict';
  }
}

/** 合并用的设置：开始时取一份，这一次从头到尾用它 */
export type MemoryMergeSettings = {
  /** 回复所用的模型对象（带着附加请求头） */
  model: Exclude<LanguageModel, string>;
  /** 重试次数，同回复 */
  maxRetries: number;
  /** 等第一段、两段之间、一次工具调用的时限（毫秒），同回复 */
  timeouts: { firstChunkMs: number; chunkMs: number; toolMs: number };
};

/**
 * 一次合并怎么结束的：
 * - submitted：工具执行成功（含什么都没改），之后不再请求；
 * - declined：她没调工具，回了文字（不用合并）；
 * - conflict：工具发现快照以后记忆被别人改过（MemoryMergeConflict），这次请求到此结束；
 * - exhausted：请求了 3 次，工具都没执行成功；
 * - failed：出错、超时、什么都没回、提示词有误；
 * - aborted：被中止（退出）
 */
export type MemoryMergeOutcome =
  'submitted' | 'declined' | 'conflict' | 'exhausted' | 'failed' | 'aborted';

export type MemoryMergeResult = {
  outcome: MemoryMergeOutcome;
  /** 这次合并的 id：模型调用表、工具调用表、请求记录、日志里的 replyId */
  mergeId: string;
};

/**
 * 合并一个会话的记忆：拼请求、调模型、执行工具、记账，见文件开头。digest、memories 是调用方取的快照（请求里的就是
 * 它们；各条按给的先后），工具照它核对。结束时记一行日志：memory_merge.end（submitted、declined，另带往事变没变、
 * 更新几条、删除几条：照快照和结束时的记忆比，期间别人改的也会算进去）、memory_merge.conflict、memory_merge.failed
 * （exhausted、failed）、memory_merge.aborted；都带会话 id、耗时、token，不记内容。从不抛错
 */
export async function runMemoryMerge({
  conversationId,
  store,
  settings,
  prompts,
  digest,
  memories,
  now = new Date(),
  tool,
  fileStore = createMemoryFileStore(),
  logger = silentLogger,
  abortSignal,
  timeoutMs = memoryMergeDefaults.timeoutMs,
  mergeId = generateId(),
}: {
  conversationId: string;
  /** 这个会话的存储：记模型调用、工具调用，结束时读记忆数改了几条 */
  store: Pick<ConversationStore, 'recordCall' | 'recordToolCall' | 'memories' | 'memoryDigest'>;
  settings: MemoryMergeSettings;
  /** 开始时读一次 */
  prompts: PromptSource;
  /** 快照里的往事；没有时为 undefined */
  digest: Memory | undefined;
  /** 快照里的普通记忆，按新增的先后 */
  memories: readonly Memory[];
  /** 现在：今天和 cutoff 由它算（本机时区） */
  now?: Date;
  /** 唯一的工具（核心服务的 merge_memories） */
  tool: InstalledTool;
  /** 工具结果里的图存在这里（合并的工具不出图，默认一个内存里的） */
  fileStore?: FileStore;
  logger?: Logger;
  /** 退出时中止 */
  abortSignal?: AbortSignal;
  /** 整次的时限，默认 10 分钟 */
  timeoutMs?: number;
  /** 这次合并的 id，默认现生成 */
  mergeId?: string;
}): Promise<MemoryMergeResult> {
  const { model, maxRetries, timeouts } = settings;
  const { firstChunkMs, chunkMs, toolMs } = timeouts;
  const logFields = { conversationId, replyId: mergeId, modelId: model.modelId, purpose: 'merge' };
  const createdAt = Date.now();
  const done = (outcome: MemoryMergeOutcome): MemoryMergeResult => ({ outcome, mergeId });

  let texts: PromptTexts;
  try {
    texts = await prompts.load();
  } catch (error) {
    // 提示词有误：还没发请求，不记模型调用
    logger.warn(
      {
        ...logFields,
        durationMs: Date.now() - createdAt,
        errorType: errorKind(error),
        ...(error instanceof PromptFileError ? {} : { error: summarizeError(error) }),
      },
      'memory_merge.failed',
    );
    return done('failed');
  }
  if (abortSignal?.aborted) {
    logger.info({ ...logFields, durationMs: 0 }, 'memory_merge.aborted');
    return done('aborted');
  }

  const { today, cutoff } = mergeDates(now);
  logger.info(
    { ...logFields, memories: memories.length, digest: digest !== undefined },
    'memory_merge.start',
  );
  const startedAt = Date.now();

  // 整次的时限：到时中止请求和执行中的工具，按超时算
  const deadline = new AbortController();
  const deadlineText = `合并记忆超过 ${timeoutMs / 1000} 秒的时限`;
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  // 等首段超时由这个控制器中止
  const firstChunk = new AbortController();
  const signal = AbortSignal.any([
    ...(abortSignal ? [abortSignal] : []),
    deadline.signal,
    firstChunk.signal,
  ]);
  const timeoutText = (hadOutput: boolean) =>
    deadline.signal.aborted
      ? deadlineText
      : `等待模型输出超时：${
          hadOutput
            ? `两段输出之间超过 ${chunkMs / 1000} 秒`
            : `${firstChunkMs / 1000} 秒内没有收到第一段输出`
        }`;
  const tracker = trackAttempts({
    logger,
    logFields,
    maxRetries,
    ...(abortSignal ? { abortSignal } : {}),
    firstChunkMs,
    onFirstChunkTimeout: () => firstChunk.abort(),
    notify: () => {},
    request: { conversationId, purpose: 'merge', replyId: mergeId, timeoutText },
  });
  const record = async (
    row: Omit<Parameters<ConversationStore['recordToolCall']>[0], 'replyId'>,
  ) => {
    try {
      await store.recordToolCall({ replyId: mergeId, ...row });
    } catch (error) {
      logger.error(
        { ...logFields, tool: row.tool, error: summarizeError(error) },
        'tool_call.record_failed',
      );
    }
  };
  const toolCalls = watchToolCalls({ logger, logFields, record });
  // 工具结果里只在这一次请求交给模型的图片（合并的工具没有，照回复的接法备着），结束时放掉
  const transient = createTransientImages();
  // 工具执行成功了（之后不再请求）；工具报了冲突（这次请求到此结束）
  let submitted = false;
  let conflict = false;
  // 当前是第几步（从 0 数），工具执行时记进日志和工具调用表
  let step = 0;
  // 工具报冲突时记下，再照常抛出（runTool 换成工具的错误，这一步结束后不再请求）
  const watched: InstalledTool = {
    ...tool,
    definition: {
      ...tool.definition,
      execute: async (input, ctx) => {
        try {
          return await tool.definition.execute(input, ctx);
        } catch (error) {
          if (error instanceof MemoryMergeConflict) conflict = true;
          throw error;
        }
      },
    },
  };

  let usage: LanguageModelUsage | undefined;
  let finishReason: string | undefined;
  let callOutcome: ModelCall['outcome'];
  let outcome: MemoryMergeOutcome;
  let failure: unknown;
  try {
    const result = streamText({
      model: wrapLanguageModel({ model, middleware: [tracker.middleware] }),
      instructions: mergeInstruction(texts, today, cutoff),
      messages: [{ role: 'user', content: mergeInput(texts, digest, memories) }],
      tools: toToolSet(
        [watched],
        async (installed, input, { toolCallId, abortSignal: toolAbort }) => {
          const output = await runTool(installed, input, {
            toolCallId,
            abortSignal: toolAbort,
            timeoutMs: toolMs,
            step: step + 1,
            conversation: { id: conversationId },
            replyId: mergeId,
            triggers: [],
            logger,
            logFields,
            record,
            files: fileStore,
            transient,
            purpose: 'merge',
          });
          submitted = true;
          return output;
        },
        fileStore,
        transient,
      ),
      toolChoice: 'auto',
      stopWhen: [isStepCount(memoryMergeDefaults.maxSteps), () => submitted || conflict],
      prepareStep: ({ stepNumber }) => {
        step = stepNumber;
        return undefined;
      },
      maxRetries,
      streamRetries: maxRetries,
      timeout: { firstChunkMs, chunkMs },
      abortSignal: signal,
      // 错误经 stream 交给这里；不传时 SDK 把整个错误对象打到 stderr
      onError: () => {},
    });
    // 出错、超时、中止都以流中的段告知（同整理记忆）
    let streamFailure: { error: unknown } | undefined;
    for await (const part of result.stream.pipeThrough(toolCalls.stream)) {
      if (part.type === 'error') streamFailure ??= { error: part.error };
      if (part.type === 'abort') {
        streamFailure ??= {
          error: abortSignal?.aborted
            ? new DOMException('合并记忆被中止', 'AbortError')
            : new DOMException(timeoutText(tracker.attemptHasOutput()), 'TimeoutError'),
        };
      }
    }
    if (streamFailure) throw streamFailure.error;
    const [total, steps] = await Promise.all([result.totalUsage, result.steps]);
    finishReason = await result.finishReason;
    usage = combineSteps(
      total,
      steps.map((item) => item.usage),
    );
    const last = steps.at(-1);
    callOutcome = steps.some((item) => item.text.trim() !== '' || item.toolCalls.length > 0)
      ? 'completed'
      : 'empty';
    outcome = conflict
      ? 'conflict'
      : submitted
        ? 'submitted'
        : last && last.toolCalls.length > 0
          ? 'exhausted'
          : last && last.text.trim() !== ''
            ? 'declined'
            : 'failed';
  } catch (error) {
    failure = error;
    callOutcome = abortSignal?.aborted ? 'aborted' : 'failed';
    outcome = abortSignal?.aborted ? 'aborted' : conflict ? 'conflict' : 'failed';
  } finally {
    clearTimeout(timer);
    transient.release();
  }

  // 模型调用表：一行，照实记
  const finished = callOutcome === 'completed' || callOutcome === 'empty';
  const firstOutputAt = tracker.firstOutputAt();
  const call: ModelCall = {
    purpose: 'merge',
    replyId: mergeId,
    model: model.modelId,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    firstOutputMs: firstOutputAt === undefined ? undefined : firstOutputAt - startedAt,
    attempts: tracker.stats.attempts,
    outcome: callOutcome,
    ...(finished ? { finishReason, ...(usage && toCallTokens(usage)) } : {}),
    ...(callOutcome === 'failed' ? { error: errorKind(failure) } : {}),
    steps: tracker.steps(),
    toolCalls: toolCalls.count(),
  };
  try {
    await store.recordCall(call);
  } catch (error) {
    logger.error({ ...logFields, error: summarizeError(error) }, 'model_call.record_failed');
  }

  const summary = {
    ...logFields,
    outcome,
    ...tracker.stats,
    steps: tracker.steps(),
    toolCalls: toolCalls.count(),
    durationMs: Date.now() - startedAt,
    ...(usage ? { usage: toUsage(usage) } : {}),
    ...(finishReason === undefined ? {} : { finishReason }),
  };
  switch (outcome) {
    case 'aborted':
      logger.info(summary, 'memory_merge.aborted');
      break;
    case 'conflict':
      logger.warn(summary, 'memory_merge.conflict');
      break;
    case 'exhausted':
    case 'failed':
      logger.warn(
        {
          ...summary,
          ...(failure === undefined
            ? {}
            : { errorType: errorKind(failure), error: summarizeError(failure) }),
        },
        'memory_merge.failed',
      );
      break;
    case 'submitted':
    case 'declined':
      logger.info(
        { ...summary, ...(await changesSince(store, digest, memories)) },
        'memory_merge.end',
      );
      break;
  }
  return done(outcome);
}

/**
 * 往事变没变、更新了几条、删了几条：照快照和此刻的记忆比（按编号，内容或改动的时间变了算更新）。读不出来时没有
 */
async function changesSince(
  store: Pick<ConversationStore, 'memories' | 'memoryDigest'>,
  digest: Memory | undefined,
  memories: readonly Memory[],
): Promise<{ digestChanged: boolean; updated: number; deleted: number } | object> {
  try {
    const [after, afterDigest] = await Promise.all([store.memories(), store.memoryDigest()]);
    const now = new Map(after.map((memory) => [memory.ref, memory]));
    let updated = 0;
    let deleted = 0;
    for (const memory of memories) {
      const current = now.get(memory.ref);
      if (!current) deleted++;
      else if (current.content !== memory.content || current.updatedAt !== memory.updatedAt) {
        updated++;
      }
    }
    const digestChanged =
      afterDigest?.content !== digest?.content || afterDigest?.updatedAt !== digest?.updatedAt;
    return { digestChanged, updated, deleted };
  } catch {
    return {};
  }
}
