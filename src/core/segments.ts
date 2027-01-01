import type { ContextHistory, ContextReader } from './dismissed.js';
import { summarizeError } from './errors.js';
import { failureOf } from './failure.js';
import type { Logger } from './logger.js';
import type { Author, Message, Usage } from './message.js';
import { formatTime, type SummaryScope } from './prompt.js';
import type { Refusals } from './refusals.js';
import type { ConversationStore, StoredMessage, StoredSegment } from './storage/types.js';

export type SegmentOptions = {
  /** 会话空闲多久后切段（毫秒），默认 240 分钟 */
  idleMs?: number;
  /** 一次回复的输入 token 超过它时压缩，默认 300000 */
  compressTokens?: number;
  /** 压缩时原样保留的最近消息条数，默认 20 */
  keepMessages?: number;
  /** 摘要的字数上限，默认 1500 */
  summaryMaxChars?: number;
  /** 有几家模型来源时，排在第一的那家当前模型的上下文上限；没有填、只有一家时不给。见 compressThreshold */
  contextLimit?: ContextLimit;
};

/** 一个模型的上下文上限（token），和它是哪个来源的哪个模型 */
export type ContextLimit = { tokens: number; sourceId: string; modelId: string };

/** 用的时候的分段设置：contextLimit 以外都有值 */
export type SegmentSettings = Required<Omit<SegmentOptions, 'contextLimit'>> &
  Pick<SegmentOptions, 'contextLimit'>;

/** 为什么摘要：空闲切段、两种自动压缩（上下文太长、连着被拒收）、有人手动压缩 */
type SummaryReason = 'idle' | 'compress' | 'content-filter' | 'manual';

/**
 * 一次整理记忆（ADR-0026）改了几条：前后各取一次这个会话的记忆，按编号比。新的是新增，没了的是删除，
 * 还在但内容或改动的时间变了的是更新
 */
export type MemoryChanges = { added: number; updated: number; deleted: number };

/**
 * 生成摘要：沿用这一段的前缀（system 与 history），末尾追加摘要指令。
 * 指令按 scope 与 maxChars 填好，与 system 用同一次读到的提示词。
 * 写摘要之前可能先整理一次记忆（ADR-0026）：做了、成功结束时结果里有 memory（改了几条）。
 * 摘要、整理记忆的请求都带这一段（segment）的 session id。excluded 是这一次不用的来源（id）
 */
export type Summarize = (request: {
  reason: SummaryReason;
  segment: StoredSegment;
  history: ContextHistory;
  scope: SummaryScope;
  maxChars: number;
  excluded?: readonly string[];
  abortSignal: AbortSignal;
  /**
   * 摘要取好这次用的设置时调用一次（在第一个 await 之前），给出这次摘要的日志字段（模型 id）：
   * 之后的 summary.* 日志带上它们，和模型调用表里记的模型一致
   */
  started: (fields: object) => void;
}) => Promise<{
  text: string;
  finishReason: string;
  usage?: Usage;
  stats: object;
  memory?: MemoryChanges;
}>;

export type CompactOptions = {
  /** 谁执行的：显示名，平台有不变的 id 时连同 id；记在新的一段上 */
  by: Author;
  /** 中止这次压缩：不切段，结果是 aborted */
  abortSignal?: AbortSignal;
};

export type ClearOptions = {
  /** 谁执行的：显示名，平台有不变的 id 时连同 id；记在清空的段上 */
  by: Author;
};

export type DismissOptions = {
  /** 要移除的那条在平台上的 id：消息自己的，相册里哪一条的都行，助手的回复发出的哪一条的都行（见 platformIdsOf） */
  platformMessageId: string;
  /** 谁执行的：显示名，平台有不变的 id 时连同 id；记在那条消息上 */
  by: Author;
};

export type DismissDeletedOptions = {
  /** 看哪几条消息（核心的消息 id） */
  messageIds: readonly string[];
  /** 谁执行的，同 DismissOptions */
  by: Author;
};

/**
 * 移出上下文的结果。
 * - dismissed：移除了；kind 是一条用户消息、整个相册、助手的一整条回复；
 * - already-dismissed：以前就移除过（不管在哪一段）；
 * - not-in-context：不在当前段里，不处理；summary 是当前段带不带摘要（它的内容可能已经写在里面）；
 * - not-found：会话里没有这一条
 */
export type DismissOutcome =
  | { result: 'dismissed'; kind: 'message' | 'album' | 'reply' }
  | { result: 'already-dismissed' }
  | { result: 'not-in-context'; summary: boolean }
  | { result: 'not-found' };

/**
 * 手动压缩的结果。compacted：新开了一段，带着新摘要；nothing-to-compact：当前段还没有消息，
 * 什么都没做；aborted：被中止（调用方的信号、会话关闭、或被清空接手），不切段
 */
export type CompactResult = 'compacted' | 'nothing-to-compact' | 'aborted';

/**
 * 清空的结果。cleared：之后的回复看不到之前的原文与摘要；already-empty：当前段本来就没有消息
 * 也没有摘要（新会话、刚清空过），什么都没做
 */
export type ClearResult = 'cleared' | 'already-empty';

/**
 * 上下文的大小（token）。before：之前的实际大小，即这一段界线之前最近一条带 contextTokens 的助手消息的值
 * （那次回复最后一步的输入，自动压缩拿去和阈值比的那个数）；after：估算的下一次回复第一步的输入，按字数
 * 比例算（见 context-size.ts）
 */
