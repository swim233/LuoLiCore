import { generateId, type LanguageModelUsage, type ModelMessage } from 'ai';
import { errorKind, errorStatus, summarizeError } from './errors.js';
import { createMemoryFileStore, type FileStore } from './files.js';
import { silentLogger, type Logger } from './logger.js';
import type { Usage } from './message.js';
import { addUsage, combineSteps, toUsage } from './model.js';
import {
  drainStream,
  startModelCall,
  stepLimit,
  stepsOutcome,
  type ModelCallSettings,
} from './model-call.js';
import { workerInput, workerInstruction } from './prompt.js';
import { PromptFileError, type PromptSource, type PromptTexts } from './prompt-files.js';
import type { ConversationStore, ModelCall } from './storage/types.js';
import { createTransientImages } from './tool-content.js';
import {
  runTool,
  toolCallRecorder,
  toToolSet,
  watchToolCalls,
  type InstalledTool,
  type ToolContext,
} from './tools.js';
import { firstWords, wordCount } from './word-count.js';

// worker：洛璃用工具派出的一项工作，在一份新的上下文里做，做完只交回结论。这里只管拼请求、调模型、执行工具、记账；
// 有哪些工具、谁派的、结论怎么交给她都由调用方定，核心不认识那些工具。
//
// 另开的一次多步请求：instructions 是 worker 的指令（prompts/worker.md），消息从一条 user 消息开始，写着现在的时间和
// 工作说明（prompts/worker-input.md）。不带人设、历史、记忆、会话标题，不带会话请求头（不属于哪一段对话；模型对象自带
// 的附加请求头照常）。重试、首段和段间超时、工具图片被拒收时换占位、Files API 同回复（见 startModelCall）。
// 记账：一个 worker 在模型调用表里一行（含改短结论的那几次请求），请求记录、工具调用表照常，都记在 worker 自己的 id 下，
// 用途都是 worker。

/**
 * 几个定死的数：最多几步；到了总时限以后再过多久还没结束就中止（毫秒）；结论最多几个字（数法见 word-count.ts）；超长时最多请它改短
 * 几次
 */
export const workerDefaults = {
  maxSteps: 100,
  graceMs: 120_000,
  maxChars: 2000,
  maxShortens: 2,
} as const;

/** 发给模型的几句话，用户逐字审过 */
const limitText =
  '已达到时间或步数的上限，这一步不能再调用工具。请根据已有的结果写出结论，并写明未完成的部分。';
const shortenText = (words: number) =>
  `结论共 ${words} 字，超过 ${workerDefaults.maxChars} 字的上限。请缩短后重新输出全文。`;
const cutText = '（结论过长，后文已省略）';

/** worker 用的设置：开始时取一份，这一个从头到尾用它 */
export type WorkerSettings = ModelCallSettings & {
  /** 等第一段、两段之间、一次工具调用的时限（毫秒），同回复 */
  timeouts: { firstChunkMs: number; chunkMs: number; toolMs: number };
};

/**
 * 一个 worker 怎么结束的。workerId 是它自己的 id（模型调用表、工具调用表、请求记录、日志里的 replyId）：
 * - completed：conclusion 是结论，usage 是它花的 token（服务端没报时没有）；
 * - failed：reason 是一句原因，可以给模型看（不含服务端说的话，详情只进日志）；
 * - aborted：被调用方中止
 */
export type WorkerResult = { workerId: string } & (
  | { outcome: 'completed'; conclusion: string; usage?: Usage }
  | { outcome: 'failed'; reason: string }
  | { outcome: 'aborted' }
);

/**
 * 做一个 worker，见文件开头。上限两道，每步开始前查：workerDefaults.maxSteps 步、timeoutMs；碰到任一道，这一步是收尾步
 * （不许调用工具，末尾加一句）。另有一道硬的：过了 timeoutMs 再加 workerDefaults.graceMs 还没结束就中止，按失败算。
 * 结论是最后一步的文字，没有文字算失败；超长时接着请它改短，最多两次，仍超长的截断并注明。
 * 工具拿到的 replyId、会话、triggers 是派它的那次回复的（见 ToolContext），purpose 是 worker，workerId 是它自己的。
 * 日志 worker.start、worker.end、worker.failed、worker.aborted 带会话 id、它自己的 id、派它的回复的 id（parentReplyId）、
 * 步数、耗时、token，不记工作说明和结论的内容。从不抛错
 */
