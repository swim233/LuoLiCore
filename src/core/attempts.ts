import { APICallError, ToolChoiceViolationError, type LanguageModelMiddleware } from 'ai';
import { abortable } from './abortable.js';
import { failureOf, filteredOutput, withRetryRule, type FailureKind } from './failure.js';
import type { Logger } from './logger.js';
import { errorIdSource, requestIdOf, type RequestIdSource } from './request-id.js';
import { withRequestContext, type RequestContext } from './request-log/capture.js';
import type { MessageChunk, MessageData } from './message.js';
import { trackSourceRuns, type SourceRuns } from './source-runs.js';

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type ModelStream = Awaited<ReturnType<WrapStream>>['stream'];
type ModelStreamPart = ModelStream extends ReadableStream<infer P> ? P : never;

export type AttemptStats = {
  /** 模型请求次数，含重试 */
  attempts: number;
  /** 请求阶段（流开始前）的重试次数，由 SDK 的 maxRetries 执行 */
  requestRetries: number;
  /** 流中出现错误事件后的重新生成次数，由 SDK 的 streamRetries 执行 */
  streamRetries: number;
};

/** 后面还有别家来源时，这几种失败先在这一家试满次数，别的马上换 */
const retriedFirst: ReadonlySet<FailureKind> = new Set([
  'unreachable',
  'rate-limit',
  'server',
  'interrupted',
]);

/** 只有一步的几种用途：请求记录里不记第几步 */
const oneStep: ReadonlySet<RequestContext['purpose']> = new Set(['summary', 'caption', 'title']);

export type AttemptTracker = ReturnType<typeof trackAttempts>;

/** 一次请求正常走完时报的用量，没报的是 undefined */
type ReportedUsage = { input: number | undefined; output: number | undefined };

/** 跟踪的是哪一家来源的请求（见 sources.ts） */
export type TrackedSource = {
  /** 来源的 id，不给时是空的 */
  id?: string;
  /** 加进 model.attempt 日志的几项 */
  logFields?: object;
  /**
   * 后面还有没有别家，每次请求开始时问。有的时候，失败了在这一家再不再试照 retriedFirst，不照 SDK，由调用方照 retrying() 做；
   * 流里报了错就不再往下读；输出以内容过滤结束也算失败
   */
  hasNext?: () => boolean;
  /**
   * 有几家来源、几步在同一次 streamText 里时给：断开正在发的这一次请求用的，它的 signal 已经并进请求的 abortSignal。这时超时
   * 只断开这一次，不中止整次；开始返回以后的失败（超时、连接断开也是）都给成流里的 error 段，SDK 才会重做这一步，这种的重试
   * 也由它做
   */
  cutOff?: () => AbortController;
  /**
   * 开始返回以后失败，在这一家也不再试了。返回了提示（可以一条都没有）时这一步要重做：提示和 reset-step 一起接在半截后面，
   * 后面的段不再管；没有返回时这次调用就此失败，半截留着
   */
  onStreamFailed?: (error: unknown, kind: FailureKind) => MessageChunk[] | undefined;
  /** 一次请求正常走完。filtered：是以内容过滤结束的，后面没有别家时才会这样 */
  onSucceeded?: (usage: ReportedUsage, filtered: boolean) => void;
};

/**
 * 跟踪一次模型调用（回复、摘要、整理记忆、合并往事、描述图片、概括）里的每次请求：写 `model.attempt` 日志、统计两类重试、
 * 通知前端、计等首段和两段之间的时限。
 * 是否会重试的判断照搬 SDK，SDK 本身没有逐次重试的回调。请求阶段的错误先照 withRetryRule 改过能不能重试，再交给 SDK。
 * 后面还有别家来源的（见 TrackedSource 的 hasNext）不照 SDK，照 retriedFirst。
 */
