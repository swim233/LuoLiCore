import type { Logger, Storage } from '../../core/index.js';
import { describeFailure } from '../settings/connection.js';
import type { HistoryVectorStatus } from '../types.js';
import { chunkHash, chunksOf, chunkTextOf, type Chunk } from './chunks.js';
import {
  connectDetail,
  normalized,
  notVectors,
  rejectedStatus,
  withPrefix,
  type Embed,
  type EmbeddingConfig,
} from './embedding.js';
import type { HistoryRow } from './rows.js';
import type { SearchDb, StoredChunk } from './search-db.js';

// 语义检索的向量在后台怎么算（docs/behavior/history.md「向量」）。
//
// 两件事，排在同一串里做，同一时刻只做一件：
// - 切：一个会话里已经结束的段（当前段之前的）照检索表切成块（chunks.ts），和库里存着的比，多的删掉、少的加上。块只
//   存位置和文字的指纹，所以消息被编辑、段里的划分变了，都在这一步对上。启动时（对账做完以后）每个会话都切一遍；
//   切了新段时切刚结束的那一段（和还没切过的段）；检索表里已经结束的段里的一行变了时切那一段。
// - 算：照此刻的配置（地址、模型、文档前缀的指纹），一批一批找还没有这份配置的向量的块，照检索表重算文字、核对
//   指纹（对不上的那一段重新切），一次请求算一批，存好再下一批。同一时刻只有一个请求在路上（有的服务是单线程的）。
//
// 一轮从开始算到没有要算的为止。请求失败、超时：这一轮停下，隔一阵再来（从 1 分钟起翻倍，最长 30 分钟）；配置一改、
// 测试连接成功时立刻重来。一批被服务拒了内容（4xx，不是 key、地址、限流那几种）时拆开逐条重发：单独还被拒的那一块
// 记下来跳过（这份配置不再试），别的照常存；逐条都被拒时当作服务的问题，照失败退避。配置（地址、模型、文档前缀）一改，旧配置的向量不再用于检索，照新的重算；最近用的两份
// 配置的向量留着（改回来直接用），更早的在新一轮开始时分几次删掉。地址、模型没填（未启用）时什么都不切、不算。

/** 后台的状态（面板上的一行要的数，见 types.ts 的 HistoryVectorStatus） */
export type VectorStatus = HistoryVectorStatus;

/** 后台计算的几个数（测试里改小） */
export type VectorTiming = {
  /** 一次请求最多算几块（一批超时时减半，见 compute） */
  batchSize: number;
  /** 一次请求最长等多久（毫秒） */
  batchTimeoutMs: number;
  /** 失败以后第一次隔多久再试（毫秒），之后每次翻倍 */
  retryFirstMs: number;
  /** 最长隔多久（毫秒） */
  retryMaxMs: number;
  /** 切一段时一次从检索表读多少行（读完让出一次） */
  rowsPerRead: number;
};

export const vectorTiming: VectorTiming = {
  batchSize: 32,
  batchTimeoutMs: 30_000,
  retryFirstMs: 60_000,
  retryMaxMs: 30 * 60_000,
  rowsPerRead: 2000,
};

export type VectorWorker = {
  /** 检索表里一行写了、改了或删了（同步时）：它在已经结束的段里时，那一段重新切 */
  rowChanged(conversationId: string, seq: number): void;
  /** 会话变了（切了新段、清空、改了标题）：刚结束的段、还没切过的段切好，算上 */
  conversationChanged(conversationId: string): void;
  /** 启动时（对账做完以后）：每个会话已经结束的段都切一遍，补算缺的 */
  start(): void;
  /**
   * 设置改了：地址、模型、key、文档前缀有一样变了时，在路上的请求作废，退避清零，照新的配置立刻重来。只改了查询前缀
   * （不影响已存的向量）、什么都没变时什么都不做
   */
  configChanged(): void;
  /** 测试连接成功：退避清零，立刻重来 */
  retryNow(): void;
  status(): VectorStatus;
  /** 测试用：手上的事做完（切、算到没有要做的、或失败了等着再试） */
  idle(): Promise<void>;
  /** 停下：在路上的请求中止，不等它；之后什么都不做 */
  close(): void;
};

/** 要算的一块：库里的块（带着所在的会话）、送去算的文字（加了文档前缀） */
type Item = { chunk: StoredChunk & { conversationId: string }; text: string };

/** 一个会话要切的：全部结束的段（all），刚结束的和没切过的段（recent），这几行所在的段（seqs） */
type Dirty = { all: boolean; recent: boolean; seqs: Set<number> };

