import { APICallError, type LanguageModelMiddleware } from 'ai';
import { failureOf, withRetryRule } from './failure.js';
import type { Logger } from './logger.js';
import { errorIdSource, requestIdOf, type RequestIdSource } from './request-id.js';
import { withRequestContext, type RequestContext } from './request-log/capture.js';
import type { MessageChunk, MessageData } from './message.js';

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

/** 只有一步的几种用途：请求记录里不记第几步 */
const oneStep: ReadonlySet<RequestContext['purpose']> = new Set(['summary', 'caption', 'title']);

export type AttemptTracker = ReturnType<typeof trackAttempts>;

/**
 * 跟踪一次模型调用（回复、摘要、整理记忆、合并往事、描述图片、概括）里的每次请求：写 `model.attempt` 日志、统计两类重试、
 * 通知前端。
 * 是否会重试的判断照搬 SDK，SDK 本身没有逐次重试的回调。请求阶段的错误先照 withRetryRule 改过能不能重试，再交给 SDK。
 */
export function trackAttempts({
  logger,
  logFields,
  maxRetries,
  abortSignal,
  firstChunkMs,
  onFirstChunkTimeout,
  notify,
  request,
}: {
  logger: Logger;
  logFields: object;
  maxRetries: number;
  /** 用户的中止信号；请求被中止而它没有中止时，就是超时 */
  abortSignal?: AbortSignal;
  /** 每次请求从发出起到第一段内容的时限；到时调用 onFirstChunkTimeout */
  firstChunkMs: number;
  onFirstChunkTimeout: () => void;
  /** 请求阶段的重试提示，发生在流开始前，直接写进外层流 */
  notify: (chunk: MessageChunk) => void;
  /**
   * 每次请求带给 provider 的 fetch 的说明（请求记录用，见 withRequestContext）；不给时不带。
   * timeoutText：超时中止的那次请求的错误说明，参数是这次请求有没有输出过；unsavedImages：请求体里
   * 不留数据的图片（见 NewRequest），这次回复里会一直添，给的是同一份集合
   */
  request?: Pick<RequestContext, 'conversationId' | 'purpose' | 'replyId' | 'unsavedImages'> & {
    timeoutText: (hadOutput: boolean) => string;
  };
}): {
  middleware: LanguageModelMiddleware;
  /** 包在 UI 流上：在新一次尝试的内容之前插入流式重试的提示与 reset-step */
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
  /** 最近一次请求在请求阶段失败了，而且还会再试 */
  retrying: () => boolean;
  /** 同一步里换了内容再请求（工具图片因内容过滤换成占位），次数另算：请求阶段的重试重新计数 */
  recount: () => void;
  /** 到目前为止正常走完的请求有几次 */
  completed: () => number;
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
} {
  const stats: AttemptStats = { attempts: 0, requestRetries: 0, streamRetries: 0 };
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
  // 最近一次请求在请求阶段失败了，而且还会再试
  let retrying = false;
  // 正常走完的请求数
  let completed = 0;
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

  const middleware: LanguageModelMiddleware = {
    wrapStream: async ({ doStream, params }) => {
      if (stepDone) {
        step++;
        stepDone = false;
        stepStreamRetries = 0;
        stepAttempts = 0;
      }
      const attempt = ++stats.attempts;
      const stepAttempt = ++stepAttempts;
      steps = Math.max(steps, step + 1);
      attemptOutput = false;
      attemptFailed = false;
      retrying = false;
      const startedAt = Date.now();
      // 从哪里取这次请求的 id：响应还没到时是空的
      let idSource: RequestIdSource = {};
      const fields = () => ({
        ...logFields,
        attempt,
        step: step + 1,
        durationMs: Date.now() - startedAt,
        ...requestIdOf(idSource),
      });
      // 这次请求是怎么被中止的：用户中止，或超时（SDK 合并进 params.abortSignal 的超时、
      // 以及下面的首段计时都会中止它，而用户的信号不变）
      const abortedBy = () =>
        abortSignal?.aborted ? 'user' : params.abortSignal?.aborted ? 'timeout' : undefined;
      // 被用户中止的请求不算失败、不算重试；超时算失败，SDK 不重试
      const logAborted = (phase: 'request' | 'stream') => {
        if (abortedBy() === 'user') {
          logger.info({ ...fields(), phase, aborted: true, willRetry: false }, 'model.attempt');
        } else {
          logger.warn(
            { ...fields(), phase, ok: false, timeout: true, failure: 'timeout', willRetry: false },
            'model.attempt',
          );
        }
      };

      // SDK 的 firstChunkMs 从收到响应头才开始计时，服务端迟迟不响应时等不到超时。
      // 这里从发出请求起计时，到第一段内容为止；每次请求（含重试）重新计时，重试等待不算在内
      let firstChunkTimer: NodeJS.Timeout | undefined = setTimeout(
        onFirstChunkTimeout,
        firstChunkMs,
      );
      const clearFirstChunkTimer = () => {
        clearTimeout(firstChunkTimer);
        firstChunkTimer = undefined;
      };

      // 这次请求有没有输出过；超时中止时据此说明是哪种超时
      let hadOutput = false;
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
          if (by === 'timeout') return { outcome: 'failed', error: request.timeoutText(hadOutput) };
          return undefined;
        },
      };

      let result;
      try {
        result = context ? await withRequestContext(context, doStream) : await doStream();
      } catch (caught) {
        clearFirstChunkTimer();
        attemptFailed = true;
        idSource = errorIdSource(caught);
        if (abortedBy()) {
          logAborted('request');
          throw caught;
        }
        const error = withRetryRule(caught);
        requestFailures++;
        // SDK：APICallError 且可重试，且本次调用的失败次数未超过 maxRetries
        const willRetry =
          APICallError.isInstance(error) && error.isRetryable && requestFailures <= maxRetries;
        logger.warn(
          {
            ...fields(),
            phase: 'request',
            ok: false,
            ...describeFailure(error),
            failure: failureOf(error).kind,
            willRetry,
          },
          'model.attempt',
        );
        retrying = willRetry;
        if (willRetry) {
          stats.requestRetries++;
          const statusCode = APICallError.isInstance(error) ? error.statusCode : undefined;
          const notice = retryNotice({
            phase: 'request',
            attempt: requestFailures,
            maxRetries,
            statusCode,
          });
          const pending = pendingStreamRetries.at(-1);
          if (pending) pending.notices.push(notice);
          else notify(notice);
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
      const stream = observe(result.stream, {
        onPart(part) {
          if (part.type === 'response-metadata') idSource.id = part.id;
          const visible = !(withholdsTools && part.type.startsWith('tool-'));
          if (visible && part.type.startsWith('tool-')) buffering = true;
          if (visible && modelStarts.has(part.type)) {
            if (buffering) held++;
            else contentStarts++;
          }
          if (visible && isOutput(part)) {
            clearFirstChunkTimer();
            attemptOutput = true;
            hadOutput = true;
            firstOutputAt ??= Date.now();
          }
          if (part.type === 'finish' && !failed) {
            contentStarts += held;
            held = 0;
            stepDone = true;
            completed++;
          }
          if (part.type === 'error') {
            clearFirstChunkTimer();
            failed = true;
            attemptFailed = true;
          }
          if (part.type !== 'error' || logged) return;
          logged = true;
          // SDK：流中的任何错误事件都会重新生成，直到次数用完；不看是否可重试
          const willRetry = stepStreamRetries < maxRetries;
          const statusCode = statusCodeOf(part.error);
          logger.warn(
            {
              ...fields(),
              phase: 'stream',
              ok: false,
              statusCode,
              failure: failureOf(part.error, { streaming: true }).kind,
              willRetry,
            },
            'model.attempt',
          );
          if (willRetry) {
            stats.streamRetries++;
            stepStreamRetries++;
            pendingStreamRetries.push({
              notices: [
                retryNotice({
                  phase: 'stream',
                  attempt: stepStreamRetries,
                  maxRetries,
                  statusCode,
                }),
              ],
              step,
              afterStarts: contentStarts,
            });
          }
        },
        onClose() {
          clearFirstChunkTimer();
          if (logged) return;
          logged = true;
          if (abortedBy()) logAborted('stream');
          else logger.info({ ...fields(), phase: 'stream', ok: true }, 'model.attempt');
        },
        // 读流时抛错（如连接中途断开）SDK 不重试；中止时 fetch 也以这种方式结束
        onError(error) {
          clearFirstChunkTimer();
          if (logged) return;
          logged = true;
          if (abortedBy()) return logAborted('stream');
          logger.warn(
            {
              ...fields(),
              phase: 'stream',
              ok: false,
              ...describeFailure(error),
              failure: failureOf(error, { streaming: true }).kind,
              willRetry: false,
            },
            'model.attempt',
          );
        },
        // SDK 因中止或超时不再读这个流。通常挂起的读取随后以 done 返回、由 onClose 记下；
        // 这里兜住当时没有挂起读取的情况。回复流被消费方取消不会传到这里（请求在后台照常读完）
        onCancel() {
          clearFirstChunkTimer();
          if (logged || !abortedBy()) return;
          logged = true;
          logAborted('stream');
        },
      });
      return { ...result, stream };
    },
  };

  // 中间件看到错误事件时，UI 流可能还没处理完失败那次的内容（中间有缓冲），甚至还没走完前一步，
  // 所以不按时间、而按步与内容段的个数定位：失败那次（及之前）在 UI 流里共有 afterStarts 个内容段，
  // 那一步里之后的第一个内容段属于新的尝试。SDK 在重试前会补发 text-end 收尾，
  // 所以插入点之前失败那次的段都已结束，reset-step 能把它们从这一步里整段去掉。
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
          controller.enqueue(streamNotice!);
          controller.enqueue({ type: 'reset-step' });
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

  return {
    middleware,
    markStreamRetries,
    restart,
    resume,
    discountFailure,
    retrying: () => retrying,
    recount,
    completed: () => completed,
    stats,
    firstOutputAt: () => firstOutputAt,
    steps: () => steps,
    attemptHasOutput: () => attemptOutput,
    attemptFailed: () => attemptFailed,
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

function observe(
  source: ModelStream,
  handlers: {
    onPart: (part: ModelStreamPart) => void;
    onClose: () => void;
    onError: (error: unknown) => void;
    onCancel: () => void;
  },
): ModelStream {
  const reader = source.getReader();
  return new ReadableStream<ModelStreamPart>({
    async pull(controller) {
      let next;
      try {
        next = await reader.read();
      } catch (error) {
        handlers.onError(error);
        controller.error(error);
        return;
      }
      if (next.done) {
        handlers.onClose();
        controller.close();
        return;
      }
      handlers.onPart(next.value);
      controller.enqueue(next.value);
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