export function trackAttempts({
  logger,
  logFields,
  maxRetries,
  abortSignal,
  firstChunkMs,
  chunkMs,
  onTimeout,
  timeoutText,
  notify,
  request,
}: {
  logger: Logger;
  logFields: object;
  maxRetries: number;
  /** 用户的中止信号；请求被中止而它没有中止时，就是超时 */
  abortSignal?: AbortSignal;
  /** 每次请求从发出起到第一段内容的时限 */
  firstChunkMs: number;
  /** 两段内容之间的时限；不给时这里不计 */
  chunkMs?: number;
  /** 上面两个时限到了：由调用方中止整次。给了 cutOff 的来源不调用，只断开那一次请求 */
  onTimeout: () => void;
  /** 超时中止的那次请求的错误说明，参数是这次请求有没有输出过 */
  timeoutText: (hadOutput: boolean) => string;
  /** 请求阶段的重试提示，发生在流开始前，直接写进外层流 */
  notify: (chunk: MessageChunk) => void;
  /**
   * 每次请求带给 provider 的 fetch 的说明（请求记录用，见 withRequestContext）；不给时不带。
   * unsavedImages：请求体里不留数据的图片（见 NewRequest），这次回复里会一直添，给的是同一份集合
   */
  request?: Pick<RequestContext, 'conversationId' | 'purpose' | 'replyId' | 'unsavedImages'>;
}): {
  /** 只用一个模型时的中间件 */
  middleware: LanguageModelMiddleware;
  /** 有几家来源时每家一个，计数合在一起 */
  forSource: (source: TrackedSource) => LanguageModelMiddleware;
  /** 换到下一家来源，或者又从前面的一家用起：两类重试重新计数 */
  nextSource: () => void;
  /** 请求过哪几家来源。各家的请求次数加起来等于 stats 的 attempts */
  runs: Pick<SourceRuns, 'failed' | 'stepDone' | 'lastModel' | 'rows'>;
  /** 请求阶段的一条提示：前面还有没插入的流式重试提示时排在它后面，不然直接写出 */
  notice: (chunk: MessageChunk) => void;
  /** 包在 UI 流上：在新一次尝试的内容之前插入流式重试的提示与 reset-step；这一步还没开始时只有提示 */
  markStreamRetries: () => TransformStream<MessageChunk, MessageChunk>;
  /**
   * 同一轮回复里另起一次 streamText 调用（拒收图片后的重试）：按新调用重新计数，
   * 丢掉上一次调用还没插入的流式重试提示（上一次调用的 UI 流整个不发出）。stats 照常累计
   */
  restart: () => void;
  /**
   * 断了以后另起一次 streamText 接着请求（worker）：两类重试重新计数，步数接着数，下一次请求是第 step 步（从 0 数）。
   * 仍是断的那一步时，这一步的第几次尝试也接着数。stats 照常累计
   */
  resume: (step: number) => void;
  /**
   * 刚失败的那次请求被外层的中间件接住、重发了（工具图片被拒收后换成占位），SDK 没有看到这次失败：
   * 不算进请求阶段的连续失败，之后的重试序号与 SDK 一致
   */
  discountFailure: () => void;
  /** 最近一次请求失败了，而且在这一家还会再试 */
  retrying: () => boolean;
  /** 请求阶段连续失败了几次 */
  requestFailures: () => number;
  /** 同一步里换了内容再请求（工具图片因内容过滤换成占位），次数另算：请求阶段的重试重新计数 */
  recount: () => void;
  /** 到目前为止有过回答的请求有几次：开始有输出的，或者没有输出、正常走完的 */
  answered: () => number;
  stats: AttemptStats;
  /**
   * 第一次出现输出（非空的文字、推理、工具调用参数，完整的工具调用）的时间（Date.now()），
   * 之后被流式重试作废的也算；还没有时为 undefined
   */
  firstOutputAt: () => number | undefined;
  /** 发出过请求的步数；拒收图片后的重试从第 1 步重新数，这里取两次调用里多的那个 */
  steps: () => number;
  /**
   * 最近一次请求是否已有输出（文字、推理、工具调用）。超时结束回复时据此区分
   * 首段超时与段间超时：超时那次请求就是最近一次
   */
  attemptHasOutput: () => boolean;
  /**
   * 最近一次请求是否失败了：请求时就报错，或者流里有过错误段。SDK 仍可能当这一步正常结束：错误段后面还有正常的结束段时，
   * 照样执行工具、接着走下一步；输出途中出错、重来的请求又失败时，拿出错那次的半截当这一步的内容。调用方据此认出这一步断过
   */
  attemptFailed: () => boolean;
  /** 最近一次请求失败的原因，和它那行 model.attempt 日志写的一样；没有失败、被用户中止时为 undefined */
  attemptFailure: () => FailureKind | undefined;
} {
  const stats: AttemptStats = { attempts: 0, requestRetries: 0, streamRetries: 0 };
  const runs = trackSourceRuns();
  let firstOutputAt: number | undefined;
  // 当前这次调用里请求阶段连续失败的次数。SDK 每次调用（包括流式重试发起的那次）
  // 都重新计算请求重试次数，这个计数与 SDK 的 tryNumber 对应
  let requestFailures = 0;
  // 当前这一步里流式重试的次数（SDK 的 streamRetries 按步计）
  let stepStreamRetries = 0;
  // 当前这一步发出的请求数：请求记录里「这一步的第几次尝试」。拒收图片后另起的调用从第 1 步
  // 重新数，被拒的也是第 1 步，所以 restart 不清零，接着数
  let stepAttempts = 0;
  // 当前是这次 streamText 调用的第几步（从 0 数）。SDK 不告诉中间件，按请求推断：
  // 一次请求正常结束后的下一次请求是新的一步，失败后的下一次是同一步的重试
  let step = 0;
  let stepDone = false;
  let steps = 0;
  // 最近一次请求是否已有输出
  let attemptOutput = false;
  // 最近一次请求是否失败了
  let attemptFailed = false;
  // 它失败的原因
  let attemptFailure: FailureKind | undefined;
  // 最近一次请求失败了，而且在这一家还会再试
  let retrying = false;
  // 有过回答的请求数
  let answered = 0;
  // UI 流里已出现的内容段起点数（见 modelStarts），用来在 UI 流里定位尝试的边界
  let contentStarts = 0;
  // 等待插入 UI 流的流式重试提示。notices 首项是重新生成提示，其后是这次重新生成的
  // 请求阶段重试提示：它们若直接写出，会排到「输出中断」之前，甚至夹在失败那次的半截中间。
  // step 是出错的那一步：UI 流可能还没走完前一步，不能在前一步的结尾插入
  const pendingStreamRetries: Array<{
    notices: MessageChunk[];
    step: number;
    afterStarts: number;
  }> = [];

  const retryNotice = (data: MessageData['retry']): MessageChunk => ({
    type: 'data-retry',
    data,
    transient: true,
  });

  const notice = (chunk: MessageChunk) => {
    const pending = pendingStreamRetries.at(-1);
    if (pending) pending.notices.push(chunk);
    else notify(chunk);
  };

  const forSource = ({
    id: sourceId = '',
    logFields: sourceFields,
    hasNext: askNext,
    cutOff,
    onStreamFailed,
    onSucceeded,
  }: TrackedSource): LanguageModelMiddleware => ({
    wrapStream: async ({ doStream, model, params }) => {
      const own = cutOff?.();
      const hasNext = askNext?.() ?? false;
      if (stepDone) {
        step++;
        stepDone = false;
        stepStreamRetries = 0;
        stepAttempts = 0;
      }
      const attempt = ++stats.attempts;
      runs.request(sourceId, model.modelId);
      const stepAttempt = ++stepAttempts;
      steps = Math.max(steps, step + 1);
      attemptOutput = false;
      attemptFailed = false;
      attemptFailure = undefined;
      retrying = false;
      const startedAt = Date.now();
      // 从哪里取这次请求的 id：响应还没到时是空的
      let idSource: RequestIdSource = {};
      const fields = () => ({
        ...logFields,
        ...sourceFields,
        attempt,
        step: step + 1,
        durationMs: Date.now() - startedAt,
        ...requestIdOf(idSource),
      });
      // 这次请求是怎么被中止的：用户中止，或超时（调用方合并进 params.abortSignal 的时限、下面的计时，都会中止它，
      // 而用户的信号不变）
      const abortedBy = () =>
        abortSignal?.aborted ? 'user' : params.abortSignal?.aborted ? 'timeout' : undefined;
      /** 只断开了这一次请求时，它的超时错误 */
      const ownTimeout = (): DOMException | undefined =>
        own?.signal.aborted && !abortSignal?.aborted
          ? (own.signal.reason as DOMException)
          : undefined;
      // 被用户中止的请求不算失败、不算重试；超时算失败，SDK 不重试
      const logAborted = (phase: 'request' | 'stream') => {
        if (abortedBy() === 'user') {
          logger.info({ ...fields(), phase, aborted: true, willRetry: false }, 'model.attempt');
        } else {
          attemptFailure = 'timeout';
          logger.warn(
            { ...fields(), phase, ok: false, timeout: true, failure: 'timeout', willRetry: false },
            'model.attempt',
          );
        }
      };

      // 这次请求有没有输出过；超时中止时据此说明是哪种超时
      let hadOutput = false;
      // 等首段、两段之间的时限都在这里计，不交给 SDK：它的首段时限从收到响应头才开始，服务端迟迟不响应时等不到；它到时
      // 中止整次，不能只断开这一次。首段从发出请求起计到第一段内容为止，之后每来一段重新计；每次请求（含重试）各计各的，
      // 重试等待不算在内
      const expired = () =>
        own ? own.abort(new DOMException(timeoutText(hadOutput), 'TimeoutError')) : onTimeout();
      let timer: NodeJS.Timeout | undefined = setTimeout(expired, firstChunkMs);
      const stopTimer = () => clearTimeout(timer);

      const context: RequestContext | undefined = request && {
        conversationId: request.conversationId,
        purpose: request.purpose,
        replyId: request.replyId,
        // 摘要、描述图片、概括只有一步，不记第几步；回复、整理记忆（ADR-0026）、合并往事都是多步
        step: oneStep.has(request.purpose) ? undefined : step + 1,
        attempt: stepAttempt,
        ...(request.unsavedImages ? { unsavedImages: request.unsavedImages } : {}),
        aborted: () => {
          const by = abortedBy();
          if (by === 'user') return { outcome: 'aborted' };
          if (by === 'timeout') {
            return { outcome: 'failed', error: ownTimeout()?.message ?? timeoutText(hadOutput) };
          }
          return undefined;
        },
      };

      let result;
      try {
        result = context ? await withRequestContext(context, doStream) : await doStream();
      } catch (caught) {
        stopTimer();
        attemptFailed = true;
        idSource = errorIdSource(caught);
        if (abortedBy()) {
          logAborted('request');
          throw ownTimeout() ?? caught;
        }
        const error = withRetryRule(caught);
        const { kind } = failureOf(error);
        attemptFailure = kind;
        requestFailures++;
        // SDK：APICallError 且可重试，且本次调用的失败次数未超过 maxRetries
        const willRetry =
          (hasNext
            ? retriedFirst.has(kind)
            : APICallError.isInstance(error) && error.isRetryable) && requestFailures <= maxRetries;
        logger.warn(
          {
            ...fields(),
            phase: 'request',
            ok: false,
            ...describeFailure(error),
            failure: kind,
            willRetry,
          },
          'model.attempt',
        );
        retrying = willRetry;
        if (willRetry) {
          stats.requestRetries++;
          const statusCode = APICallError.isInstance(error) ? error.statusCode : undefined;
          notice(
            retryNotice({ phase: 'request', attempt: requestFailures, maxRetries, statusCode }),
          );
        }
        throw error;
      }
      requestFailures = 0;
      idSource = { headers: result.response?.headers };

      let logged = false;
      // 收尾步（toolChoice 为 none）里 SDK 不放出工具段，也不因它们缓冲之后的段
      const withholdsTools = params.toolChoice?.type === 'none';
      // 这次请求从第一个工具段起，SDK 把之后的段都缓冲到请求正常结束才放出，失败时整批丢弃。
      // held 是缓冲着的内容段起点数
      let buffering = false;
      let held = 0;
      let failed = false;
      // 这次请求报了错、要重来或换家，SDK 不再读它了。没读的那几段可能已经预读到这里，不会到 UI 流里，不能算进段数，
      // 也不能再开始计时
      let dropped = false;
      // 不许调用工具时调了
      let calledTool = false;

      const retriesStream = (kind: FailureKind) =>
        stepStreamRetries < maxRetries && (!hasNext || retriedFirst.has(kind));
      /** 开始返回以后失败（日志已经记了）：把重试或者换来源的提示排在半截后面 */
      const streamFailed = (
        error: unknown,
        kind: FailureKind,
        willRetry: boolean,
        statusCode?: number,
      ) => {
        failed = true;
        attemptFailed = true;
        retrying = willRetry;
        let notices: MessageChunk[] | undefined;
        if (willRetry) {
          stats.streamRetries++;
          stepStreamRetries++;
          notices = [
            retryNotice({ phase: 'stream', attempt: stepStreamRetries, maxRetries, statusCode }),
          ];
        } else {
          notices = onStreamFailed?.(error, kind);
        }
        if (notices) {
          dropped = true;
          pendingStreamRetries.push({ notices, step, afterStarts: contentStarts });
        }
      };
      /** 请求被中止。只断开了这一次的，改成一个 error 段 */
      const stopped = (): ModelStreamPart | undefined => {
        logAborted('stream');
        const error = ownTimeout();
        if (!error) return undefined;
        streamFailed(error, 'timeout', false);
        return redoStep;
      };
      /** 读流出错、收尾步里仍调了工具、以内容过滤结束 */
      const broken = (error: unknown): ModelStreamPart | undefined => {
        const { kind } = failureOf(error, { streaming: true });
        attemptFailure = kind;
        // 后面没有别家时不重试，同 SDK
        const willRetry = hasNext && retriesStream(kind);
        logger.warn(
          {
            ...fields(),
            phase: 'stream',
            ok: false,
            ...describeFailure(error),
            failure: kind,
            willRetry,
          },
          'model.attempt',
        );
        if (hasNext || own) {
          streamFailed(error, kind, willRetry);
          return own && redoStep;
        }
        onStreamFailed?.(error, kind);
        return undefined;
      };

      const stream = observe(
        result.stream,
        {
          onPart(part) {
            if (dropped) return part;
            if (part.type === 'response-metadata') idSource.id = part.id;
            const visible = !(withholdsTools && part.type.startsWith('tool-'));
            if (visible && part.type.startsWith('tool-')) buffering = true;
            if (visible && modelStarts.has(part.type)) {
              if (buffering) held++;
              else contentStarts++;
            }
            if (visible && isOutput(part)) {
              stopTimer();
              if (chunkMs !== undefined) timer = setTimeout(expired, chunkMs);
              if (!hadOutput) answered++;
              attemptOutput = true;
              hadOutput = true;
              firstOutputAt ??= Date.now();
            }
            if (!visible && part.type === 'tool-call') calledTool = true;
            if (part.type === 'finish') stopTimer();
            if (part.type === 'finish' && !failed) {
              const forbidden =
                calledTool &&
                new ToolChoiceViolationError({
                  toolChoice: { type: 'none' },
                  finishReason: part.finishReason.unified,
                  provider: model.provider,
                  modelId: model.modelId,
                  content: [],
                });
              // SDK 要到这一步结束才报这个错，那时不会再重做这一步，后面还有别家也换不了。以内容过滤结束的它不当作出错：
              // 后面还有别家才换，没有时有什么用什么
              const unusable =
                (own && forbidden) ||
                (hasNext && part.finishReason.unified === 'content-filter' && filteredOutput());
              if (unusable) {
                logged = true;
                return broken(unusable) ?? { type: 'error', error: unusable };
              }
              contentStarts += held;
              held = 0;
              stepDone = true;
              if (!hadOutput) answered++;
              // 只有一家：由 SDK 报错，这里只告诉外面这一家没成
              if (forbidden) onStreamFailed?.(forbidden, 'interrupted');
              else {
                const { inputTokens, outputTokens } = part.usage;
                onSucceeded?.(
                  { input: inputTokens.total, output: outputTokens.total },
                  part.finishReason.unified === 'content-filter',
                );
              }
            }
            if (part.type !== 'error') return part;
            stopTimer();
            if (logged) return part;
            logged = true;
            // SDK：流中的任何错误事件都会重新生成，直到次数用完；不看是否可重试
            const { kind } = failureOf(part.error, { streaming: true });
            attemptFailure = kind;
            const willRetry = retriesStream(kind);
            const statusCode = statusCodeOf(part.error);
            logger.warn(
              { ...fields(), phase: 'stream', ok: false, statusCode, failure: kind, willRetry },
              'model.attempt',
            );
            streamFailed(part.error, kind, willRetry, statusCode);
            return part;
          },
          onClose() {
            stopTimer();
            if (logged) return undefined;
            logged = true;
            if (abortedBy()) return stopped();
            logger.info({ ...fields(), phase: 'stream', ok: true }, 'model.attempt');
            return undefined;
          },
          // 读流时抛错（如连接中途断开）SDK 不重试；中止时 fetch 也以这种方式结束
          onError(error) {
            stopTimer();
            if (logged) return undefined;
            logged = true;
            return abortedBy() ? stopped() : broken(error);
          },
          // SDK 因中止或超时不再读这个流。通常挂起的读取随后以 done 返回、由 onClose 记下；
          // 这里兜住当时没有挂起读取的情况。回复流被消费方取消不会传到这里（请求在后台照常读完）
          onCancel() {
            stopTimer();
            if (logged || !abortedBy()) return;
            logged = true;
            logAborted('stream');
          },
        },
        // 同一次 streamText 里还要重做这一步的，由 SDK 停下
        { cutOff: own?.signal, endOnError: hasNext && !own },
      );
      return { ...result, stream };
    },
  });

  // 中间件看到错误事件时，UI 流可能还没处理完失败那次的内容（中间有缓冲），甚至还没走完前一步，
  // 所以不按时间、而按步与内容段的个数定位：失败那次（及之前）在 UI 流里共有 afterStarts 个内容段，
  // 那一步里之后的第一个内容段属于新的尝试。SDK 在重试前会补发 text-end 收尾，
  // 所以插入点之前失败那次的段都已结束，reset-step 能把它们从这一步里整段去掉。
  // 失败那次一个字都没有时，这一步可能还没有 start-step 就结束了：只插提示，这时的 reset-step 会去掉做完的前一步。
  // 前提：模型流的内容段起点与 UI 流一一对应（不关 sendReasoning；见 modelStarts、uiStarts）
  const markStreamRetries = () => {
    let starts = 0;
    // UI 流里已开始的步数（start-step 段数）
    let uiSteps = 0;
    return new TransformStream<MessageChunk, MessageChunk>({
      transform(chunk, controller) {
        if (chunk.type === 'start-step') uiSteps++;
        const isStart = uiStarts.has(chunk.type);
        // 新的尝试一个内容段都没给就结束、失败或被中止时，在结束段之前插入，
        // 失败那次的半截也就不会随中止写入历史。一步结束时只插入这一步的
        const endsReply =
          chunk.type === 'finish' || chunk.type === 'error' || chunk.type === 'abort';
        const endsStep = chunk.type === 'finish-step';
        while (pendingStreamRetries[0]) {
          const { step: retryStep, afterStarts } = pendingStreamRetries[0];
          const inStep = uiSteps > retryStep;
          if (!(endsReply || (inStep && (endsStep || (isStart && afterStarts <= starts))))) break;
          const [streamNotice, ...requestNotices] = pendingStreamRetries.shift()!.notices;
          if (streamNotice) controller.enqueue(streamNotice);
          if (inStep) controller.enqueue({ type: 'reset-step' });
          for (const notice of requestNotices) controller.enqueue(notice);
        }
        if (isStart) starts++;
        controller.enqueue(chunk);
      },
    });
  };

  const restart = () => {
    requestFailures = 0;
    stepStreamRetries = 0;
    step = 0;
    stepDone = false;
    contentStarts = 0;
    pendingStreamRetries.length = 0;
  };

  const resume = (next: number) => {
    requestFailures = 0;
    stepStreamRetries = 0;
    if (next !== step) stepAttempts = 0;
    step = next;
    stepDone = false;
    pendingStreamRetries.length = 0;
  };

  const discountFailure = () => {
    requestFailures = Math.max(0, requestFailures - 1);
  };

  const recount = () => {
    requestFailures = 0;
  };

  const nextSource = () => {
    runs.next();
    requestFailures = 0;
    stepStreamRetries = 0;
  };

  return {
    middleware: forSource({}),
    forSource,
    nextSource,
    runs,
    notice,
    markStreamRetries,
    restart,
    resume,
    discountFailure,
    retrying: () => retrying,
    requestFailures: () => requestFailures,
    recount,
    answered: () => answered,
    stats,
    firstOutputAt: () => firstOutputAt,
    steps: () => steps,
    attemptHasOutput: () => attemptOutput,
    attemptFailed: () => attemptFailed,
    attemptFailure: () => attemptFailure,
  };
}