export type ContextSize = { before: number; after: number };

/**
 * Conversation.compact 的结果。compacted 时另有：
 * - messages：并进这次摘要的消息条数（这一段到界线为止的全部消息，人说的、助手回的、事件都算，移除了的不算）；
 * - summaryTokens：摘要的 token（摘要请求的输出，服务端报了思考时减去思考），没报输出时没有；
 * - context：压缩前和压缩后（估算）的大小（见 ContextSize），这一段没有带 contextTokens 的助手消息、
 *   估算出错时没有；
 * - threshold：自动压缩的阈值（照调用那一刻的设置，见 compressThreshold），取不到设置时没有；
 * - memory：写摘要之前那次整理记忆（ADR-0026）新增、更新、删除了几条，整理做了、成功结束时才有（三项都是 0
 *   也给）
 */
export type CompactOutcome =
  | {
      result: 'compacted';
      messages: number;
      summaryTokens?: number;
      context?: ContextSize;
      threshold?: number;
      memory?: MemoryChanges;
    }
  | { result: 'nothing-to-compact' | 'aborted' };

/**
 * Conversation.clear 的结果。cleared 时另有：
 * - messages：被清掉的消息条数（这一段到界线为止的消息，移除了的不算；只有摘要、没有消息的那一段被改写时是 0）；
 * - context：清空前和清空后（估算）的大小，同 CompactOutcome；
 * - threshold：同 CompactOutcome
 */
export type ClearOutcome =
  | { result: 'cleared'; messages: number; context?: ContextSize; threshold?: number }
  | { result: 'already-empty' };

/**
 * 手动压缩在切段器里的结果；会话据此补上条数、上下文的大小（CompactOutcome）。compacted 带被压缩的那一段
 * （压缩之前的样子）、并进摘要的消息（这一段到界线为止的）、摘要请求的用量和整理记忆改了几条（见 Summarize）
 */
export type SegmenterCompact =
  | {
      result: 'compacted';
      segment: StoredSegment;
      history: ContextHistory;
      usage?: Usage;
      memory?: MemoryChanges;
    }
  | { result: 'nothing-to-compact' | 'aborted' };

/**
 * 清空在切段器里的结果；会话据此补上条数、上下文的大小（ClearOutcome）。cleared 带被清空的那一段（清空
 * 之前的样子）和被清掉的消息（这一段到界线为止的；改写空段时一条都没有）
 */
export type SegmenterClear =
  | { result: 'cleared'; segment: StoredSegment; history: ContextHistory }
  | { result: 'already-empty' };

/**
 * 会话正忙，压缩、清空、移除不能进行，什么都没改：replying 是回复进行中，compacting 是另一次手动压缩
 * 还没结束。等它们结束再调用（排队是调用方的事）
 */
export class ConversationBusyError extends Error {
  constructor(readonly reason: 'replying' | 'compacting') {
    super(reason === 'replying' ? '回复进行中，不能改动上下文' : '上一次压缩尚未完成');
    this.name = 'ConversationBusyError';
  }
}

/** 等 promise 兑现（返回 true）；signal 已经中止或先中止时马上返回 false */
function unlessAborted(
  promise: Promise<unknown>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (!signal) return promise.then(() => true);
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    });
  });
}

/** 会话关闭之后调用清空、移除 */
function closedError(action: '清空上下文' | '移除消息'): Error {
  return new Error(`会话已关闭，不能${action}`);
}

/** 移除的标记 */
function dismissMark(by: Author): { at: string; by: Author } {
  return {
    at: new Date().toISOString(),
    by: { ...(by.id === undefined ? {} : { id: by.id }), name: by.name },
  };
}

const limitFields = ({ tokens, sourceId, modelId }: ContextLimit) => ({
  contextLimit: tokens,
  limitSourceId: sourceId,
  limitModelId: modelId,
});

/** 移除的是哪一种（见 DismissOutcome） */
function dismissedKind({ role, metadata }: Message): 'message' | 'album' | 'reply' {
  if (role === 'assistant') return 'reply';
  return metadata?.albumImages || (metadata?.albumMessageIds?.length ?? 0) > 1
    ? 'album'
    : 'message';
}

/** 自动压缩的阈值。limit 是它来自哪个上限，来自设置（compressTokens）时没有 */
type Threshold = { tokens: number; limit?: ContextLimit };

/**
 * 自动压缩照哪个数：第一家的上限比设置里的阈值小时照上限，不然一直超过它、一直用后面的来源（用户定的）。这一段已经有
 * 回复、每一次的输入都超过上限时不照：压缩也降不到它以内（接口报的上限可能不对），会每次回复都压缩。压缩时原样留下的回复
 * 不算，它们的输入是上一段的。inputs 是这一段的历史里的（见 ContextHistory），不给时当作还没有回复过
 */
export function compressThreshold(
  { compressTokens, contextLimit: limit }: SegmentSettings,
  segment?: StoredSegment,
  inputs: ContextHistory['inputs'] = [],
): Threshold {
  if (!limit || limit.tokens >= compressTokens) return { tokens: compressTokens };
  const own = inputs.filter(({ createdAt }) => segment && createdAt > segment.createdAt);
  if (own.length > 0 && own.every(({ tokens }) => tokens > limit.tokens)) {
    return { tokens: compressTokens };
  }
  return { tokens: limit.tokens, limit };
}