export async function runWorker({
  conversation,
  replyId,
  triggers,
  store,
  settings,
  prompts,
  instructions,
  tools,
  timeoutMs,
  now = new Date(),
  fileStore = createMemoryFileStore(),
  logger = silentLogger,
  abortSignal,
  workerId = generateId(),
}: {
  /** 派它的那次回复所在的会话，原样交给工具；请求记录、日志用它的 id */
  conversation: ToolContext['conversation'] & { id: string };
  /** 派它的那次回复的 id */
  replyId: string;
  /** 派它的那次回复的触发者（可以只留其中几条），交给工具 */
  triggers: ToolContext['triggers'];
  /** 这个会话的存储：记模型调用、工具调用 */
  store: Pick<ConversationStore, 'recordCall' | 'recordToolCall'>;
  settings: WorkerSettings;
  /** 开始时读一次 */
  prompts: PromptSource;
  /** 工作说明 */
  instructions: string;
  /** 它能用的工具，照这个次序发给模型 */
  tools: readonly InstalledTool[];
  /** 总时限（毫秒） */
  timeoutMs: number;
  /** 现在的时间，写进请求（本机时区） */
  now?: Date;
  /** 工具结果里的图片存在这里 */
  fileStore?: FileStore;
  logger?: Logger;
  /** 派它的回复被中止时中止 */
  abortSignal?: AbortSignal;
  /** 它自己的 id，默认现生成 */
  workerId?: string;
}): Promise<WorkerResult> {
  const { model } = settings;
  const logFields = {
    conversationId: conversation.id,
    replyId: workerId,
    parentReplyId: replyId,
    modelId: model.modelId,
    purpose: 'worker',
  };
  const startedAt = Date.now();

  let texts: PromptTexts;
  try {
    texts = await prompts.load();
  } catch (error) {
    // 提示词有误：还没发请求，不记模型调用
    logger.warn(
      { ...logFields, durationMs: Date.now() - startedAt, ...errorFields(error) },
      'worker.failed',
    );
    return { workerId, outcome: 'failed', reason: failureReason(error) };
  }
  if (abortSignal?.aborted) {
    logger.info({ ...logFields, durationMs: Date.now() - startedAt }, 'worker.aborted');
    return { workerId, outcome: 'aborted' };
  }
  logger.info({ ...logFields, tools: tools.length }, 'worker.start');

  // 硬的那一道：到时中止请求和执行中的工具，按超时算
  const deadline = new AbortController();
  const hardMs = timeoutMs + workerDefaults.graceMs;
  const timer = setTimeout(() => deadline.abort(), hardMs);
  // 工具结果里只交给模型、不存的图片（如查看原图）的数据，结束时放掉
  const transient = createTransientImages();
  const call = startModelCall({
    conversationId: conversation.id,
    store,
    logger,
    settings,
    ...(abortSignal ? { abortSignal } : {}),
    logFields,
    notify: () => {},
    kind: { purpose: 'worker', replyId: workerId },
    unsavedImages: transient.digests,
    limit: { signal: deadline.signal, text: `执行超过 ${hardMs / 60_000} 分钟的时限` },
  });
  const record = toolCallRecorder({ store, replyId: workerId, logger, logFields });

  // 到目前为止的消息、各步、合计用量：改短结论时接着往后加
  const system = workerInstruction(texts, workerDefaults.maxChars);
  const messages: ModelMessage[] = [];
  const steps: Array<{
    text: string;
    toolCalls: readonly unknown[];
    usage: LanguageModelUsage;
  }> = [];
  let total: LanguageModelUsage | undefined;
  let finishReason: string | undefined;
  let toolCallCount = 0;

  /**
   * 末尾加一条 user 消息，请求到不再调用工具为止，返回最后一步的文字（去掉首尾空白）。closing 是碰到上限时末尾加的那
   * 一句；改短结论时不给：那时要它做的就是重新输出，再加会盖过「请缩短」
   */
  async function ask(content: string, closing?: string): Promise<string> {
    messages.push({ role: 'user', content });
    const stepsBefore = steps.length;
    const limit = stepLimit({
      maxSteps: workerDefaults.maxSteps,
      limitMs: timeoutMs,
      startedAt,
      ...(closing === undefined ? {} : { text: closing }),
      onLimit: (reason, step) => logger.info({ ...logFields, reason, step }, 'worker.limit'),
      stepsBefore,
    });
    const watch = watchToolCalls({ logger, logFields, record, stepsBefore });
    const result = call.stream(
      system,
      messages,
      tools.length === 0
        ? undefined
        : {
            tools: toToolSet(
              tools,
              (tool, input, { toolCallId, abortSignal: toolAbort }) =>
                runTool(tool, input, {
                  toolCallId,
                  abortSignal: toolAbort,
                  timeoutMs: settings.timeouts.toolMs,
                  step: limit.step(),
                  conversation,
                  replyId,
                  triggers,
                  logger,
                  logFields,
                  record,
                  files: fileStore,
                  transient,
                  purpose: 'worker',
                  workerId,
                }),
              fileStore,
              transient,
            ),
            toolChoice: 'auto',
            ...limit.loop,
          },
    );
    try {
      await drainStream(result.stream.pipeThrough(watch.stream), () =>
        abortSignal?.aborted
          ? new DOMException('worker 被中止', 'AbortError')
          : new DOMException(call.timeoutText(call.tracker.attemptHasOutput()), 'TimeoutError'),
      );
    } finally {
      toolCallCount += watch.count();
    }
    const [used, done, reason, response] = await Promise.all([
      result.totalUsage,
      result.steps,
      result.finishReason,
      result.responseMessages,
    ]);
    total = total ? addUsage(total, used) : used;
    steps.push(...done);
    finishReason = reason;
    messages.push(...response);
    return done.at(-1)?.text.trim() ?? '';
  }

  let result: WorkerResult;
  let callOutcome: ModelCall['outcome'];
  let usage: LanguageModelUsage | undefined;
  let failure: unknown;
  try {
    let text = await ask(workerInput(texts, now, instructions), limitText);
    for (let i = 0; i < workerDefaults.maxShortens; i++) {
      const words = wordCount(text);
      if (words <= workerDefaults.maxChars) break;
      text = await ask(shortenText(words));
    }
    usage = combineSteps(
      total!,
      steps.map((step) => step.usage),
    );
    callOutcome = stepsOutcome(steps);
    const used = toUsage(usage);
    result =
      text === ''
        ? { workerId, outcome: 'failed', reason: '未给出结论' }
        : {
            workerId,
            outcome: 'completed',
            conclusion: fitted(text),
            ...(used ? { usage: used } : {}),
          };
  } catch (error) {
    if (abortSignal?.aborted) {
      callOutcome = 'aborted';
      result = { workerId, outcome: 'aborted' };
    } else {
      failure = error;
      callOutcome = 'failed';
      result = { workerId, outcome: 'failed', reason: failureReason(error) };
    }
  } finally {
    clearTimeout(timer);
    transient.release();
  }

  await call.record({
    outcome: callOutcome,
    ...(finishReason === undefined ? {} : { finishReason }),
    ...(usage ? { usage } : {}),
    error: failure,
    toolCalls: toolCallCount,
  });
  const summary = {
    ...logFields,
    ...call.tracker.stats,
    steps: call.tracker.steps(),
    toolCalls: toolCallCount,
    durationMs: Date.now() - startedAt,
    ...(usage ? { usage: toUsage(usage) } : {}),
  };
  if (result.outcome === 'completed') {
    logger.info({ ...summary, conclusionChars: [...result.conclusion].length }, 'worker.end');
  } else if (result.outcome === 'aborted') {
    logger.info(summary, 'worker.aborted');
  } else {
    logger.warn(
      { ...summary, ...(failure === undefined ? { empty: true } : errorFields(failure)) },
      'worker.failed',
    );
  }
  return result;
}

/** 超长的结论留前 maxChars 个字，末尾另起一行注明 */
function fitted(text: string): string {
  return wordCount(text) <= workerDefaults.maxChars
    ? text
    : `${firstWords(text, workerDefaults.maxChars)}\n${cutText}`;
}

/** 失败的原因写成一句给模型看的话。服务端说的话不写：可能带着地址、密钥，也可能是别的内容 */
function failureReason(error: unknown): string {
  if (error instanceof PromptFileError) return '提示词文件有误';
  // 超时的说明是核心自己写的（见 startModelCall 的 timeoutText）
  if (error instanceof DOMException && error.name === 'TimeoutError') return error.message;
  // 开始返回以后连接断了，错误带的是成功的状态码（200）：写出来看不懂
  const status = errorStatus(error);
  return status === undefined || status < 400 ? '请求模型失败' : `请求模型失败（状态码 ${status}）`;
}

function errorFields(error: unknown): object {
  return { errorType: errorKind(error), error: summarizeError(error) };
}
