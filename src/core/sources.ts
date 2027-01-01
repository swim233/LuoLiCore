import { setTimeout as sleep } from 'node:timers/promises';
import {
  APICallError,
  RetryError,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from 'ai';
import { retryDelay, type AttemptTracker } from './attempts.js';
import { summarizeError } from './errors.js';
import {
  ContextLimitError,
  failureOf,
  isContentFilter,
  isSourceDown,
  streamError,
  switchText,
  type FailureKind,
  type SourceFailure,
  type SwitchReason,
} from './failure.js';
import { fileRefsMiddleware, type FileUploads } from './file-refs.js';
import type { Logger } from './logger.js';
import type { MessageChunk } from './message.js';
import type { RequestImages } from './request-images.js';
import { createRequestMeter, type RequestSize } from './request-size.js';

// 一次模型调用能用几家模型来源：这一家失败了换下一家，已经做完的步和工具不重来。描述图片、概括只有一步，不用下面这一层，
// 换家做在它们外面（见 ask-once.ts）。
//
// 做在包着模型的中间件里：SDK 的每次请求（每一步、两类重试）都经过它，做完的步留在 SDK 那边，换家只是下一次请求发给谁。
// - 请求阶段的失败，SDK 看不到：前面几家的重试在这里做，不再试了就发给下一家；
// - 开始返回以后的失败，半截已经交出去了，只有 SDK 能作废它：给它一个 error 段，它丢掉半截、重做这一步，再来请求时发给下一家。
// 名单里的最后一家没有下一家可换，照只有一家时的规矩，请求阶段的重试由 SDK 做；后面的都超过了上下文上限的也是最后一家。只有
// 一家时超时中止整次，有几家时最后一家超时也只断开那一次请求：图换成占位以后还可能从前面的一家重新来。
//
// 同一个来源在名单里可能不止一项（用途另选了它的别的模型）。它整个用不了时（见 failure.ts 的 isSourceDown），后面它的那几项这一次
// 里都跳过，像没有一样：不写原因，也不占行，换掉图从前面重新来也不恢复。
//
// 后面只剩暂停着的来源时，先看是不是图的缘故（见 request-images.ts）：能换掉图再试的，在没暂停的几家里试完，仍都失败才去试暂停着
// 的。暂停着的多半是连不上的，等它失败要很久。连着拒收这个会话的（见 refusals.ts）排在没事的后面、暂停着的前面，试它之前同样先看图。

type WrapStream = NonNullable<LanguageModelMiddleware['wrapStream']>;
type CallParams = Parameters<WrapStream>[0]['params'];

export type Model = Exclude<LanguageModel, string>;

/**
 * 拿 session id 换出一次模型调用要附加的请求头（和模型对象自带的请求头一起发）；给出 undefined 时不附加。
 * 回复、摘要、整理记忆各在拿到所用的那一段时定下 session id，这一次的每一步、每次重试（含拒收图片后重发的那次）都用它：
 * 回复用读历史时的当前段，摘要、整理记忆用被总结的那一段（它们沿用那一段的前缀）。每一家一次调用只换一次。
 * 核心不认识请求头的名称和开关，由调用方定（如核心服务按设置给 X-Session-Id 或不给）
 */
export type SessionHeaders = (sessionId: string) => Readonly<Record<string, string>> | undefined;

/** 一次模型调用能用的一家来源 */
export type ModelSource = {
  /** 进日志 */
  id: string;
  /** 只用来写换来源的提示和失败的原因（见 displayNames），不进日志 */
  name: string;
  /** 不接受字符串形式的模型 id：`wrapLanguageModel` 需要模型实例 */
  model: Model;
  sessionHeaders?: SessionHeaders | undefined;
  fileUploads?: FileUploads | undefined;
  /** 这个模型支不支持图片，不给时算支持。不支持的，发给它的请求里图都换成描述（见 request-images.ts） */
  images?: boolean;
  /** 上下文上限（token），没有就是不限。请求大约多大超过它时跳过这一家；都超过时照发给最前面的 */
  contextLimit?: number;
  /** 不久前失败过，暂停着，所以排在后面。给名单的一方定，核心只看它决定要不要先处理图 */
  paused?: boolean;
  /** 设置里的先后（暂停着的没有挪到后面时它是第几家）。不给时照它在名单里的位置 */
  order?: number;
};

/** 排好的名单：一次调用开始时定下，从头到尾用它 */
export type SourceList = {
  sources: readonly [ModelSource, ...ModelSource[]];
  /** 连着拒收这个会话、因此排在后面的几家（id），由核心自己排（见 refusals.ts）；没有时不给 */
  deferred?: ReadonlySet<string>;
  /** 离开了这一家，或者最后一家也失败了（被中止、碰到整次的时限不算）。statusCode 是出错的状态码，没有时不给 */
  onFailed?: (source: ModelSource, kind: FailureKind, statusCode?: number) => void;
  /** 这一家有一次请求正常走完 */
  onSucceeded?: (source: ModelSource) => void;
};

/** 用哪几家：给了 sources 时用它，另外三样不看；不给时只有 model 这一家，没有 id 和名称 */
export type ModelChoice = {
  model: Model;
  sessionHeaders?: SessionHeaders;
  /**
   * 通过 Files API 发送图片（见 file-refs.ts）：给了时回复、摘要、整理记忆的请求里以原图发出的图先上传，请求里只引用
   * 文件 id。和模型对象是同一个账号的。不给时照发图片的数据，请求和没有这一项时逐字节相同
   */
  fileUploads?: FileUploads;
  sources?: SourceList;
};

export const sourcesOf = ({
  sources,
  model,
  sessionHeaders,
  fileUploads,
}: ModelChoice): SourceList =>
  sources ?? { sources: [{ id: '', name: '', model, sessionHeaders, fileUploads }] };

/** 名单里第一家的模型 id：一次调用的日志里写它 */
export const firstModelId = (choice: ModelChoice): string =>
  sourcesOf(choice).sources[0].model.modelId;

/** 日志里写明是哪一家的哪个模型；只有 model 的那一家没有 id，不写 */
export const sourceFields = ({ id, model }: ModelSource): object =>
  id === '' ? {} : { sourceId: id, modelId: model.modelId };

/** 换了来源的那一行日志 */
export function logSwitch(
  { logger, logFields }: { logger: Logger; logFields: object },
  from: ModelSource,
  to: ModelSource,
  failure: SwitchReason,
): void {
  logger.warn(
    {
      ...logFields,
      from: from.id,
      fromModel: from.model.modelId,
      to: to.id,
      toModel: to.model.modelId,
      failure,
    },
    'model.switch',
  );
}

/** 给人看的各家的名称：同一个来源在名单里不止一次的带上模型，写成「主网关 · demo-mini」 */
const displayNames = (sources: readonly ModelSource[]): string[] =>
  sources.map(({ id, name, model }) =>
    sources.filter((source) => source.id === id).length > 1 ? `${name} · ${model.modelId}` : name,
  );

/** 一次模型调用里换来源的那一层，从名单的第一家用起 */
export function switchSources({
  list: { sources, deferred, onFailed, onSucceeded },
  tracker,
  images,
  ignoreContextLimits = false,
  onUse,
  logger,
  logFields,
}: {
  list: SourceList;
  tracker: Pick<
    AttemptTracker,
    | 'forSource'
    | 'notice'
    | 'retrying'
    | 'requestFailures'
    | 'nextSource'
    | 'runs'
    | 'discountFailure'
    | 'recount'
  >;
  /** 请求里的图发给每一家之前怎么改、什么时候换成占位 */
  images: Pick<RequestImages, 'prepare' | 'accepted' | 'failed' | 'replace'>;
  /** 不比上下文上限 */
  ignoreContextLimits?: boolean;
  /** 换了一家，或者又从前面的一家用起 */
  onUse: () => void;
  logger: Logger;
  logFields: object;
}) {
  const several = sources.length > 1;
  const names = displayNames(sources);
  /** 排在第几等：没事的、连着拒收的、暂停着的 */
  const rankOf = ({ id, paused }: ModelSource) => (paused ? 2 : deferred?.has(id) ? 1 : 0);
  // 有一家填了上限、又有别家可换时才估
  const meter =
    several &&
    !ignoreContextLimits &&
    sources.some(({ contextLimit }) => contextLimit !== undefined)
      ? createRequestMeter()
      : undefined;
  let index = 0;
  // 要发的这一步的请求大约多少 token，不知道时当作没超过
  let size: number | undefined;
  // 这一轮前面的步可能是别家写的：这次调用里换过；或者有排到后面的，上一次没做完的回复可能是它做的，这次一上来就跳过了它
  let othersWrote = sources.some((source) => rankOf(source) > 0);
  // 此刻这一家前面的各家，照先后：离开了的、超过上限跳过的。at 是名单里的第几家
  let passed: Array<SourceFailure & { at: number; reason: SwitchReason }> = [];
  // 名单里的第几家这一次里跳过：和前面整个用不了的那一家是同一个来源
  const dropped = new Set<number>();
  // 最后一家也失败了，不再试了：它是哪一种失败
  let lastFailed: FailureKind | undefined;
  // 最后一家在流里报错、不再试了。有几家时 SDK 的次数用不完，它还会来请求，把这个错误交还给它
  let ended: { error: unknown } | undefined;
  // 有几家时每次请求（连同上传图片、等着重试）各用一个：到时只断开它，不中止整次
  let cutOff = new AbortController();
  // 有请求发出去了、还没走完，等着重试也算；执行工具的时候没有
  let requesting = false;
  // 这一家的时限到了（见 expire），还没有换。blamed 是不是它慢：到时那一刻在执行工具的不算
  let overdue: { error: DOMException; blamed: boolean } | undefined;
  // 最近一次请求，图还没有改过
  let sent: CallParams | undefined;
  let sessionId: string | undefined;
  const headers = new Map<ModelSource, Readonly<Record<string, string>> | undefined>();

  const fits = ({ contextLimit }: ModelSource) =>
    contextLimit === undefined || size === undefined || size <= contextLimit;
  /** 换的话换到哪一家：后面第一个没有跳过、没有超过上限的。没有时这一家就是最后一家 */
  const nextIndex = (): number | undefined => {
    const next = sources.findIndex((source, at) => at > index && !dropped.has(at) && fits(source));
    return next === -1 ? undefined : next;
  };
  /** 从第 from 家起、到第 to 家之前，都没有请求：来源用不了的不写，别的是因为超过上限 */
  const skipped = (from: number, to: number) =>
    names.flatMap((name, at) =>
      at < from || at >= to || dropped.has(at)
        ? []
        : [{ at, name, error: new ContextLimitError(), reason: 'context-limit' as const }],
    );

  /** 此刻这一家失败了、不再试了：告诉外面，也记进模型调用表 */
  const blame = (kind: FailureKind, error: unknown) => {
    tracker.runs.failed(kind);
    onFailed?.(sources[index]!, kind, failureOf(error).statusCode);
  };

  const failLast = (kind: FailureKind, error: unknown, blamed = true) => {
    lastFailed = kind;
    requesting = false;
    if (blamed) blame(kind, error);
  };

  /** 不再用这一家，换到第 to 家。返回给人看的提示 */
  function moveTo(to: number, reason: SwitchReason, error: unknown): MessageChunk {
    const from = index;
    index = to;
    othersWrote = true;
    requesting = false;
    overdue = undefined;
    passed.push({ at: from, name: names[from]!, error, reason }, ...skipped(from + 1, to));
    tracker.nextSource();
    // 因为超过上限的，写明上限和估出来的大小
    const exceeded =
      reason === 'context-limit'
        ? { contextLimit: sources[from]!.contextLimit, estimatedTokens: Math.round(size!) }
        : {};
    logSwitch(
      { logger, logFields: { ...logFields, ...exceeded } },
      sources[from]!,
      sources[to]!,
      reason,
    );
    onUse();
    return {
      type: 'data-switch',
      data: { text: switchText(reason, names[from]!, names[to]!, error) },
      transient: true,
    };
  }

  /** 从第 from 家重新来一遍，重试次数重新算。排在它前面的不再试，失败的原因留着 */
  function restartAt(from: number): void {
    lastFailed = undefined;
    if (!several) return;
    index = from;
    passed = passed.filter(({ at }) => at < from);
    ended = undefined;
    overdue = undefined;
    tracker.nextSource();
    onUse();
  }

  /** 有图可换的换掉，从最早拒收了它们的那一家重新来，跳过的不算；没有时什么都不做，为 false */
  function replaceImages(error: unknown): boolean {
    const from = images.replace(error, (at) => !dropped.has(at));
    if (from === undefined) return false;
    restartAt(from);
    return true;
  }

  /** 几家都失败了：换掉图再试。没有图可换时为 false，这次调用就此失败 */
  function retryWithoutImages(error: unknown): boolean {
    if (!replaceImages(error)) return false;
    if (!several) {
      // 被内容过滤拒绝的，SDK 的次数已经用完，另算；直接拒收的 SDK 没有看到，不算
      if (isContentFilter(error)) tracker.recount();
      else tracker.discountFailure();
    }
    return true;
  }

  /**
   * 这一家失败了、不再试了：后面还有别家时换过去，返回要给人看的提示；后面只剩因为暂停、拒收排到后面的，又有图可换时，换掉图从
   * 前面重新来，没有提示。没有别家时为 undefined。blamed 为 false 时不算它失败
   */
  function leave(error: unknown, kind: FailureKind, blamed = true): MessageChunk[] | undefined {
    const { statusCode } = failureOf(error);
    if (isSourceDown({ kind, statusCode })) {
      const { id } = sources[index]!;
      sources.forEach((source, at) => {
        if (at > index && source.id === id) dropped.add(at);
      });
    }
    const to = nextIndex();
    if (to === undefined) return undefined;
    if (blamed) blame(kind, error);
    if (rankOf(sources[to]!) > rankOf(sources[index]!) && replaceImages(error)) return [];
    return [moveTo(to, kind, error)];
  }

  // 每一家各一份：它的 Files API（文件 id 按账号记，失效的 400 在这里接住、用数据重发，不算失败）、跟踪它的请求的中间件
  const models = sources.map((source) => {
    const middleware: LanguageModelMiddleware[] = [];
    if (source.fileUploads) {
      middleware.push(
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
              'reply.file_refs_expired',
            );
          },
        }),
      );
    }
    middleware.push(
      tracker.forSource({
        ...(several ? { hasNext: () => nextIndex() !== undefined, cutOff: () => cutOff } : {}),
        id: source.id,
        logFields: sourceFields(source),
        onStreamFailed(raw, kind) {
          const error = streamError(raw);
          images.failed(error);
          const notices = leave(error, kind);
          if (notices) return notices;
          failLast(kind, error);
          if (!several) return undefined;
          if (retryWithoutImages(error)) return [];
          ended = { error };
          return undefined;
        },
        onSucceeded(usage, filtered) {
          // 这次请求走完了，之后到时不再断开它
          cutOff = new AbortController();
          requesting = false;
          // 以内容过滤结束的，说不准它收没收下图
          if (!filtered) images.accepted();
          meter?.measured(sent!, usage);
          onSucceeded?.(source);
        },
      }),
    );
    return wrapLanguageModel({ model: source.model, middleware });
  });

  /** 发给此刻这一家的请求：加上它的会话请求头，图照它改；前面的步可能是别家写的，补上空的思考。只改这一次请求的副本，都不用改时原样 */
  async function paramsFor(params: CallParams): Promise<CallParams> {
    const source = sources[index]!;
    if (sessionId !== undefined && !headers.has(source)) {
      headers.set(source, source.sessionHeaders?.(sessionId));
    }
    const added = headers.get(source);
    const prompt = await images.prepare(params.prompt, index);
    if (!added && !othersWrote && prompt === params.prompt) return params;
    return {
      ...params,
      // 名称先转成小写，SDK 自己给的也是：大小写不同的同名两项不会都发出去
      ...(added
        ? {
            headers: {
              ...Object.fromEntries(
                Object.entries(added).map(([name, value]) => [name.toLowerCase(), value]),
              ),
              ...params.headers,
            },
          }
        : {}),
      prompt: othersWrote ? withEmptyReasoning(prompt) : prompt,
    };
  }

  return {
    /** 请求发给此刻用的那一家，失败时照上面说的换 */
    middleware: {
      wrapStream: async ({ params }) => {
        if (ended) throw ended.error;
        size = meter?.estimate(params.prompt);
        // 换成占位以后重新算过次数，SDK 的次数对不上了：在这一步里都由这里重试
        let retriesHere = false;
        for (;;) {
          if (overdue) {
            const { error, blamed } = overdue;
            const notices = leave(error, 'timeout', blamed);
            if (!notices) {
              failLast('timeout', error, blamed);
              throw error;
            }
            notices.forEach(tracker.notice);
          }
          const fitting = nextIndex();
          if (!fits(sources[index]!) && fitting !== undefined) {
            tracker.notice(moveTo(fitting, 'context-limit', new ContextLimitError()));
          }
          let attempt = params;
          if (several) {
            cutOff = new AbortController();
            const signals = [...(params.abortSignal ? [params.abortSignal] : []), cutOff.signal];
            attempt = { ...params, abortSignal: AbortSignal.any(signals) };
          }
          sent = params;
          requesting = true;
          try {
            return await models[index]!.doStream(await paramsFor(attempt));
          } catch (error) {
            if (params.abortSignal?.aborted) throw error;
            const { kind } = failureOf(error);
            if (kind !== 'timeout' && tracker.retrying()) {
              if (!retriesHere && nextIndex() === undefined) throw error;
              const wait = retryDelay(error, tracker.requestFailures());
              try {
                await sleep(wait, undefined, { signal: attempt.abortSignal });
              } catch (aborted) {
                if (params.abortSignal?.aborted) throw aborted;
              }
              continue;
            }
            images.failed(error);
            const hadNext = nextIndex() !== undefined;
            const notices = leave(error, kind);
            if (notices) {
              notices.forEach(tracker.notice);
              continue;
            }
            // 失败了才知道后面的也用不了：次数已经在这里试满，不能让 SDK 再试
            retriesHere ||= hadNext;
            failLast(kind, error);
            if (!retryWithoutImages(error)) {
              throw several && retriesHere ? triedEnough(error) : error;
            }
            retriesHere ||= several || isContentFilter(error);
          }
        }
      },
    } satisfies LanguageModelMiddleware,
    /**
     * 另起一次 streamText 之前调用。session 是这次调用所属的那一段的 session id，不给时不附加会话请求头；firstSize 是第一次
     * 请求大约多大，不知道、或者接着上一次 streamText 往下问时不给
     */
    begin(session: string | undefined, firstSize?: RequestSize) {
      sessionId = session;
      ended = undefined;
      lastFailed = undefined;
      meter?.begin(firstSize);
    },
    /**
     * 这一家的时限到了，按超时算，说明是 text：断开正在发的请求、不再等重试，换下一家；没有在请求时，下一次请求发给下一家。
     * 已经是最后一家时为 false，由调用方中止整次。到时那一刻没有在请求的（在执行工具），不算它失败
     */
    expire(text: string): boolean {
      if (nextIndex() === undefined) {
        if (requesting) failLast('timeout', undefined);
        return false;
      }
      overdue = { error: new DOMException(text, 'TimeoutError'), blamed: requesting };
      cutOff.abort(overdue.error);
      return true;
    },
    /** 当作另起一次：从名单的第一家重新来，重试次数重新算，跳过的也恢复 */
    fromFirst() {
      dropped.clear();
      restartAt(0);
    },
    /** 只有一家时，它等模型输出超时，整次跟着中止 */
    timedOut: () => failLast('timeout', undefined),
    /** 要不要先估出第一次请求大约多大（见 begin） */
    measures: meter !== undefined,
    /** 此刻用的模型的 id */
    modelId: () => sources[index]!.model.modelId,
    /** 此刻用的那一家；调用结束以后是最后用的 */
    current: (): ModelSource => sources[index]!,
    /** 因为内容过滤离开了的各家，和因为它失败的最后一家。换掉图以后又重新试的不算：拒的是图 */
    refusedBy: (): ModelSource[] => [
      ...passed.flatMap(({ at, reason }) => (reason === 'content-filter' ? [sources[at]!] : [])),
      ...(lastFailed === 'content-filter' ? [sources[index]!] : []),
    ],
    /**
     * 这次调用以 error 失败：几家都失败了时，这一遍里各家的原因，照试的先后；error 是最后试的那一家的，它后面的都是跳过的。
     * 只有一家（别的都是同一个来源，跳过了的也算）、最后一家没有失败（error 是别处出的，如读写库）时是空的
     */
    failures(error: unknown): readonly SourceFailure[] {
      if (!lastFailed) return [];
      const all = [
        ...passed,
        { name: names[index]!, error },
        ...skipped(index + 1, sources.length),
      ];
      return all.length > 1 ? all.map(({ name, error: why }) => ({ name, error: why })) : [];
    },
  };
}