/** 一次切段：摘要 history（当前段到 toSeq 为止），成功后从 startSeq 开始新的一段 */
type Plan = {
  segment: StoredSegment;
  history: ContextHistory;
  toSeq: number;
  startSeq: number;
  scope: SummaryScope;
  /** summary.* 日志另外带上的 */
  fields?: object;
};

/** 自动摘要的原因；因为拒收的连同不用哪几家来源（id） */
type AutoCause =
  { reason: 'idle' | 'compress' } | { reason: 'content-filter'; excluded: readonly string[] };

/** 摘要的原因，手动压缩连同执行人 */
type Cause = AutoCause | { reason: 'manual'; startedBy: Author };

/** 空闲切段切的是哪里：哪一段（它的起点）、到哪一条为止 */
type IdleCut = { startSeq: number; toSeq: number };

/**
 * 正在进行的一次切段（空闲、自动压缩）或手动操作（手动压缩、清空、移除）。同一会话同时只有一个
 */
type Job = {
  kind: SummaryReason | 'clear' | 'dismiss';
  /** 空闲切段才有 */
  idle?: IdleCut;
  /** 结束时兑现（此时已经让出位置），从不 reject */
  done: Promise<void>;
  /** 中止这次摘要；清空、移除很快、不能中止，对它们是空操作 */
  abort(): void;
};

/**
 * 分段的默认值：空闲切段（毫秒）、压缩阈值、压缩时保留的消息、摘要长度上限。
 * 洛璃服务的设置表（ADR-0016）和测试的 fixedSettings 引用它们，默认值只写这一处
 */
export const segmentDefaults = {
  idleMs: 240 * 60_000,
  compressTokens: 300_000,
  keepMessages: 20,
  summaryMaxChars: 1500,
} as const;

// setTimeout 超过 2^31-1 毫秒会立刻触发；更久的等待分几次，每次到时再检查
const maxDelayMs = 2 ** 31 - 1;

// 自动压缩（两种合在一起算）失败后这么久之内不再尝试：输入一直超过阈值时，不必每轮回复都重新请求一次
const compressBackoffMs = 10 * 60_000;

/** 是不是自动压缩：回复不等它 */
const isCompress = (kind: Job['kind']) => kind === 'compress' || kind === 'content-filter';

/** 旧摘要不到这么多字时，不看新的是不是短了太多 */
const comparableChars = 300;

/**
 * 因为拒收而压缩时原文一条不留，写坏了没有东西可补，所以比别的切段多看两样，不合格的说明为什么：只有半截的；不到旧摘要一半的，
 * 多半是只写了新的几条、把旧的丢了。旧摘要比字数上限还长时照上限算
 */
function summaryProblem(
  { text, finishReason }: { text: string; finishReason: string },
  prior: string,
  maxChars: number,
): string | undefined {
  if (finishReason === 'content-filter') return '摘要以内容过滤结束，只有半截';
  if (finishReason === 'length') return '摘要达到输出长度上限，只有半截';
  return prior.length >= comparableChars && text.length < Math.min(prior.length, maxChars) / 2
    ? '摘要不到之前的一半'
    : undefined;
}

/**
 * 决定何时、从哪里切段（ADR-0004）：空闲切段与压缩，以及手动压缩与清空；和它们互斥的移除消息也在这里。同一会话
 * 同时只进行一次切段或手动操作，摘要成功后才插入新段，失败只写日志、不切段（手动压缩失败时抛出）。
 */
