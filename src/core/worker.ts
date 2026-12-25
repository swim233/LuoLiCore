import {
  APICallError,
  convertToModelMessages,
  generateId,
  readUIMessageStream,
  RetryError,
  StreamProviderError,
  ToolChoiceViolationError,
  toUIMessageChunk,
  toUIMessageStream,
  type LanguageModelUsage,
  type ModelMessage,
  type TextStreamPart,
  type ToolSet,
  type UIMessage,
} from 'ai';
import type { Captioner } from './captions.js';
import { errorFields, errorKind, errorStatus } from './errors.js';
import { failureOf, isContentFilter } from './failure.js';
import { createMemoryFileStore, type FileStore } from './files.js';
import { silentLogger, type Logger } from './logger.js';
import type { Message, MessageChunk, Usage } from './message.js';
import { addUsage, combineSteps, toUsage } from './model.js';
import {
  drainStream,
  startModelCall,
  stepLimit,
  stepsOutcome,
  type ModelCallSettings,
  type ToolLoop,
} from './model-call.js';
import { workerInput, workerInstruction } from './prompt.js';
import { PromptFileError, type PromptSource, type PromptTexts } from './prompt-files.js';
import type { ConversationStore, ModelCall } from './storage/types.js';
import { createTransientImages } from './tool-content.js';
import { firstModelId } from './sources.js';
import { settleToolParts } from './tool-history.js';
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
//
// 断了接着做：做完的步留在内存里，某一步断了（等输出超时、连接断开、重试用完）就从上一步做完的地方接着请求。消息只往后加，
// 前面的一字不变，前缀缓存照常命中。

/**
 * 几个定死的数：最多几步；到了总时限以后再过多久还没结束就中止（毫秒）；结论最多几个字（数法见 word-count.ts）；超长时最多请它改短
 * 几次；断了以后最多接着请求几次
 */
export const workerDefaults = {
  maxSteps: 100,
  graceMs: 120_000,
  maxChars: 2000,
  maxShortens: 2,
  maxResumes: 2,
} as const;

/** 发给模型的几句话，用户逐字审过 */
const limitText =
  '已达到时间或步数的上限，这一步不能再调用工具。请根据已有的结果写出结论，并写明未完成的部分。';
const interruptedText =
  '模型服务多次中断，这一步不能再调用工具。请根据已有的结果写出结论，并写明未完成的部分。';
const shortenText = (words: number, more?: string) =>
  `结论共 ${words} 字，超过 ${workerDefaults.maxChars} 字的上限。请缩短后重新输出全文${more === undefined ? '' : `；${more}`}。`;
const cutText = (where?: string) =>
  `（结论过长，后文已省略${where === undefined ? '' : `，${where}`}）`;

type Part = TextStreamPart<ToolSet>;
type DoneStep = Parameters<NonNullable<ToolLoop['onStepEnd']>>[0];
/** 一次工具调用执行完的结果；没执行完就被中止时没有 */
type ToolResult = { output: unknown } | { error: unknown } | undefined;
/** 第 step 步的一次请求：收到的各段，和旁听它的（没有旁听、旁听出错时没有） */
type Attempt = { step: number; parts: Part[]; watched: WorkerAttempt | undefined };

/** 各步的用量从它加起：哪一项都没报 */
const noUsage: LanguageModelUsage = {
  inputTokens: undefined,
  inputTokenDetails: {
    noCacheTokens: undefined,
    cacheReadTokens: undefined,
    cacheWriteTokens: undefined,
  },
  outputTokens: undefined,
  outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
  totalTokens: undefined,
};

/** worker 用的设置：开始时取一份，这一个从头到尾用它 */
export type WorkerSettings = ModelCallSettings & {
  /** 等第一段、两段之间、一次工具调用的时限（毫秒），同回复 */
  timeouts: { firstChunkMs: number; chunkMs: number; toolMs: number };
};

/**
 * 结论放不下的内容存到别处的办法，由调用方给（核心不认识文件）。没有时都不提，超长的只截断：
 * - note：指令末尾接的一句；
 * - shorten：请它改短的那一句里多说的半句（不带标点）；这一次不许调用工具时不说；
 * - save：改短以后仍超长时把完整的结论存起来，给出「后文已省略」后面接的半句。抛错时照没有存处理
 */