// 模型流里在 UI 流中各有一段与之对应的起点：文字、推理段的开始，工具调用参数的开始，
// 完整的工具调用（UI 流里依次是 text-start、reasoning-start、tool-input-start，
// 以及 tool-input-available 或不合规时的 tool-input-error）
const modelStarts = new Set(['text-start', 'reasoning-start', 'tool-input-start', 'tool-call']);
const uiStarts = new Set<string>([
  'text-start',
  'reasoning-start',
  'tool-input-start',
  'tool-input-available',
  'tool-input-error',
]);

/** 算作模型输出的段，与 SDK 计首段、段间超时时一致：非空的增量、完整的工具调用、文件 */
function isOutput(part: ModelStreamPart): boolean {
  switch (part.type) {
    case 'text-delta':
    case 'reasoning-delta':
    case 'tool-input-delta':
      return part.delta !== '';
    case 'tool-call':
    case 'file':
    case 'reasoning-file':
      return true;
    default:
      return false;
  }
}

/** 让 SDK 丢掉半截、重做这一步的 error 段。有几家来源时 SDK 的次数用不完，这个错误不会有人看到 */
const redoStep: ModelStreamPart = { type: 'error', error: new Error('重做这一步') };

/**
 * 旁观模型的流，交出去的是 onPart 给的那一段。读完、出错时给了一段的，以那一段收尾，不再出错。cutOff 中止时不等模型的流
 * 自己停，马上按出错算。endOnError 时交出 error 段就结束，断开后面的：对方报了错不一定关连接
 */