/** 在这里已经试满了次数的错误：SDK 照错误上的 isRetryable 重试，包一层它就不再试 */
const triedEnough = (error: unknown): unknown =>
  APICallError.isInstance(error) && error.isRetryable
    ? new RetryError({ message: error.message, reason: 'maxRetriesExceeded', errors: [error] })
    : error;

/**
 * 前面的步可能是别家写的时，这一轮里（最后一条用户消息后面）调了工具又没有思考的助手消息，补一个空的 reasoning_content。有的模型服务
 * 要求这一轮的工具调用都带着思考，没有就回 400，而前一家不一定每步都给思考。空的思考部件 SDK 会丢掉，所以写在 provider 的
 * 选项里，发出去是 `"reasoning_content":""`
 */
function withEmptyReasoning(prompt: CallParams['prompt']): CallParams['prompt'] {
  const lastUser = prompt.findLastIndex((message) => message.role === 'user');
  return prompt.map((message, at) => {
    if (at < lastUser || message.role !== 'assistant') return message;
    const { content, providerOptions } = message;
    if (!content.some((part) => part.type === 'tool-call')) return message;
    if (content.some((part) => part.type === 'reasoning' && part.text !== '')) return message;
    return {
      ...message,
      providerOptions: {
        ...providerOptions,
        openaiCompatible: { ...providerOptions?.openaiCompatible, reasoning_content: '' },
      },
    };
  });
}