export function createSegmenter({
  store,
  context,
  logger,
  logFields: fieldsNow,
  options,
  summarize,
  refusals,
  isReplying,
  checkOnCreate = true,
}: {
  /** 没有读消息的几样：历史一律从 context 读，移除了的才不会进摘要 */
  store: Pick<ConversationStore, 'last' | 'currentSegment' | 'addSegment' | 'clearSegment'>;
  context: ContextReader;
  logger: Logger;
  /** 每条 summary.* 日志都带上（会话 id、模型 id）；记日志时现取 */
  logFields: () => object;
  /**
   * 分段的几项，用到时现取（ADR-0016）：写入消息后排空闲检查、检查到时、回复结束后看要不要压缩、
   * 压缩时留几条、摘要指令里的长度上限。已经排好的空闲检查不重排，到时按当时的值核对
   */
  options: () => SegmentSettings;
  summarize: Summarize;
  /** 各家来源连着拒收了几次：换了一段、移除了消息时从零数起 */
  refusals: Pick<Refusals, 'reset' | 'keptFrom'>;
  /**
   * 回复进行中不做空闲检查：回复与它回答的消息不能分到两段。回复结束后会重新安排检查。
   * 回复进行中也不能手动压缩、清空、移除
   */
  isReplying: () => boolean;
  /** 创建时是否立即检查一次空闲（见下）；前端要先处理完离线积压时传 false */
  checkOnCreate?: boolean;
}) {
  // 正在进行的切段（含压缩前读消息）或手动操作；结束时清空
  let cutting: Job | undefined;
  // 还没结束的手动操作（含还在等前一个让出位置的），从调用起到结束；期间不开始自动切段，
  // 回复开始前等它们结束
  const manual = new Set<Promise<unknown>>();
  // 有一次手动压缩还没结束（从调用起）：再调用压缩、移除时拒绝
  let compacting = false;
  // 最近一次移除（从不 reject）：之后的手动操作排在它后面，见 exclusive
  let dismissing: Promise<unknown> | undefined;
  // 被移除中止了的空闲切段：移除做完以后重做，见 resumeIdle
  let interrupted: IdleCut | undefined;
  // 哪一段（它的起点）已经记过「不照第一家的上限压缩」
  let limitIgnoredIn: number | undefined;
  // 上次压缩失败后，到这个时刻之前不再压缩
  let compressAllowedAt = 0;
  // 空闲检查串行进行，读消息与决定切段之间不会插进另一次检查
  let checking: Promise<void> = Promise.resolve();
  let timer: NodeJS.Timeout | undefined;
  const closing = new AbortController();

  /**
   * 按计划摘要、切段，记 summary.* 日志。plan 返回 undefined 时什么都不做（skipped）。
   * 结果：cut（新段已写入）、duplicate（这个序号已经有一段：另一个进程刚切过，以已有的为准）、
   * aborted（被中止，不切段，不算失败）。cut、duplicate 另带被摘要的那一段、摘要了哪些消息、摘要请求的用量、
   * 整理记忆改了几条（有的话）。
   * 失败（读消息出错、请求出错或超时、摘要为空、提示词文件有误；因为拒收的另见 summaryProblem）时记 summary.failed 并抛出
   */
  async function summarizeAndCut(
    cause: Cause,
    plan: () => Promise<Plan | undefined>,
    signal: AbortSignal,
  ): Promise<
    | {
        outcome: 'cut' | 'duplicate';
        segment: StoredSegment;
        history: ContextHistory;
        usage?: Usage;
        memory?: MemoryChanges;
      }
    | { outcome: 'aborted' | 'skipped' }
  > {
    const { reason } = cause;
    const startedAt = Date.now();
    let fields: object = {
      ...fieldsNow(),
      reason,
      ...(cause.reason === 'manual' ? { byId: cause.startedBy.id } : {}),
      ...(cause.reason === 'content-filter' ? { excludedSources: cause.excluded } : {}),
    };
    try {
      const planned = await plan();
      if (!planned) return { outcome: 'skipped' };
      const { segment, history, toSeq, startSeq, scope } = planned;
      // session id 是被摘要的那一段的：摘要、整理记忆的请求带的也是它
      fields = {
        ...fields,
        ...planned.fields,
        sessionId: segment.sessionId,
        fromSeq: segment.startSeq,
        toSeq,
        startSeq,
      };
      signal.throwIfAborted();
      const maxChars = options().summaryMaxChars;
      const result = await summarize({
        reason,
        segment,
        history,
        scope,
        maxChars,
        ...(cause.reason === 'content-filter' ? { excluded: cause.excluded } : {}),
        abortSignal: signal,
        started: (used) => {
          fields = { ...fields, ...used };
        },
      });
      const text = result.text.trim();
      if (!text) throw new Error('摘要为空');
      if (cause.reason === 'content-filter') {
        const prior = segment.priorSummary?.trim() ?? '';
        fields = {
          ...fields,
          summaryChars: text.length,
          ...(prior ? { priorSummaryChars: prior.length } : {}),
        };
        const problem = summaryProblem(
          { text, finishReason: result.finishReason },
          prior,
          maxChars,
        );
        if (problem) throw new Error(problem);
      }
      const done = {
        segment,
        history,
        ...(result.usage === undefined ? {} : { usage: result.usage }),
        ...(result.memory === undefined ? {} : { memory: result.memory }),
      };
      // 摘要好了才被中止（如手动压缩、清空要接手）：这次摘要作废，不切段
      signal.throwIfAborted();
      const added = await store.addSegment(
        cause.reason === 'manual'
          ? { startSeq, startReason: 'manual', priorSummary: text, startedBy: cause.startedBy }
          : { startSeq, startReason: cause.reason, priorSummary: text },
      );
      // 只有「上下文太长」的压缩原样留下了几条
      if (cause.reason === 'compress') refusals.keptFrom(startSeq);
      else refusals.reset(startSeq);
      if (!added) {
        // 这个序号已经有一段：另一个进程（同一个库）刚切过。不算失败，以已有的段为准
        const current = await store.currentSegment();
        logger.info(
          { ...fields, currentStartSeq: current.startSeq, durationMs: Date.now() - startedAt },
          'summary.duplicate',
        );
        return { outcome: 'duplicate', ...done };
      }
      logger.info(
        { ...fields, ...result.stats, usage: result.usage, durationMs: Date.now() - startedAt },
        'summary.end',
      );
      return { outcome: 'cut', ...done };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      // 被中止的摘要不算失败：关闭会话、手动操作接手、调用方中止手动压缩
      if (signal.aborted) {
        logger.info({ ...fields, durationMs }, 'summary.aborted');
        return { outcome: 'aborted' };
      }
      logger.error(
        { ...fields, durationMs, failure: failureOf(error).kind, error: summarizeError(error) },
        'summary.failed',
      );
      throw error;
    }
  }

  /** 在后台开始一次空闲切段或自动压缩；已经有切段、手动操作进行中或会话已关闭时不开始 */
  function begin(cause: AutoCause, plan: () => Promise<Plan | undefined>, idle?: IdleCut): void {
    if (cutting || manual.size > 0 || closing.signal.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([closing.signal, controller.signal]);
    const done = summarizeAndCut(cause, plan, signal)
      .then(
        () => {},
        () => {
          // 自动压缩失败后一段时间内不再试；手动压缩失败不影响这个间隔
          if (isCompress(cause.reason)) compressAllowedAt = Date.now() + compressBackoffMs;
        },
      )
      .finally(() => {
        cutting = undefined;
      });
    cutting = {
      kind: cause.reason,
      done,
      abort: () => controller.abort(),
      ...(idle === undefined ? {} : { idle }),
    };
  }

  /**
   * 手动操作：先等进行中的空闲检查做完，再等进行中的切段或手动操作让出位置（自动摘要、手动压缩
   * 先中止，清空、移除等它做完），占住位置再执行 run，结束时让出。从调用起就算在 manual 里。
   * 等空闲检查：检查可能读消息读到一半，等它做完，它算好的计划才不会在手动操作之后才开始
   * （它看到有手动操作，不开始切段，见 begin）。空闲检查那边不等手动操作，不会互相等。
   * beforeAbort（移除用）在中止进行中的自动摘要之前问一次：给出结果时就此结束，不中止它。问的时候后来的手动操作可能
   * 抢到前面，所以之后的都先等移除做完
   */
  function exclusive<T>(
    kind: 'manual' | 'clear' | 'dismiss',
    run: (signal: AbortSignal) => Promise<T>,
    beforeAbort?: () => Promise<T | undefined>,
  ): Promise<T> {
    const earlier = dismissing;
    const operation = (async () => {
      if (earlier) await earlier;
      for (;;) {
        await checking;
        const current = cutting;
        if (!current) break;
        if (beforeAbort && (current.kind === 'idle' || isCompress(current.kind))) {
          const result = await beforeAbort();
          if (result !== undefined) return result;
          // 问的时候它自己做完了
          if (cutting !== current) continue;
          if (current.idle) interrupted = current.idle;
        }
        current.abort();
        await current.done;
      }
      const controller = new AbortController();
      let finish!: () => void;
      const done = new Promise<void>((resolve) => (finish = resolve));
      cutting = { kind, done, abort: () => controller.abort() };
      try {
        return await run(controller.signal);
      } finally {
        cutting = undefined;
        finish();
      }
    })();
    manual.add(operation);
    const forget = () => {
      manual.delete(operation);
      resumeIdle();
    };
    operation.then(forget, forget);
    return operation;
  }

  /** 此刻不能移除的原因 */
  function cannotDismiss(): Error | undefined {
    if (isReplying()) return new ConversationBusyError('replying');
    if (compacting) return new ConversationBusyError('compacting');
    return closing.signal.aborted ? closedError('移除消息') : undefined;
  }

  /**
   * 手动操作都做完以后，重做被移除中止了的空闲切段：还是原来的界线，内容照此刻看得见的重新读。不重新判断空不空闲：
   * 当时已经决定要切，之后写入的消息、正等着的回复都是照归入新的一段来的。已经换了一段（清空、压缩了）时不做
   */
  function resumeIdle(): void {
    if (!interrupted || manual.size > 0) return;
    const cut = interrupted;
    interrupted = undefined;
    begin(
      { reason: 'idle' },
      async () => {
        const segment = await store.currentSegment();
        return segment.startSeq === cut.startSeq ? planWhole(segment, cut.toSeq) : undefined;
      },
      cut,
    );
  }

  /**
   * 把整段到 toSeq 为止的写成摘要（空闲切段、手动压缩、因为拒收的压缩），新段从 toSeq 之后开始：摘要生成期间写入的消息都归入新段。
   * 一条看得见的消息都没有时不切，为 undefined
   */
  async function planWhole(segment: StoredSegment, toSeq: number): Promise<Plan | undefined> {
    const history = await context.read({ from: segment.startSeq, before: toSeq + 1 });
    if (history.messages.length === 0) return undefined;
    return { segment, history, toSeq, startSeq: toSeq + 1, scope: { kind: 'idle' } };
  }

  /** 到时检查是否空闲；没到时间就按剩余时间重新安排 */
  function schedule(delayMs: number): void {
    clearTimeout(timer);
    if (closing.signal.aborted) return;
    // unref：不因为等着切段而拖住进程退出
    timer = setTimeout(() => void checkIdle(), Math.min(delayMs, maxDelayMs)).unref();
  }

  /**
   * 最后一条消息距 at（默认为现在）超过空闲时长、且当前段有消息时，在后台切段。
   * 等到读完消息、决定好新段从哪里开始才返回，摘要不等；从不 reject
   */
  function checkIdle(at?: number): Promise<void> {
    checking = checking.then(async () => {
      // 有手动操作（含还在等着的）时不检查：手动操作会等这次检查做完
      if (cutting || manual.size > 0 || closing.signal.aborted || isReplying()) return;
      try {
        const last = await store.last();
        if (!last) return;
        const idleFor = (at ?? Date.now()) - Date.parse(last.createdAt);
        if (Number.isNaN(idleFor)) return;
        // 按此刻的空闲时长核对：改大了、还没到就接着等剩下的
        const { idleMs } = options();
        if (idleFor < idleMs) return schedule(idleMs - idleFor);
        const segment = await store.currentSegment();
        // 当前段还没有消息（如刚切过段）、或者全移除了时不切
        if (last.seq < segment.startSeq) return;
        const plan = await planWhole(segment, last.seq);
        if (!plan) return;
        begin({ reason: 'idle' }, async () => plan, {
          startSeq: segment.startSeq,
          toSeq: last.seq,
        });
      } catch (error) {
        logger.error(
          {
            ...fieldsNow(),
            reason: 'idle',
            failure: failureOf(error).kind,
            error: summarizeError(error),
          },
          'summary.failed',
        );
      }
    });
    return checking;
  }

  async function planCompress(
    segment: StoredSegment,
    replySeq: number,
    inputTokens: number,
  ): Promise<Plan | undefined> {
    // 这次回复用的段已经被切过（回复期间另一次压缩完成了）：下一次回复用的是新段，由它重新判断
    if ((await store.currentSegment()).startSeq !== segment.startSeq) return undefined;
    // 摘要请求到刚完成的回复为止，与这次回复的前缀一致；回复期间写入的消息不在其中
    const history = await context.read({ from: segment.startSeq, before: replySeq + 1 });
    const { entries } = history;
    const settings = options();
    const { keepMessages, compressTokens, contextLimit } = settings;
    const threshold = compressThreshold(settings, segment, history.inputs);
    if (inputTokens <= threshold.tokens) {
      // 只有不照上限的时候会到这里。每次回复都会超过它，一段只记一行
      if (contextLimit && limitIgnoredIn !== segment.startSeq) {
        limitIgnoredIn = segment.startSeq;
        logger.warn(
          {
            ...fieldsNow(),
            reason: 'compress',
            sessionId: segment.sessionId,
            inputTokens,
            ...limitFields(contextLimit),
            threshold: compressTokens,
          },
          'summary.limit_ignored',
        );
      }
      return undefined;
    }
    let keepFrom = entries.length - keepMessages;
    // 新段以用户消息开头：保留部分以助手回复开头时，向前多保留到最近的一条用户消息。
    // 往前找不到用户消息时照旧
    const user = entries.findLastIndex(
      (entry, index) => index <= keepFrom && entry.message.role === 'user',
    );
    if (user !== -1) keepFrom = user;
    const timeOf = (entry: { message: Message }) =>
      entry.message.role === 'user' ? formatTime(entry.message.metadata?.createdAt) : undefined;
    const firstUser = entries.find(
      (entry, index) => index >= keepFrom && entry.message.role === 'user',
    );
    const time = firstUser && timeOf(firstUser);
    // {T} 只精确到分钟：被摘要部分里与 {T} 同一分钟（或更晚）的用户消息，按指令不进摘要，
    // 又不在保留部分里，会丢失。所以继续向前扩，把它们连同夹在其间的回复都留在保留部分，
    // 直到保留部分之前的最后一条用户消息早于 {T}
    for (let index = keepFrom - 1; time && index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.message.role !== 'user') continue;
      const entryTime = timeOf(entry);
      if (entryTime === undefined || entryTime < time) break;
      keepFrom = index;
    }
    if (keepFrom <= 0) {
      logger.warn(
        { ...fieldsNow(), reason: 'compress', messages: entries.length, keepMessages },
        'summary.skipped',
      );
      return undefined;
    }
    const kept = entries.slice(keepFrom);
    return {
      segment,
      history,
      toSeq: entries[keepFrom - 1]!.seq,
      startSeq: kept[0]!.seq,
      scope: time ? { kind: 'before', time } : { kind: 'recent', keep: keepMessages },
      ...(threshold.limit ? { fields: limitFields(threshold.limit) } : {}),
    };
  }

  /** 回复开始前要等的：手动操作，自动压缩以外的切段；没有时为 undefined */
  function toSettle(): Promise<unknown> | undefined {
    if (manual.size > 0) return Promise.allSettled([...manual]);
    return cutting && !isCompress(cutting.kind) ? cutting.done : undefined;
  }

  // 创建时立即检查一次：上次退出时已经空闲太久的，在后台补做
  if (checkOnCreate) void checkIdle();

  return {
    checkIdle,

    /** 此刻有没有 settled 要等的切段、手动操作 */
    settling: (): boolean => toSettle() !== undefined,

    /** 写入消息后调用：从现在起空闲满时长时检查 */
    wrote(): void {
      schedule(options().idleMs);
    },

    /**
     * 写入的回复正常结束后调用（含执行过工具、最后没有文字的回复）：有来源连着拒收时，在后台把这次回复为止的整段压缩掉，原文
     * 一条不留；没有的话，最后一步的输入超过阈值（见 compressThreshold）时在后台压缩。压缩进行中、或刚失败过时都不做
     */
    replied({
      segment,
      seq,
      inputTokens,
      excluded,
    }: {
      segment: StoredSegment;
      seq: number;
      /** 这次回复最后一步的输入 token；多步时各步之和会把同一段上下文重复计算（ADR-0004） */
      inputTokens?: number;
      /** 因为拒收要压缩时，不用的各家来源（见 Refusals 的 excluded）；不用压缩时是空的 */
      excluded: readonly string[];
    }): void {
      if (excluded.length > 0) {
        if (Date.now() < compressAllowedAt) return;
        // 回复期间可能刚按「上下文太长」压缩过：照此刻的当前段
        begin({ reason: 'content-filter', excluded }, async () =>
          planWhole(await store.currentSegment(), seq),
        );
        return;
      }
      if (inputTokens === undefined || inputTokens <= compressThreshold(options()).tokens) return;
      if (Date.now() < compressAllowedAt) return;
      begin({ reason: 'compress' }, () => planCompress(segment, seq, inputTokens));
    },

    /**
     * 手动压缩：当前段到界线为止的消息连同之前的摘要并成新摘要（与空闲切段的请求相同），成功后
     * 从界线的下一个序号开始新的一段，原因 manual，记下执行人。界线是调用那一刻的最后一条消息：
     * 之后写入的消息（等自动摘要收尾、压缩进行中的时候）归入新段，不进这次摘要。
     * 进行中的自动摘要先中止。
     * 回复进行中、另一次手动压缩还没结束时以 ConversationBusyError 拒绝，什么都不改。
     * 这一段里没有消息、或者全移除了时什么都不做。
     * 失败时不切段、抛出错误（不影响自动压缩的间隔）；被中止（abortSignal、关闭会话、清空接手）
     * 时不切段，结果是 aborted
     */
    compact({ by, abortSignal }: CompactOptions): Promise<SegmenterCompact> {
      if (isReplying()) return Promise.reject(new ConversationBusyError('replying'));
      if (compacting) return Promise.reject(new ConversationBusyError('compacting'));
      // 调用时就已经中止、会话已关闭：什么都不动，进行中的自动摘要也不打断
      if (abortSignal?.aborted || closing.signal.aborted) {
        return Promise.resolve({ result: 'aborted' });
      }
      compacting = true;
      // 界线在调用的那一刻取定：这时的最后一条消息。之后写入的消息（如等自动摘要收尾的时候）
      // 归入新的一段，不进这次摘要
      const boundary = store.last();
      boundary.catch(() => {});
      const operation = exclusive('manual', async (own): Promise<SegmenterCompact> => {
        const signal = AbortSignal.any([
          closing.signal,
          own,
          ...(abortSignal === undefined ? [] : [abortSignal]),
        ]);
        if (signal.aborted) return { result: 'aborted' };
        // 摘要到界线为止，新段从界线的下一个序号开始：调用之后写入的消息都归入新段。
        // 当前段在轮到自己之后再读：被中止的自动摘要要是赶在中止之前切完了，按切完之后的当前段算，
        // 界线落在它之前时就是没有可压缩的内容
        const outcome = await summarizeAndCut(
          { reason: 'manual', startedBy: by },
          async () => {
            const last = await boundary;
            const segment = await store.currentSegment();
            if (!last || last.seq < segment.startSeq) return undefined;
            return planWhole(segment, last.seq);
          },
          signal,
        );
        if (outcome.outcome === 'cut' || outcome.outcome === 'duplicate') {
          const { segment, history, usage, memory } = outcome;
          return {
            result: 'compacted',
            segment,
            history,
            ...(usage === undefined ? {} : { usage }),
            ...(memory === undefined ? {} : { memory }),
          };
        }
        return { result: outcome.outcome === 'skipped' ? 'nothing-to-compact' : 'aborted' };
      });
      const release = () => {
        compacting = false;
      };
      operation.then(release, release);
      return operation;
    },

    /**
     * 清空：之后的回复看不到之前的原文与摘要，不请求模型。界线是调用那一刻的最后一条消息，之后
     * 写入的消息归入清空之后的一段、不被清掉。当前段有界线之前的消息时从界线之后新开一段清空的段
     * （没有摘要，记下执行人）；没有消息、带着摘要时把这一段改成清空的段；都没有时什么都不做。
     * 进行中的自动摘要、手动压缩先中止。回复进行中时以 ConversationBusyError 拒绝；
     * 会话已关闭时以普通的错误拒绝，什么都不写
     */
    clear({ by }: ClearOptions): Promise<SegmenterClear> {
      if (isReplying()) return Promise.reject(new ConversationBusyError('replying'));
      if (closing.signal.aborted) return Promise.reject(closedError('清空上下文'));
      // 界线在调用的那一刻取定（同压缩）：之后写入的消息归入清空之后的一段，不被清掉
      const boundary = store.last();
      boundary.catch(() => {});
      return exclusive('clear', async () => {
        // 改写空段时，读当前段与写入之间可能刚写进一条消息（这时改写不成），按新的情况再来一次
        for (let attempt = 1; ; attempt++) {
          const segment = await store.currentSegment();
          const last = attempt === 1 ? await boundary : await store.last();
          // 等着的时候会话被关闭了：什么都不写
          if (closing.signal.aborted) throw closedError('清空上下文');
          const fields = { ...fieldsNow(), byId: by.id };
          let startSeq: number;
          let written: boolean;
          let rewritten: boolean;
          // 被清掉的消息：这一段到界线为止的（改写空段时一条都没有）
          const history = await context.read({
            from: segment.startSeq,
            before: (last?.seq ?? 0) + 1,
          });
          if (last && last.seq >= segment.startSeq) {
            startSeq = last.seq + 1;
            written = await store.addSegment({ startSeq, startReason: 'clear', startedBy: by });
            rewritten = false;
          } else if (segment.priorSummary) {
            startSeq = segment.startSeq;
            written = await store.clearSegment({ startSeq, startedBy: by });
            rewritten = true;
          } else {
            logger.info(
              { ...fields, result: 'already-empty', startSeq: segment.startSeq },
              'clear.end',
            );
            return { result: 'already-empty' };
          }
          if (written) {
            refusals.reset(startSeq);
            logger.info({ ...fields, result: 'cleared', startSeq, rewritten }, 'clear.end');
            return { result: 'cleared', segment, history };
          }
          if (attempt >= 3) throw new Error('清空时当前段一直在变，没有清空');
        }
      });
    },

    /**
     * 把一条消息移出上下文（见 DismissOutcome）：标记写在那条消息的 metadata 里，不开新的一段。
     * 进行中的自动摘要的请求里有这一条，先中止；没有东西要移除时不动它。中止的是空闲切段时，移除以后重做（见
     * resumeIdle）；自动压缩由下一次回复再触发。进行中的清空等它做完。
     * 回复进行中、手动压缩还没结束时以 ConversationBusyError 拒绝，会话已关闭时以普通的错误拒绝，都什么都不改。
     * 有结果时记一行 dismiss.end（不记正文、执行人的名字）
     */
    dismiss({ platformMessageId, by }: DismissOptions): Promise<DismissOutcome> {
      const refused = cannotDismiss();
      if (refused) return Promise.reject(refused);

      type Located = { outcome: DismissOutcome; found?: StoredMessage };
      /** 认出是哪一条，看此刻能不能移除；能的话结果先写成 dismissed */
      const locate = async (): Promise<Located> => {
        const found = await context.find(platformMessageId);
        if (!found) return { outcome: { result: 'not-found' } };
        if (found.message.metadata?.dismissed) {
          return { outcome: { result: 'already-dismissed' }, found };
        }
        const segment = await store.currentSegment();
        if (found.seq < segment.startSeq) {
          const summary = Boolean(segment.priorSummary);
          return { outcome: { result: 'not-in-context', summary }, found };
        }
        return { outcome: { result: 'dismissed', kind: dismissedKind(found.message) }, found };
      };

      const operation = exclusive<Located>(
        'dismiss',
        async () => {
          // 轮到自己以后再看一次：被中止的自动摘要要是赶在中止之前切完了，它就不在当前段里了
          const located = await locate();
          if (located.outcome.result !== 'dismissed') return located;
          // 等着的时候会话被关闭了：什么都不写
          if (closing.signal.aborted) throw closedError('移除消息');
          await context.dismiss(located.found!.message.id, dismissMark(by));
          refusals.reset();
          return located;
        },
        async () => {
          const located = await locate();
          return located.outcome.result === 'dismissed' ? undefined : located;
        },
      );
      dismissing = operation.catch(() => {});
      return operation.then(({ outcome, found }) => {
        logger.info(
          {
            ...fieldsNow(),
            byId: by.id,
            ...outcome,
            ...(found ? { messageId: found.message.id, seq: found.seq } : {}),
          },
          'dismiss.end',
        );
        return outcome;
      });
    },

    /**
     * 见 Conversation.dismissDeleted。规矩同 dismiss，只中止一次进行中的自动摘要；以前的段里的也中止，因为当前段里可能有
     * 消息回复了它。记一行 dismiss.end，messages 是移了几条
     */
    dismissDeleted({ messageIds, by }: DismissDeletedOptions): Promise<number> {
      const refused = cannotDismiss();
      if (refused) return Promise.reject(refused);

      const locate = () => context.deletedAmong(messageIds);
      const operation = exclusive<number>(
        'dismiss',
        async () => {
          const found = await locate();
          if (found.length === 0) return 0;
          if (closing.signal.aborted) throw closedError('移除消息');
          const mark = dismissMark(by);
          for (const messageId of found) {
            await context.dismiss(messageId, mark);
            refusals.reset();
          }
          return found.length;
        },
        async () => ((await locate()).length > 0 ? undefined : 0),
      );
      dismissing = operation.catch(() => {});
      return operation.then((messages) => {
        logger.info(
          { ...fieldsNow(), byId: by.id, result: 'dismissed', kind: 'deleted', messages },
          'dismiss.end',
        );
        return messages;
      });
    },

    /**
     * 等正在进行的空闲检查、空闲切段与手动操作（手动压缩、清空、移除）结束：之后读到的是它们之后的
     * 当前段。不等自动压缩：压缩进行中照常用当前段，压缩完成后，下一次读当前段时自然用上新段。
     * 等完返回 true。有要等的切段或手动操作，而 abortSignal 已经中止或等的时候中止了，马上返回
     * false，不再等（切段与手动操作照常做完）；没有要等的时不看 abortSignal
     */
    async settled(abortSignal?: AbortSignal): Promise<boolean> {
      for (;;) {
        await checking;
        const wait = toSettle();
        if (!wait) return true;
        if (!(await unlessAborted(wait, abortSignal))) return false;
      }
    },

    /** 停止定时器，中止进行中的摘要（含手动压缩）并等它们结束 */
    async close(): Promise<void> {
      closing.abort();
      clearTimeout(timer);
      await checking;
      await Promise.allSettled([...manual]);
      await cutting?.done;
    },
  };
}