export type WorkerOverflow = {
  note: string;
  shorten: string;
  save(conclusion: string): Promise<string>;
};

/** 旁听一次请求：收到的各段依次给它，写法同回复的流，没有 start-step */
export type WorkerAttempt = (chunk: MessageChunk) => void;

/**
 * 旁听一个 worker 收到的流，由调用方给（留下过程、知道做到哪一步）。一步可能请求几次：输出途中出错 SDK 重来、断了接着
 * 请求；写回给模型的只有其中几次。抛错只记一行日志，不影响 worker
 */
export type WorkerWatcher = {
  /** 要做第 step 步（从 1 数）了，还没有收到什么；断了接着请求的那一步会再来一次 */
  begin(step: number): void;
  /** 第 step 步的一次请求开始有输出了，返回收这一次的 */
  attempt(step: number): WorkerAttempt;
  /** 第 step 步走完了：写回给模型的是 kept 这几次，这一步别的几次作废。没有走完就结束的那一步不调 */
  done(step: number, kept: readonly WorkerAttempt[]): void;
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
 * （不许调用工具，末尾加一句）。另有一道硬的：过了 timeoutMs 再加 workerDefaults.graceMs 还没结束就中止，按失败算
 * （正在改短结论时不算，用手里那份）。结论是最后一步的文字，没有文字算失败；超长时接着请它改短，最多两次，仍超长、改短
 * 没做成的截断并注明，给了 overflow 时先把手里那份完整的存起来。
 * 工具拿到的 replyId、会话、triggers 是派它的那次回复的（见 ToolContext），purpose 是 worker，workerId 是它自己的。
 * 某一步断了时接着做（见 ask），步数、时限、改短的次数都接着算。
 * 日志 worker.start、worker.end、worker.failed、worker.aborted 带会话 id、它自己的 id、派它的回复的 id（parentReplyId）、
 * 步数、耗时、token，不记工作说明和结论的内容；每次断了接着做记一行 worker.interrupted：第几次、断在第几步、错误的种类，
 * 接着的是收尾步时带 closing；改短没做成记一行 worker.shorten_failed，完整的结论没存成记一行 worker.overflow_failed，都带
 * 原因；旁听出错记一行 worker.watch_failed（一个 worker 只记第一次，只有错误的种类：说明里可能带着内容）。从不抛错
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
  overflow,
  watcher,
  now = new Date(),
  fileStore = createMemoryFileStore(),
  captions,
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
  /** 结论放不下的内容存到哪里，没有时不提 */
  overflow?: WorkerOverflow;
  /** 旁听收到的流 */
  watcher?: WorkerWatcher;
  /** 现在的时间，写进请求（本机时区） */
  now?: Date;
  /** 工具结果里的图片存在这里 */
  fileStore?: FileStore;
  /** 存着的图片的描述：发给不支持图片的来源时用 */
  captions?: Pick<Captioner, 'lookup'> | undefined;
  logger?: Logger;
  /** 派它的回复被中止时中止 */
  abortSignal?: AbortSignal;
  /** 它自己的 id，默认现生成 */
  workerId?: string;
}): Promise<WorkerResult> {
  const logFields = {
    conversationId: conversation.id,
    replyId: workerId,
    parentReplyId: replyId,
    modelId: firstModelId(settings),
    purpose: 'worker',
  };
  const startedAt = Date.now();

  let texts: PromptTexts;
  try {
    texts = await prompts.load();
  } catch (error) {
    // 提示词有误：还没发请求，不记模型调用
    logger.warn(
      {
        ...logFields,
        durationMs: Date.now() - startedAt,
        failure: failureOf(error).kind,
        ...errorFields(error),
      },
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
    captions,
    unsavedImages: transient.digests,
    limit: { signal: deadline.signal, text: `执行超过 ${hardMs / 60_000} 分钟的时限` },
  });
  const record = toolCallRecorder({ store, replyId: workerId, logger, logFields });

  let watchFailed = false;
  /** 旁听的每个入口都经过它：出错只记第一次 */
  function safely<T>(run: () => T): T | undefined {
    try {
      return run();
    } catch (error) {
      if (!watchFailed) {
        watchFailed = true;
        logger.error({ ...logFields, errorType: errorKind(error) }, 'worker.watch_failed');
      }
      return undefined;
    }
  }
  const begin = (step: number) => safely(() => watcher?.begin(step));
  const newAttempt = (step: number): Attempt => ({
    step,
    parts: [],
    watched: safely(() => watcher?.attempt(step)),
  });
  /** 一段交给旁听的 */
  const hear = ({ watched }: Attempt, part: Part) =>
    safely(() => {
      const chunk = watched && toUIMessageChunk<ToolSet, Message>(part, { onError: partError });
      if (chunk) watched(chunk);
    });
  /** 这一步走完了，写回给模型的是这几次 */
  const stepDone = (step: number, kept: readonly Attempt[]) =>
    safely(() =>
      watcher?.done(
        step,
        kept.flatMap(({ watched }) => watched ?? []),
      ),
    );

  // 到目前为止的消息、各步、合计用量：断了接着做、改短结论时接着往后加
  const system = workerInstruction(texts, workerDefaults.maxChars, overflow?.note);
  const messages: ModelMessage[] = [];
  const steps: Array<{
    text: string;
    toolCalls: readonly unknown[];
    /** 断的那一步可能没有 */
    usage?: LanguageModelUsage;
  }> = [];
  let finishReason: string | undefined;
  let toolCallCount = 0;
  /** 断了几次 */
  let interruptions = 0;
  /** 断到收尾了：从收尾步起都不许调用工具，之后请它改短时也是 */
  let noMoreTools = false;

  /**
   * 从 messages 接着请求到不再调用工具为止，给出最后一步的文字（去掉首尾空白）；中途出错、超时、中止时给出错误。做完的步
   * 接进 messages、steps，断的那步里已经开始执行的工具也接进去。closing 是收尾步末尾加的那一句；noMoreTools 时只请求一步、
   * 不许调用工具
   */
  async function request(
    closing: string | undefined,
  ): Promise<{ text: string } | { error: unknown }> {
    const stepsBefore = steps.length;
    const limit = stepLimit({
      maxSteps: noMoreTools ? stepsBefore + 1 : workerDefaults.maxSteps,
      limitMs: timeoutMs,
      startedAt,
      ...(closing === undefined ? {} : { text: closing }),
      onLimit: (reason, step) => {
        if (!noMoreTools) logger.info({ ...logFields, reason, step }, 'worker.limit');
      },
      stepsBefore,
    });
    const watch = watchToolCalls({ logger, logFields, record, stepsBefore });
    const done: DoneStep[] = [];
    // 当前这一步已经开始执行的工具。结果不从流里取：超时中止时流立即结束，刚执行完的可能还没到
    const ran = new Map<string, Promise<ToolResult>>();
    // 当前这一步的这次请求。输出途中出错时 SDK 重来，作废的那几次不留；工具已经开始执行的那次除外（earlier）
    let attempt: Attempt | undefined;
    let earlier: Attempt[] = [];
    // 刚走完的那一步是哪次请求走完的
    let finished: Attempt | undefined;
    const hasRun = ({ parts }: Attempt) =>
      parts.some((part) => part.type === 'tool-call' && ran.has(part.toolCallId));
    // SDK 在开始时和每次重来时各建一个
    const collect = () => {
      if (attempt) {
        if (hasRun(attempt)) earlier.push(attempt);
        attempt = newAttempt(attempt.step);
      }
      return new TransformStream<Part, Part>({
        transform(part, controller) {
          if (part.type === 'start-step') {
            attempt = newAttempt((attempt?.step ?? stepsBefore) + 1);
            earlier = [];
          }
          if (attempt) {
            attempt.parts.push(part);
            if (part.type !== 'start-step') hear(attempt, part);
            if (part.type === 'finish-step') finished = attempt;
          }
          controller.enqueue(part);
        },
      });
    };
    const toolSet = toToolSet(
      tools,
      (tool, input, { toolCallId, abortSignal: toolAbort }) => {
        const running = runTool(tool, input, {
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
        });
        ran.set(
          toolCallId,
          running.then(
            (output) => ({ output }),
            (error: unknown) => (toolAbort?.aborted ? undefined : { error }),
          ),
        );
        return running;
      },
      fileStore,
      transient,
    );
    if (tools.length === 0) begin(stepsBefore + 1);
    const result = call.stream(system, [...messages], {
      ...(tools.length === 0
        ? {}
        : {
            tools: toolSet,
            toolChoice: 'auto',
            prepareStep: (options) => {
              const prepared = limit.loop.prepareStep(options);
              begin(limit.step());
              return prepared;
            },
            // 出过错误段的那一步也可能正常结束、执行了工具：不让 SDK 自己往下走
            stopWhen: () => call.tracker.attemptFailed() || limit.loop.stopWhen(),
          }),
      onStepEnd: (step) => {
        if (call.tracker.attemptFailed()) return;
        done.push(step);
        ran.clear();
        if (finished) stepDone(finished.step, [finished]);
      },
      experimental_transform: collect,
    });
    let failure: { error: unknown } | undefined;
    try {
      await drainStream(result.stream.pipeThrough(watch.stream), () =>
        abortSignal?.aborted
          ? new DOMException('worker 被中止', 'AbortError')
          : new DOMException(call.timeoutText(call.tracker.attemptHasOutput()), 'TimeoutError'),
      );
    } catch (error) {
      failure = { error };
    }
    toolCallCount += watch.count();
    for (const step of done) {
      messages.push(...step.response.messages);
      steps.push(step);
    }
    if (!failure) {
      finishReason = done.at(-1)?.finishReason;
      return { text: done.at(-1)?.text.trim() ?? '' };
    }
    // 断的那一步没有执行工具时整步不要，同回复；接着请求的就是这一步
    if (ran.size > 0 && attempt) {
      const results = new Map<string, ToolResult>();
      for (const [toolCallId, result] of ran) results.set(toolCallId, await result);
      const kept = [...earlier, attempt].filter(hasRun);
      for (const each of kept) {
        const parts = settledParts(each.parts, results);
        // 结果可能没从流里来过，这里补上
        for (const part of parts) {
          if (part.type === 'tool-result' || part.type === 'tool-error') hear(each, part);
        }
        messages.push(...(await stepMessages(parts, toolSet)));
      }
      stepDone(attempt.step, kept);
      const end = attempt.parts.find((part) => part.type === 'finish-step');
      steps.push({ text: '', toolCalls: [...ran.keys()], ...(end ? { usage: end.usage } : {}) });
    }
    return failure;
  }

  /**
   * 末尾加一条 user 消息，请求到不再调用工具为止，返回最后一步的文字。closing 是碰到上限时末尾加的那一句；改短结论时
   * 不给：那时要它做的就是重新输出，再加会盖过「请缩短」。
   * 断了（见 isInterruption；几家来源都失败时有一家是断了就算）就从上一步做完的地方接着请求，从名单的第一家重新来，一个
   * worker 合计 workerDefaults.maxResumes 次；用完了再断，
   * 请求一次收尾步（一步都没做完过、改短结论时不请求）。收尾步也断、别的错误都抛出
   */
  async function ask(content: string, closing?: string): Promise<string> {
    messages.push({ role: 'user', content });
    for (;;) {
      const outcome = await request(
        noMoreTools && closing !== undefined ? interruptedText : closing,
      );
      if ('text' in outcome) return outcome.text;
      const { error } = outcome;
      const interrupted = [{ error }, ...call.failures(error)].some((failure) =>
        isInterruption(failure.error),
      );
      if (abortSignal?.aborted || deadline.signal.aborted || !interrupted) throw error;
      interruptions++;
      if (interruptions > workerDefaults.maxResumes) {
        if (noMoreTools || closing === undefined || steps.length === 0) throw error;
        noMoreTools = true;
      }
      logger.warn(
        {
          ...logFields,
          interruption: interruptions,
          step: call.tracker.steps(),
          ...(noMoreTools ? { closing: true } : {}),
          ...errorFields(error),
        },
        'worker.interrupted',
      );
      call.tracker.resume(steps.length);
      call.fromFirst();
    }
  }

  /**
   * 请它把手里的结论改短，返回改短的。没做成（断到底、别的错误、到了硬时限、没有文字）时记一行日志，返回 undefined：
   * 手里那份仍是完整的，只是太长。被中止时抛出
   */
  async function shorten(words: number): Promise<string | undefined> {
    // 下一步就是收尾步（见 stepLimit）、断到收尾了：不许调用工具，不提存到别处
    const closing =
      noMoreTools ||
      steps.length + 1 >= workerDefaults.maxSteps ||
      Date.now() - startedAt >= timeoutMs;
    let reason: object = { empty: true };
    try {
      const text = await ask(shortenText(words, closing ? undefined : overflow?.shorten));
      if (text !== '') return text;
    } catch (error) {
      if (abortSignal?.aborted) throw error;
      reason = errorFields(error);
    }
    logger.warn({ ...logFields, step: call.tracker.steps(), ...reason }, 'worker.shorten_failed');
    return undefined;
  }

  /** 超长的结论留前 maxChars 个字，末尾另起一行注明；完整的存得下时写明在哪里 */
  async function fitted(text: string): Promise<string> {
    if (wordCount(text) <= workerDefaults.maxChars) return text;
    let where: string | undefined;
    try {
      where = await overflow?.save(text);
    } catch (error) {
      logger.warn({ ...logFields, ...errorFields(error) }, 'worker.overflow_failed');
    }
    return `${firstWords(text, workerDefaults.maxChars)}\n${cutText(where)}`;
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
      const shorter = await shorten(words);
      if (shorter === undefined) break;
      text = shorter;
    }
    const used = steps.flatMap((step) => step.usage ?? []);
    usage = combineSteps(used.reduce(addUsage, noUsage), used);
    callOutcome = stepsOutcome(steps);
    const reported = toUsage(usage);
    result =
      text === ''
        ? { workerId, outcome: 'failed', reason: '未给出结论' }
        : {
            workerId,
            outcome: 'completed',
            conclusion: await fitted(text),
            ...(reported ? { usage: reported } : {}),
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
      {
        ...summary,
        ...(failure === undefined
          ? { empty: true }
          : { failure: failureOf(failure).kind, ...errorFields(failure) }),
      },
      'worker.failed',
    );
  }
  return result;
}

