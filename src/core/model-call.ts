import {
  streamText,
  wrapLanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import { trackAttempts, type AttemptTracker } from './attempts.js';
import type { Captioner } from './captions.js';
import { errorKind, summarizeError } from './errors.js';
import type { Logger } from './logger.js';
import type { MessageChunk } from './message.js';
import { toCallTokens } from './model.js';
import { createRequestImages } from './request-images.js';
import type { RequestSize } from './request-size.js';
import type { MemoryChanges } from './segments.js';
import { sourcesOf, switchSources, type ModelChoice } from './sources.js';
import type { ConversationStore, Memory, ModelCall } from './storage/types.js';

// 几种模型调用（回复、摘要、整理记忆、合并往事、描述图片、worker、概括）共用的几样：发请求（重试、超时、拒收工具图片
// 和 Files API 的兜底；描述图片、概括的另在 ask-once.ts）、多步循环的上限、超时的说明、读完流、按步判断结果、在模型
// 调用表记一行；整理记忆、合并往事前后比出改了几条

/** 装了工具时传给 streamText 的几项：工具集与多步的控制，做完一步时的回调，流经过的转换 */
export type ToolLoop = Pick<
  Parameters<typeof streamText<ToolSet>>[0],
  | 'tools'
  | 'toolChoice'
  | 'toolApproval'
  | 'stopWhen'
  | 'prepareStep'
  | 'onStepEnd'
  | 'experimental_transform'
>;

/** 发请求要的几项设置（ConversationSettings 里的） */
export type ModelCallSettings = ModelChoice & {
  maxRetries: number;
  timeouts: { firstChunkMs: number; chunkMs: number };
};

/** startModelCall 的参数 */
export type ModelCallOptions = {
  /** 存储里的会话 id：带进请求记录；没有时请求不进请求记录 */
  conversationId: string | undefined;
  store: Pick<ConversationStore, 'recordCall'>;
  logger: Logger;
  /** 这次调用开始时取到的设置 */
  settings: ModelCallSettings;
  /** 调用方的中止信号；请求被中止而它没有中止时，就是超时 */
  abortSignal?: AbortSignal;
  logFields: object;
  notify: (chunk: MessageChunk) => void;
  /** 模型调用表里区分用途的几列 */
  kind: Pick<ModelCall, 'purpose' | 'summaryReason' | 'replyId'>;
  /** 存着的图片的描述：发给不支持图片的来源时，图换成它（见 request-images.ts）。不给时都当作没有 */
  captions?: Pick<Captioner, 'lookup'> | undefined;
  /** 不比各家的上下文上限 */
  ignoreContextLimits?: boolean;
  /** 请求记录里不留数据的图片（只在这一次回复交给模型的图片，见 TransientImages 的 digests） */
  unsavedImages?: ReadonlySet<string>;
  /**
   * 另有的时限，到时请求跟着中止，按超时算（不是调用方中止）；那次请求在请求记录里的错误说明是 text：
   * - signal（worker）：整次的，几家来源合在一起；
   * - perSourceMs（整理记忆、合并往事）：每家来源一份，从这次调用建立、换到这一家时算起。前面几家到时换下一家，最后一家到时中止整次，
   *   执行中的工具也中止
   */
  limit?: { text: string } & ({ signal: AbortSignal } | { perSourceMs: number });
};

/**
 * 一次模型调用（回复、摘要、整理记忆、合并往事或 worker），重试与超时相同。tracker 先建好，调用方随时能读它的统计；
 * stream() 才真正发出请求。调用结束时由调用方 record()，在模型调用表记一行。
 * 用哪几家来源、重试次数、超时取这次调用开始时取到的设置（settings），整次调用都用它；这一家失败时换下一家，见 sources.ts
 */
export function startModelCall({
  conversationId,
  store,
  logger,
  settings,
  abortSignal,
  logFields,
  notify,
  kind,
  captions,
  ignoreContextLimits,
  unsavedImages,
  limit,
}: ModelCallOptions) {
  const {
    maxRetries,
    timeouts: { firstChunkMs, chunkMs },
  } = settings;
  const list = sourcesOf(settings);
  const limitSignal = limit && 'signal' in limit ? limit.signal : undefined;
  const perSourceMs = limit && 'perSourceMs' in limit ? limit.perSourceMs : undefined;
  // 每家一份的时限在最后一家到了
  let limitReached = false;
  /** 超时的说明：另有的时限到了；或者看超时那次请求有没有输出过，区分首段超时与段间超时 */
  const timeoutText = (hadOutput: boolean) =>
    limit && (limitReached || limitSignal?.aborted)
      ? limit.text
      : chunkTimeoutText(settings.timeouts, hadOutput);
  const createdAt = Date.now();
  // 第一次请求发出（第一次 stream()）的时间；拒收图片后的重试不改它。
  // 没来得及发出请求就出错时，按建立这次调用的时间算
  let startedAt: number | undefined;
  // 超时由这个控制器中止 streamText；与调用方的中止分开，结束时据此区分。每次 stream() 换一个新的：中止过的不能再用，
  // 而 worker 超时以后会接着请求
  let timeoutController = new AbortController();
  const tracker = trackAttempts({
    logger,
    logFields,
    maxRetries,
    abortSignal,
    firstChunkMs,
    chunkMs,
    onTimeout: () => {
      sources.timedOut();
      timeoutController.abort();
    },
    timeoutText,
    notify,
    // 请求记录：每次请求带上会话、用途、回复（没有会话 id 时不带，provider 的 fetch 不记）
    request:
      conversationId === undefined
        ? undefined
        : {
            conversationId,
            purpose: kind.purpose,
            replyId: kind.replyId,
            ...(unsavedImages ? { unsavedImages } : {}),
          },
  });
  let limitTimer: NodeJS.Timeout | undefined;
  const startLimit = () => {
    if (perSourceMs === undefined) return;
    clearTimeout(limitTimer);
    limitTimer = setTimeout(() => {
      if (sources.expire(limit!.text)) return;
      limitReached = true;
      timeoutController.abort();
    }, perSourceMs);
  };
  const images = createRequestImages({
    sources: list.sources,
    tracker,
    captions,
    // 摘要、整理记忆不这样：写下来的会一直留着，失败了等下次再做
    describesRejected: kind.purpose === 'reply' || kind.purpose === 'worker',
    logger,
    logFields,
  });
  const sources = switchSources({
    list,
    tracker,
    images,
    ...(ignoreContextLimits ? { ignoreContextLimits } : {}),
    onUse: startLimit,
    logger,
    logFields,
  });
  startLimit();
  return {
    tracker,
    timeoutText,
    /** 这次调用以 error 失败：换过来源时各家失败的原因，照试的先后（见 switchSources 的 failures） */
    failures: sources.failures,
    /** 哪几家因为内容过滤拒收了、最后用的是哪一家（见 switchSources） */
    refusedBy: sources.refusedBy,
    lastSource: sources.current,
    /** 从名单的第一家重新来一遍：另起一次 stream() 之前调用，不调时接着用此刻那一家 */
    fromFirst: sources.fromFirst,
    /** 请求里可疑的图到此刻怎么样了（见 createRequestImages） */
    imageOutcomes: images.outcomes,
    /** 这次调用里把哪一类图换成过占位 */
    imagesReplaced: images.replaced,
    /** 要不要在第一次请求之前估出它多大（stream 的 firstSize）：有几家来源、有一家填了上下文上限时才用得上 */
    measuresSize: sources.measures,
    /**
     * 发出请求。loop 是装了工具时的工具与多步设置；不给时与没有工具时一样，只有一步。sessionId 是这次调用所属的那一段的
     * session id，每一家拿它换出自己要附加的请求头（见 SessionHeaders），每一步、每次重试都带；不给时不附加。firstSize 是
     * 第一次请求大约多大，不知道时不给，之后每一步照上一步报的
     */
    stream: (
      system: string,
      messages: ModelMessage[],
      loop?: ToolLoop,
      sessionId?: string,
      firstSize?: RequestSize,
    ) => {
      startedAt ??= Date.now();
      timeoutController = new AbortController();
      if (limitReached) timeoutController.abort();
      sources.begin(sessionId, firstSize);
      return streamText({
        // SDK 的每次请求（含两类重试、多步的每一步）都重新调用 doStream，中间件能逐次观察。
        // 真正发给哪一家由 sources 定，这里的 model 只是给 SDK 看的
        model: wrapLanguageModel({
          model: list.sources[0].model,
          middleware: sources.middleware,
        }),
        instructions: system,
        messages,
        maxRetries,
        // 有几家时 SDK 的次数不能先用完：在哪一家再试几次、什么时候停由中间件定。等首段、两段之间的时限也由它计
        streamRetries: list.sources.length > 1 ? Number.MAX_SAFE_INTEGER : maxRetries,
        abortSignal: AbortSignal.any([
          ...(abortSignal ? [abortSignal] : []),
          timeoutController.signal,
          ...(limitSignal ? [limitSignal] : []),
        ]),
        // 错误经 stream 交给调用方；不传时 SDK 默认把整个错误对象打到 stderr。
        // 不返回 { retry: true }，不额外请求重试
        onError: () => {},
        ...loop,
        // 失败的那一步以后不走下一步。对方没给结束原因就收了流时，provider 先补出收全的调用再报错；
        // 调的是没有的工具、参数不合时，SDK 给它们补上报错的结果，当作工具都做完了，会接着请求
        ...(loop?.stopWhen
          ? { stopWhen: [() => tracker.attemptFailed(), ...[loop.stopWhen].flat()] }
          : {}),
        onStepEnd: (step) => {
          tracker.runs.stepDone(step.usage);
          return loop?.onStepEnd?.(step);
        },
      });
    },

    /**
     * 调用结束：在模型调用表记一行，连同请求过的各家来源。正常结束（completed、empty）才记结束原因与用量（各步之和），
     * 失败才记错误；步数取发出过请求的步数，工具调用次数由调用方给（摘要为 0）。
     * 写入出错（如退出时数据库已关闭）只记日志，从不抛出
     */
    async record({
      outcome,
      finishReason,
      usage,
      error,
      toolCalls = 0,
    }: {
      outcome: ModelCall['outcome'];
      finishReason?: string;
      usage?: LanguageModelUsage;
      error?: unknown;
      toolCalls?: number;
    }): Promise<void> {
      clearTimeout(limitTimer);
      const start = startedAt ?? createdAt;
      await recordModelCall(
        store,
        {
          kind,
          model: sources.modelId(),
          startedAt: start,
          durationMs: Date.now() - start,
          tracker,
          outcome,
          finishReason,
          usage,
          error,
          toolCalls,
        },
        { logger, logFields: { ...logFields, purpose: kind.purpose } },
      );
    },
  };
}

/**
 * 多步循环的上限（回复、worker 共用）：每一步开始前查，这一步是第 maxSteps 步，或者从 startedAt 起已经过了 limitMs，
 * 这一步就是收尾步：不许调用工具，末尾加一条 text（不给时不加），之后不再有下一步。收尾步开始时调用 onLimit。
 * step() 是当前第几步（从 1 数），工具执行时记进日志和工具调用表。stepsBefore 是这次 streamText 之前已经走过几步
 */
export function stepLimit({
  maxSteps,
  limitMs,
  startedAt,
  text,
  onLimit,
  stepsBefore = 0,
}: {
  maxSteps: number;
  limitMs: number;
  startedAt: number;
  text?: string;
  onLimit: (reason: 'steps' | 'time', step: number) => void;
  stepsBefore?: number;
}): {
  step: () => number;
  loop: { stopWhen: () => boolean; prepareStep: NonNullable<ToolLoop['prepareStep']> };
} {
  let step = stepsBefore + 1;
  let finalStep = false;
  return {
    step: () => step,
    loop: {
      // 收尾步之后不再有下一步；其余时候模型不再调工具，循环自然结束
      stopWhen: () => finalStep,
      prepareStep: ({ stepNumber, messages }) => {
        step = stepsBefore + stepNumber + 1;
        const reason =
          step >= maxSteps ? 'steps' : Date.now() - startedAt >= limitMs ? 'time' : undefined;
        if (!reason) return undefined;
        finalStep = true;
        onLimit(reason, step);
        // 工具定义照旧发出，只是这一步不许调用（SDK 只在 none 时不执行工具，所以不用 auto）。DeepSeek 见到
        // tool_choice 为 none 时当作没有工具来拼提示（工具定义、之前各轮的思考都不拼进去），这一步只命中
        // system 那一截；这一步几乎碰不到，不为它改。
        // 收尾提示不包标签，只加在这次请求的末尾，不写进历史
        return {
          toolChoice: 'none',
          ...(text === undefined
            ? {}
            : { messages: [...messages, { role: 'user' as const, content: text }] }),
        };
      },
    },
  };
}

/**
 * 数出每一步里模型一起发出了哪些调用（ToolContext 的 stepCalls）。loop 是原来的多步设置，返回的那份代替它交给
 * streamText；calls() 是当前这一步的工具名，每一步换一个新的数组，冻住的：它原样交给工具（插件也拿得到），改不了。
 * 借 SDK 执行前问要不要批准的地方来数，自己不表态（返回 undefined，照常执行）：它等模型这一步说完才一起执行工具，
 * 执行之前每个有效的调用各问一次；参数不合结构的、没有这个工具的不问。允许重试时，SDK 攒着工具调用等这一步说完，
 * 重试就丢掉，所以断掉的那次不会问到这里
 */
export function countStepCalls<LOOP extends { prepareStep: NonNullable<ToolLoop['prepareStep']> }>(
  loop: LOOP,
): { calls: () => readonly string[]; loop: LOOP & Pick<ToolLoop, 'toolApproval'> } {
  let calls: readonly string[] = [];
  return {
    calls: () => calls,
    loop: {
      ...loop,
      prepareStep: (options) => {
        calls = Object.freeze([]);
        return loop.prepareStep(options);
      },
      toolApproval: ({ toolCall }) => {
        calls = Object.freeze([...calls, toolCall.toolName]);
        return undefined;
      },
    },
  };
}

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
 * 一次调用结束：在模型调用表记一行，连同请求过的各家来源（见 trackSourceRuns）；模型是最后请求的那个，一次请求都没发出时是
 * model。正常结束（completed、empty）才记结束原因与用量，失败才记错误的种类；请求次数、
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
    tracker: Pick<AttemptTracker, 'stats' | 'firstOutputAt' | 'steps' | 'runs'>;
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
  const sources = tracker.runs.rows(finished && usage !== undefined);
  const row: ModelCall = {
    ...kind,
    model: tracker.runs.lastModel() ?? model,
    startedAt: new Date(startedAt).toISOString(),
    durationMs,
    firstOutputMs: firstOutputAt === undefined ? undefined : firstOutputAt - startedAt,
    attempts: tracker.stats.attempts,
    outcome,
    ...(finished ? { finishReason, ...(usage && toCallTokens(usage)) } : {}),
    ...(outcome === 'failed' ? { error: errorKind(error) } : {}),
    steps: tracker.steps(),
    toolCalls,
    ...(sources.length === 0 ? {} : { sources }),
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