function observe(
  source: ModelStream,
  handlers: {
    onPart: (part: ModelStreamPart) => ModelStreamPart;
    onClose: () => ModelStreamPart | undefined;
    onError: (error: unknown) => ModelStreamPart | undefined;
    onCancel: () => void;
  },
  { cutOff, endOnError }: { cutOff: AbortSignal | undefined; endOnError: boolean },
): ModelStream {
  const reader = source.getReader();
  return new ReadableStream<ModelStreamPart>({
    async pull(controller) {
      let next;
      try {
        next = await (cutOff ? abortable(reader.read(), cutOff) : reader.read());
      } catch (error) {
        const ending = handlers.onError(error);
        if (!ending) {
          controller.error(error);
          return;
        }
        reader.cancel(error).catch(() => {});
        controller.enqueue(ending);
        controller.close();
        return;
      }
      if (next.done) {
        const ending = handlers.onClose();
        if (ending) controller.enqueue(ending);
        controller.close();
        return;
      }
      const part = handlers.onPart(next.value);
      controller.enqueue(part);
      if (endOnError && part.type === 'error') {
        reader.cancel(part.error).catch(() => {});
        controller.close();
      }
    },
    cancel(reason) {
      handlers.onCancel();
      return reader.cancel(reason);
    },
  });
}

/**
 * 第 retry 次重试之前等多久（毫秒），照搬 SDK：2 秒起，每次翻倍；服务端在响应头里写了多久、又不到 1 分钟时照它
 */
export function retryDelay(error: unknown, retry: number): number {
  const backoff = 2000 * 2 ** (retry - 1);
  const headers = APICallError.isInstance(error) ? error.responseHeaders : undefined;
  const after = headers?.['retry-after'] ?? '';
  const asked = [
    Number.parseFloat(headers?.['retry-after-ms'] ?? ''),
    Number.parseFloat(after) * 1000,
    Date.parse(after) - Date.now(),
  ].find((ms) => !Number.isNaN(ms));
  return asked !== undefined && asked >= 0 && (asked < 60_000 || asked < backoff) ? asked : backoff;
}

function describeFailure(error: unknown): object {
  if (!APICallError.isInstance(error)) {
    return { errorType: error instanceof Error ? error.name : typeof error };
  }
  return error.statusCode === undefined ? { networkError: true } : { statusCode: error.statusCode };
}

function statusCodeOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  return typeof error.statusCode === 'number' ? error.statusCode : undefined;
}