/** 断的那一步里一次请求收到的各段，执行完的工具在调用后面带上结果；没执行完的没有 */
function settledParts(parts: readonly Part[], results: ReadonlyMap<string, ToolResult>): Part[] {
  return parts.flatMap((part): Part[] => {
    if (part.type === 'error' || part.type === 'abort') return [];
    // 执行了的工具的结果以 results 为准，跟在它的调用后面
    if (part.type === 'tool-result' || part.type === 'tool-error') {
      return results.has(part.toolCallId) ? [] : [part];
    }
    const result = part.type === 'tool-call' ? results.get(part.toolCallId) : undefined;
    if (!result) return [part];
    const type = 'error' in result ? 'tool-error' : 'tool-result';
    return [part, { ...part, ...result, type } as Part];
  });
}

/**
 * 断的那一步写成接着请求的消息：思考、文字和工具调用照收到的，执行完的带结果，没执行完的以「工具调用未完成」结束，同回复
 * 被中止时的做法（见 settleToolParts）。工具要等模型的输出正常结束才开始执行，所以这时思考是完整的
 */
async function stepMessages(parts: readonly Part[], tools: ToolSet): Promise<ModelMessage[]> {
  const stream = new ReadableStream<Part>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.close();
    },
  });
  let message: UIMessage | undefined;
  for await (const state of readUIMessageStream({
    stream: toUIMessageStream({ stream, onError: partError }),
  })) {
    message = state;
  }
  return convertToModelMessages(
    [{ role: 'assistant', parts: settleToolParts((message?.parts ?? []) as Message['parts']) }],
    { tools },
  );
}

/** 工具的错误都已换成 ToolError（不合规的调用的是文字），message 就是模型看到的说明 */
const partError = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * 这次失败是断了（等输出超时、连接断开、可重试的错误重试用完、输出途中的错误），再请求一次可能就好。请求本身不对、key 不对
 * 这样的（400 到 499 里不可重试的）、没有跟过去的重定向，再来一次也一样，收尾步里模型硬要调用工具也不是断了，都不算。内容过滤
 * （请求时回的、流里报的）重试用完了仍被拒，也不算。中止和硬时限由调用方先排除
 */
function isInterruption(error: unknown): boolean {
  if (RetryError.isInstance(error)) return isInterruption(error.lastError);
  if (ToolChoiceViolationError.isInstance(error) || isContentFilter(error)) return false;
  if (!APICallError.isInstance(error) && !StreamProviderError.isInstance(error)) return true;
  const status = error.statusCode ?? 0;
  return error.isRetryable || status < 300 || status > 499;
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