/** 中止在路上的请求时给的原因：配置改了（作废，不算失败）、退出、一批超过时限（算失败） */
const superseded = new Error('superseded');
const closing = new Error('closing');
const timedOut = new Error('timeout');

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 一批连着成功这么多次，下一批多算一块（回到 batchSize 为止） */
const growAfter = 4;

/** 删旧配置的向量时一次删多少行 */
const dropChunk = 1000;

export function createVectorWorker({
  db,
  storage,
  logger,
  config,
  embed,
  redact = (text) => text,
  timing = vectorTiming,
}: {
  db: SearchDb;
  storage: Pick<Storage, 'openConversation' | 'overviews'>;
  logger: Logger;
  /** 此刻的向量服务的配置；没有时未启用 */
  config: () => EmbeddingConfig | undefined;
  embed: Embed;
  /** 抹掉失败原因里的密钥 */
  redact?: (text: string) => string;
  timing?: VectorTiming;
}): VectorWorker {
  let closed = false;
  /** 对账做完了（start 叫过了） */
  let started = false;
  let fullPlan = false;
  let planning = false;
  const dirty = new Map<string, Dirty>();
  /** 各会话当前段的起点（切的时候记下）：当前段里的行变了不用管；会话变了（可能切了新段）时忘掉 */
  const currentStart = new Map<string, number>();
  /** 可能有要算的块：开始一轮之前看这个，免得每来一条消息都开一轮、查一遍 */
  let pendingWork = false;
  let pumping: Promise<void> | undefined;
  let wake = false;
  let inflight: AbortController | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = timing.retryFirstMs;
  /** 此刻一批算几块、连着成功了几批：一批超时就减半，连着成功 growAfter 批多一块 */
  let batchSize = timing.batchSize;
  let streak = 0;
  let failure: string | undefined;
  /** 这一轮：用的配置、开始的时间、算了几块、跳过了几块、找到哪一块了、有没有从头再找过一遍 */
  let round:
    | {
        config: EmbeddingConfig;
        started: number;
        computed: number;
        skipped: number;
        cursor: number;
        wrapped: boolean;
      }
    | undefined;

  /** 配置里会让请求作废的那几样：算向量的指纹（地址、模型、文档前缀）和 key */
  const keyOf = (value: EmbeddingConfig | undefined) =>
    value === undefined ? '' : `${value.fingerprint}\u0000${value.apiKey ?? ''}`;
  let lastKey = keyOf(config());

  const markDirty = (
    conversationId: string,
    change: Partial<Omit<Dirty, 'seqs'>> & { seq?: number },
  ) => {
    let entry = dirty.get(conversationId);
    if (!entry) {
      entry = { all: false, recent: false, seqs: new Set() };
      dirty.set(conversationId, entry);
    }
    if (change.all) entry.all = true;
    if (change.recent) entry.recent = true;
    if (change.seq !== undefined) entry.seqs.add(change.seq);
  };

  function kick(): void {
    if (closed) return;
    if (pumping) {
      wake = true;
      return;
    }
    pumping = pump()
      .catch((error: unknown) => {
        if (!closed) logger.warn({ error: (error as Error).message }, 'search.vectors_failed');
      })
      .finally(() => {
        pumping = undefined;
        if (wake) {
          wake = false;
          kick();
        }
      });
  }

  const counts = (fingerprint: string) => db.vectors.counts(fingerprint);

  async function pump(): Promise<void> {
    while (!closed) {
      wake = false;
      const current = config();
      if (!current) {
        // 未启用：什么都不切、不算；启用时（configChanged）从头切一遍
        if (round) endRound({});
        dirty.clear();
        fullPlan = false;
        planning = false;
        return;
      }
      if (fullPlan) {
        fullPlan = false;
        planning = true;
        const started = performance.now();
        const overviews = await storage.overviews({ textChars: 0 });
        if (closed) return;
        for (const { id } of overviews) markDirty(id, { all: true });
        logger.info(
          { conversations: overviews.length, ms: Math.round(performance.now() - started) },
          'search.vectors_planning',
        );
        continue;
      }
      const next = dirty.entries().next();
      if (!next.done) {
        const [conversationId, work] = next.value;
        dirty.delete(conversationId);
        planning = true;
        try {
          await planConversation(conversationId, work);
        } catch (error) {
          if (closed) return;
          logger.warn(
            { conversationId, error: (error as Error).message },
            'search.vectors_plan_failed',
          );
        }
        continue;
      }
      planning = false;
      // 等着再试
      if (retryTimer) return;
      if (round && keyOf(round.config) !== keyOf(current)) endRound({ superseded: true });
      if (!round) {
        if (!pendingWork) return;
        pendingWork = false;
        if (!(await beginRound(current))) return;
        continue;
      }
      const batch = db.vectors.pending(current.fingerprint, round.cursor, batchSize);
      if (batch.length === 0) {
        // 找到底了：从头再找一遍（这一轮里删了又加的块，编号可能比找到的地方小），还没有就是算完了
        if (!round.wrapped && round.cursor > 0) {
          round.cursor = 0;
          round.wrapped = true;
          continue;
        }
        endRound({});
        return;
      }
      round.cursor = batch.at(-1)!.id;
      const items = textsOf(batch, current);
      if (items.length === 0) continue;
      const outcome = await compute(current, items);
      if (outcome === 'stop') return;
      // 超时减半了：从这一批的头上照新的大小重来
      if (outcome === 'smaller' && round) round.cursor = batch[0]!.id - 1;
    }
  }

  /** 开始一轮：记下这份配置用过了，删掉最近两份以外的配置的向量；没有要算的块时不开（返回 false） */
  async function beginRound(current: EmbeddingConfig): Promise<boolean> {
    // 分几次删，每次之前让出
    for (const stale of db.vectors.use(current.fingerprint, Date.now())) {
      for (;;) {
        await yieldNow();
        if (closed) return false;
        if (db.vectors.drop(stale, dropChunk) < dropChunk) break;
      }
    }
    const { total, done } = counts(current.fingerprint);
    if (done >= total) return false;
    round = {
      config: current,
      started: performance.now(),
      computed: 0,
      skipped: 0,
      cursor: 0,
      wrapped: false,
    };
    logger.info({ pending: total - done, chunks: total }, 'search.vectors_started');
    return true;
  }

  function endRound(result: {
    error?: string;
    errorType?: string;
    cause?: string;
    superseded?: boolean;
  }): void {
    if (!round) return;
    const { total, done } = counts(round.config.fingerprint);
    logger.info(
      {
        computed: round.computed,
        ...(round.skipped > 0 ? { skipped: round.skipped } : {}),
        pending: total - done,
        ms: Math.round(performance.now() - round.started),
        ...result,
      },
      'search.vectors_finished',
    );
    round = undefined;
  }

  /** 这一批块的文字（加上文档前缀）：照检索表重算，指纹对不上的那一段重新切，这一次不算 */
  function textsOf(
    batch: ReadonlyArray<StoredChunk & { conversationId: string }>,
    current: EmbeddingConfig,
  ): Item[] {
    const items: Item[] = [];
    for (const chunk of batch) {
      const rows = db.rows(
        chunk.conversationId,
        { from: chunk.first, before: chunk.last + 1 },
        'asc',
      );
      const text = chunkTextOf(rows, chunk.assistant);
      if (text === '' || chunkHash(text) !== chunk.hash) {
        markDirty(chunk.conversationId, { seq: chunk.first });
        pendingWork = true;
        continue;
      }
      items.push({ chunk, text: withPrefix(current.documentPrefix, text) });
    }
    return items;
  }

  /**
   * 算一批、存好，返回 next 接着算下一批。失败时记下原因、排好再试，返回 stop；退出时也是 stop；作废时 next（由下一轮
   * 接着）。被服务拒了内容时拆开逐条重发（见文件开头）。一批超时、不止一块时不算失败：一批的块数减半，返回 smaller，
   * 同一批照新的大小马上重来（每块慢于约 1 秒的服务 32 块一批做不完，不然会一直失败）；一块也超时才算失败
   */
  async function compute(
    current: EmbeddingConfig,
    items: readonly Item[],
  ): Promise<'next' | 'smaller' | 'stop'> {
    const whole = await attempt(current, items);
    if (closed) return 'stop';
    if (whole.ok) {
      if (++streak >= growAfter && batchSize < timing.batchSize) {
        batchSize++;
        streak = 0;
      }
      return 'next';
    }
    streak = 0;
    if (whole.reason === 'superseded') return 'next';
    if (whole.reason === 'timeout' && items.length > 1) {
      const before = batchSize;
      batchSize = Math.max(1, Math.floor(items.length / 2));
      logger.info({ from: before, to: batchSize }, 'search.vectors_batch_smaller');
      return 'smaller';
    }
    if (whole.status === undefined) {
      fail(whole.error, whole.reason === 'timeout');
      return 'stop';
    }
    // 拆开逐条重发（只有一块时这一次就是它单独被拒，不再发）
    const hadVectors = counts(current.fingerprint).done > 0;
    const rejected: Array<{ item: Item; status: number; error: unknown }> =
      items.length === 1 ? [{ item: items[0]!, status: whole.status, error: whole.error }] : [];
    let succeeded = 0;
    for (const item of items.length === 1 ? [] : items) {
      const one = await attempt(current, [item]);
      if (closed) return 'stop';
      if (one.ok) {
        succeeded++;
        continue;
      }
      if (one.reason === 'superseded') return 'next';
      if (one.status === undefined) {
        fail(one.error, one.reason === 'timeout');
        return 'stop';
      }
      rejected.push({ item, status: one.status, error: one.error });
    }
    // 逐条都被拒：多半是服务的问题（如对什么都回 400），不跳过，照失败退避。只有一块时看这份配置以前算成过没有
    if (succeeded === 0 && (items.length > 1 || !hadVectors)) {
      fail(rejected[0]!.error, false);
      return 'stop';
    }
    for (const { item, status } of rejected) {
      const { chunk } = item;
      db.vectors.skip(chunk.id, current.fingerprint, status);
      if (round) round.skipped++;
      logger.warn(
        {
          conversationId: chunk.conversationId,
          segment: chunk.segment,
          first: chunk.first,
          last: chunk.last,
          statusCode: status,
        },
        'search.vectors_skipped',
      );
    }
    return 'next';
  }

  /**
   * 发一次请求，成功时存好。不成时给出原因：作废、退出、超时、出错；出错是服务拒了内容时另带状态码（rejectedStatus）
   */
  async function attempt(
    current: EmbeddingConfig,
    items: readonly Item[],
  ): Promise<
    | { ok: true }
    | {
        ok: false;
        reason: 'superseded' | 'closing' | 'timeout' | 'error';
        error: unknown;
        status?: number;
      }
  > {
    const controller = new AbortController();
    inflight = controller;
    const timer = setTimeout(() => controller.abort(timedOut), timing.batchTimeoutMs);
    try {
      const vectors = await embed(
        current,
        items.map(({ text }) => text),
        controller.signal,
      );
      if (controller.signal.aborted) throw controller.signal.reason;
      const unit = vectors.map((vector) => normalized(vector));
      if (unit.some((vector) => vector === undefined)) throw new Error(notVectors);
      db.transaction(() => {
        unit.forEach((vector, index) =>
          db.vectors.put(items[index]!.chunk.id, current.fingerprint, vector!),
        );
      });
      if (round) round.computed += items.length;
      failure = undefined;
      retryDelay = timing.retryFirstMs;
      return { ok: true };
    } catch (error) {
      const reason: unknown = controller.signal.reason;
      if (closed || reason === closing) return { ok: false, reason: 'closing', error };
      if (reason === superseded) return { ok: false, reason: 'superseded', error };
      if (reason === timedOut) return { ok: false, reason: 'timeout', error };
      const status = rejectedStatus(error);
      return { ok: false, reason: 'error', error, ...(status === undefined ? {} : { status }) };
    } finally {
      clearTimeout(timer);
      if (inflight === controller) inflight = undefined;
    }
  }

  function fail(error: unknown, timeout: boolean): void {
    const described = timeout
      ? { error: `${timing.batchTimeoutMs / 1000} 秒内未完成`, errorType: 'timeout' }
      : (({ error: text, errorType }) => ({ error: text, errorType }))(
          describeFailure(error, redact),
        );
    failure = described.error;
    pendingWork = true;
    endRound({ ...described, ...connectDetail(error, redact) });
    // 等着再试以后服务可能已经好了：一批的大小从头来，不从减半以后的慢慢爬
    batchSize = timing.batchSize;
    streak = 0;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      kick();
    }, retryDelay);
    retryTimer.unref?.();
    retryDelay = Math.min(retryDelay * 2, timing.retryMaxMs);
  }

  /** 一个会话要切的段切好（见 Dirty）；全部切的时候，库里不是结束的段的块删掉 */
  async function planConversation(conversationId: string, work: Dirty): Promise<void> {
    const store = await storage.openConversation(conversationId);
    const segments = await store.segments();
    if (closed) return;
    if (segments.length > 0) currentStart.set(conversationId, segments.at(-1)!.startSeq);
    const finished = segments.slice(0, -1).map((segment, index) => ({
      start: segment.startSeq,
      end: segments[index + 1]!.startSeq,
    }));
    let targets = finished;
    if (work.all) {
      // 按段找、按段删：一次读出一个会话的全部块，10 万条的会话要占住事件循环几十毫秒
      const starts = new Set(finished.map(({ start }) => start));
      for (const segment of db.vectors.segments(conversationId)) {
        if (starts.has(segment)) continue;
        db.vectors.remove(db.vectors.chunks(conversationId, segment).map(({ id }) => id));
      }
    } else {
      const wanted = new Set<number>();
      if (work.recent) {
        const planned = new Set(db.vectors.segments(conversationId));
        for (const { start } of finished) if (!planned.has(start)) wanted.add(start);
        if (finished.length > 0) wanted.add(finished.at(-1)!.start);
      }
      for (const seq of work.seqs) {
        const segment = finished.find(({ start, end }) => seq >= start && seq < end);
        if (segment) wanted.add(segment.start);
      }
      targets = finished.filter(({ start }) => wanted.has(start));
    }
    for (const segment of targets) {
      await yieldNow();
      if (closed) return;
      await planSegment(conversationId, segment);
    }
  }

  /** 一段照检索表切好，和存着的比：多的删掉（连同向量），少的加上 */
  async function planSegment(
    conversationId: string,
    { start, end }: { start: number; end: number },
  ): Promise<void> {
    const rows: HistoryRow[] = [];
    for (let from = start; ;) {
      const page = db.rows(conversationId, { from, before: end }, 'asc', timing.rowsPerRead);
      rows.push(...page);
      if (page.length < timing.rowsPerRead) break;
      from = page.at(-1)!.seq + 1;
      await yieldNow();
      if (closed) return;
    }
    const key = (chunk: Pick<Chunk, 'first' | 'last' | 'assistant' | 'hash'>) =>
      `${chunk.first}:${chunk.last}:${chunk.assistant ? 1 : 0}:${chunk.hash}`;
    const wanted = new Map(chunksOf(rows).map((chunk) => [key(chunk), chunk]));
    const stale: number[] = [];
    for (const chunk of db.vectors.chunks(conversationId, start)) {
      if (wanted.has(key(chunk))) wanted.delete(key(chunk));
      else stale.push(chunk.id);
    }
    db.vectors.remove(stale);
    db.vectors.add(
      conversationId,
      start,
      [...wanted.values()].map(({ first, last, assistant, hash }) => ({
        first,
        last,
        assistant,
        hash,
      })),
    );
    if (wanted.size > 0) pendingWork = true;
  }

  return {
    rowChanged(conversationId, seq) {
      if (closed || !config()) return;
      const start = currentStart.get(conversationId);
      if (start !== undefined && seq >= start) return;
      markDirty(conversationId, { seq });
      kick();
    },
    conversationChanged(conversationId) {
      if (closed || !config()) return;
      currentStart.delete(conversationId);
      markDirty(conversationId, { recent: true });
      kick();
    },
    start() {
      if (closed) return;
      started = true;
      fullPlan = true;
      pendingWork = true;
      kick();
    },
    configChanged() {
      if (closed) return;
      const key = keyOf(config());
      if (key === lastKey) return;
      // 从未启用变成启用：从头切一遍（未启用时什么都没切）
      if (lastKey === '' && started) fullPlan = true;
      lastKey = key;
      pendingWork = true;
      // 换了服务或模型：一批的大小从头来
      batchSize = timing.batchSize;
      streak = 0;
      inflight?.abort(superseded);
      clearTimeout(retryTimer);
      retryTimer = undefined;
      retryDelay = timing.retryFirstMs;
      failure = undefined;
      kick();
    },
    retryNow() {
      if (closed) return;
      clearTimeout(retryTimer);
      retryTimer = undefined;
      retryDelay = timing.retryFirstMs;
      kick();
    },
    status() {
      const current = config();
      if (!current) return { state: 'disabled' };
      const { total, done, skipped } = counts(current.fingerprint);
      const extra = skipped > 0 ? { skipped } : {};
      if (failure !== undefined && retryTimer) {
        return { state: 'failed', error: failure, done, total, ...extra };
      }
      // 对账做完、后台开始切之前也算正在算（不然一开始是「可用、0 个片段」）
      if (!started || planning || fullPlan || dirty.size > 0 || done < total) {
        return { state: 'computing', done, total, ...extra };
      }
      return { state: 'ready', total, ...extra };
    },
    async idle() {
      while (pumping) await pumping;
    },
    close() {
      if (closed) return;
      closed = true;
      inflight?.abort(closing);
      clearTimeout(retryTimer);
      retryTimer = undefined;
    },
  };
}
