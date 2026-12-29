import { errorKind } from '../../core/index.js';
import { describeFailure } from '../settings/connection.js';
import {
  connectDetail,
  normalized,
  withPrefix,
  type Embed,
  type EmbeddingConfig,
} from './embedding.js';
import type { AuthorFilter, SearchDb } from './search-db.js';

// 检索历史消息的语义这一路（docs/behavior/history.md「语义检索通道」）：把 query 加上查询前缀算一次向量，和这个会话里
// 此刻的配置算的、在当前段之前的全部片段的向量逐条比（都归一化了，点积就是余弦），照分数从高到低排。不设分数线，
// 不和字面那一路合成一个排名（调研里分数挤在一起，合并名次反而变差）。
//
// 向量读出来是最慢的一步，所以按会话缓存在内存里：一个会话的全部片段的位置、时间和一块连续的 Float32Array。块、
// 向量变了（search.db 给的记号换了）、配置换了时作废，下一次检索重读。缓存合计不超过 cacheBytes，超了先丢最久没用
// 的；一个会话 30 分钟没检索也丢掉。读、比都分小份做，之间让出事件循环。

/**
 * 语义这一路这一次用不了的原因：未启用、查询的向量超时、出错（连不上、服务报错、维数对不上、读库或比对出错）、这个会话
 * 还没有向量
 */
export type SemanticUnavailable = 'disabled' | 'timeout' | 'error' | 'empty';

/** 排好的一个片段：序号区间、是不是她的回复块、分数 */
export type RankedChunk = { first: number; last: number; assistant: boolean; score: number };

/** 用不了时：原因、一句说明（error，抹了密钥）；连不上、读库或比对出错时另带原始的原因（cause，只记日志） */
export type SemanticOutcome =
  | { ok: true; ranked: RankedChunk[] }
  | { ok: false; reason: SemanticUnavailable; error?: string; cause?: string };

/** 筛哪些片段：落在 before（当前段开始的序号）之前；和 [since, until) 有交集；有这个人的消息 */
export type SemanticFilter = {
  before: number;
  since?: number;
  until?: number;
  author?: AuthorFilter;
};

export type SemanticSearch = {
  /**
   * 算 query 的向量，和这个会话的片段比，照分数从高到低给出筛过的片段，最多 limit 个。query 已去掉首尾空白
   */
  query(
    conversationId: string,
    query: string,
    filter: SemanticFilter,
    limit: number,
    signal: AbortSignal,
  ): Promise<SemanticOutcome>;
  /** 缓存此刻占了多少字节、几个会话（测量用） */
  cached(): { bytes: number; conversations: number };
  /** 丢掉全部缓存，之后照常能用 */
  clear(): void;
};

/** 检索的几个数（测试里改小） */
export type SemanticTiming = {
  /** 查询的向量最长等多久（毫秒） */
  queryTimeoutMs: number;
  /** 缓存合计最多多少字节 */
  cacheBytes: number;
  /** 一个会话多久没检索就丢掉它的缓存（毫秒） */
  idleMs: number;
  /** 读向量时一次读多少块（读完让出一次） */
  pageSize: number;
  /** 比的时候比多少块让出一次 */
  scoreSlice: number;
};

export const semanticTiming: SemanticTiming = {
  queryTimeoutMs: 5000,
  cacheBytes: 160 * 1024 * 1024,
  idleMs: 30 * 60_000,
  pageSize: 1000,
  scoreSlice: 8000,
};

/** 一个会话缓存着的片段：第 i 块的位置、时间（没有时为 NaN）、向量在 matrix 里的第 i 行 */
type Entry = {
  fingerprint: string;
  stamp: string;
  count: number;
  dims: number;
  first: Int32Array;
  last: Int32Array;
  assistant: Uint8Array;
  firstAt: Float64Array;
  lastAt: Float64Array;
  matrix: Float32Array;
  bytes: number;
  timer?: ReturnType<typeof setTimeout>;
};

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));
const queryTimedOut = new Error('timeout');

export function createSemanticSearch({
  db,
  config,
  embed,
  redact = (text) => text,
  timing = semanticTiming,
}: {
  db: SearchDb;
  config: () => EmbeddingConfig | undefined;
  embed: Embed;
  redact?: (text: string) => string;
  timing?: SemanticTiming;
}): SemanticSearch {
  /** 照最近用过的先后排（Map 的次序：最近的在后面） */
  const cache = new Map<string, Entry>();
  const loading = new Map<string, Promise<Entry | undefined>>();
  let bytes = 0;

  const forget = (conversationId: string) => {
    const entry = cache.get(conversationId);
    if (!entry) return;
    clearTimeout(entry.timer);
    cache.delete(conversationId);
    bytes -= entry.bytes;
  };

  const remember = (conversationId: string, entry: Entry) => {
    forget(conversationId);
    if (entry.bytes > timing.cacheBytes) return;
    while (bytes + entry.bytes > timing.cacheBytes) {
      const oldest = cache.keys().next();
      if (oldest.done) break;
      forget(oldest.value);
    }
    cache.set(conversationId, entry);
    bytes += entry.bytes;
    touch(conversationId, entry);
  };

  /** 用了一次：排到最后，30 分钟没用就丢掉 */
  const touch = (conversationId: string, entry: Entry) => {
    cache.delete(conversationId);
    cache.set(conversationId, entry);
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => forget(conversationId), timing.idleMs);
    entry.timer.unref?.();
  };

  /** 一个会话此刻配置的全部片段和向量：缓存里的还能用就用，不然分页读出来 */
  async function entryOf(conversationId: string, fingerprint: string): Promise<Entry | undefined> {
    const stamp = db.vectors.stamp(conversationId);
    const cached = cache.get(conversationId);
    if (cached && cached.fingerprint === fingerprint && cached.stamp === stamp) {
      touch(conversationId, cached);
      return cached;
    }
    const key = `${conversationId}\u0000${fingerprint}\u0000${stamp}`;
    let pending = loading.get(key);
    if (!pending) {
      pending = load(conversationId, fingerprint, stamp).finally(() => loading.delete(key));
      loading.set(key, pending);
    }
    return pending;
  }

  async function load(
    conversationId: string,
    fingerprint: string,
    stamp: string,
  ): Promise<Entry | undefined> {
    const total = db.vectors.vectorCount(conversationId, fingerprint);
    if (total === 0) return undefined;
    let entry: Entry | undefined;
    let count = 0;
    for (let after = 0; count < total;) {
      const page = db.vectors.vectorPage(conversationId, fingerprint, after, timing.pageSize);
      if (page.length === 0) break;
      for (const row of page) {
        const dims = row.vector.byteLength / 4;
        entry ??= {
          fingerprint,
          stamp,
          count: 0,
          dims,
          first: new Int32Array(total),
          last: new Int32Array(total),
          assistant: new Uint8Array(total),
          firstAt: new Float64Array(total),
          lastAt: new Float64Array(total),
          matrix: new Float32Array(total * dims),
          bytes: 0,
        };
        // 同一份配置的维数都一样；对不上的（不该有）不要
        if (dims !== entry.dims || count >= total) continue;
        entry.first[count] = row.first;
        entry.last[count] = row.last;
        entry.assistant[count] = row.assistant ? 1 : 0;
        entry.firstAt[count] = row.firstAt ?? Number.NaN;
        entry.lastAt[count] = row.lastAt ?? Number.NaN;
        entry.matrix.set(
          new Float32Array(row.vector.buffer, row.vector.byteOffset, dims),
          count * dims,
        );
        count++;
      }
      after = page.at(-1)!.id;
      if (page.length < timing.pageSize) break;
      await yieldNow();
    }
    if (!entry || count === 0) return undefined;
    entry.count = count;
    entry.bytes =
      entry.matrix.byteLength +
      entry.first.byteLength * 2 +
      entry.assistant.byteLength +
      entry.firstAt.byteLength * 2;
    // 读的时候又写了（后台正在算）：这一次照读到的用，不进缓存，下一次重读
    if (db.vectors.stamp(conversationId) === stamp) remember(conversationId, entry);
    return entry;
  }

  /** 算查询的向量：一次请求，不重试，最长 queryTimeoutMs；工具被中止时跟着中止 */
  async function queryVector(
    current: EmbeddingConfig,
    query: string,
    signal: AbortSignal,
  ): Promise<
    | { ok: true; vector: Float32Array }
    | { ok: false; reason: 'timeout' | 'error'; error: string; cause?: string }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(queryTimedOut), timing.queryTimeoutMs);
    const onAbort = () => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const [vector] = await embed(
        current,
        [withPrefix(current.queryPrefix, query)],
        controller.signal,
      );
      const unit = vector && normalized(vector);
      if (!unit) return { ok: false, reason: 'error', error: '返回的不是向量' };
      return { ok: true, vector: unit };
    } catch (error) {
      if (controller.signal.reason === queryTimedOut) {
        return {
          ok: false,
          reason: 'timeout',
          error: `${timing.queryTimeoutMs / 1000} 秒内未完成`,
        };
      }
      return {
        ok: false,
        reason: 'error',
        error: describeFailure(error, redact).error,
        ...connectDetail(error, redact),
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  /** 筛、比、排：分数从高到低（一样时新的在前），最多 limit 个 */
  async function rank(
    conversationId: string,
    entry: Entry,
    vector: Float32Array,
    filter: SemanticFilter,
    limit: number,
  ): Promise<RankedChunk[]> {
    const { count, dims, matrix, first, last, assistant, firstAt, lastAt } = entry;
    const { before, since, until, author } = filter;
    // 发言人：她的回复对应她的回复块；别人是片段里有这个人的消息（序号从小到大，二分找）
    const people =
      author !== undefined && author !== 'assistant'
        ? Int32Array.from(db.seqs(conversationId, { before, author }))
        : undefined;
    // 读一个人的全部序号要十几毫秒（10 万条的会话里），读完让出一次
    if (people) await yieldNow();
    const hasPerson = (from: number, to: number) => {
      if (!people) return true;
      let low = 0;
      let high = people.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (people[mid]! < from) low = mid + 1;
        else high = mid;
      }
      return low < people.length && people[low]! <= to;
    };
    const timed = since !== undefined || until !== undefined;
    const kept = new Int32Array(count);
    const scores = new Float32Array(count);
    let n = 0;
    for (let start = 0; start < count; start += timing.scoreSlice) {
      if (start > 0) await yieldNow();
      const end = Math.min(count, start + timing.scoreSlice);
      for (let i = start; i < end; i++) {
        if (last[i]! >= before) continue;
        if (
          author === 'assistant'
            ? assistant[i] !== 1
            : people && (assistant[i] === 1 || !hasPerson(first[i]!, last[i]!))
        ) {
          continue;
        }
        if (timed) {
          // 片段覆盖的时间：第一条到最后一条，缺一头时用另一头，都没有时不算
          const from = Number.isNaN(firstAt[i]!) ? lastAt[i]! : firstAt[i]!;
          const to = Number.isNaN(lastAt[i]!) ? firstAt[i]! : lastAt[i]!;
          if (Number.isNaN(from)) continue;
          if (since !== undefined && to < since) continue;
          if (until !== undefined && from >= until) continue;
        }
        let dot = 0;
        const offset = i * dims;
        for (let d = 0; d < dims; d++) dot += matrix[offset + d]! * vector[d]!;
        kept[n] = i;
        scores[i] = dot;
        n++;
      }
    }
    await yieldNow();
    const order = kept
      .subarray(0, n)
      .sort((a, b) => scores[b]! - scores[a]! || first[b]! - first[a]!);
    return Array.from(order.subarray(0, limit), (i) => ({
      first: first[i]!,
      last: last[i]!,
      assistant: assistant[i] === 1,
      score: scores[i]!,
    }));
  }

  /**
   * 读库、比对出错时的说明和原始的原因。原因写类别和错误码；SQLite 的错另写它自己的说明，别的错（多半是程序写错了）、
   * 错误里面带着的原因都不写：说明里可能带着查询、片段的文字，日志不记这些
   */
  function readFailure(error: unknown): { error: string; cause: string } {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    const isCode = typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code);
    const kind = isCode ? `${errorKind(error)} ${code}` : errorKind(error);
    if (code === 'ERR_SQLITE_ERROR') {
      const { message } = error as Error;
      return { error: describeFailure(error, redact).error, cause: redact(`${kind}: ${message}`) };
    }
    return { error: '读取或比对向量时出错', cause: kind };
  }

  return {
    async query(conversationId, query, filter, limit, signal) {
      const current = config();
      if (!current) return { ok: false, reason: 'disabled' };
      try {
        if (db.vectors.vectorCount(conversationId, current.fingerprint) === 0) {
          return { ok: false, reason: 'empty' };
        }
        // 查询的向量和读缓存同时做
        const [asked, entry] = await Promise.all([
          queryVector(current, query, signal),
          entryOf(conversationId, current.fingerprint),
        ]);
        if (!asked.ok) {
          return {
            ok: false,
            reason: asked.reason,
            error: asked.error,
            ...(asked.cause === undefined ? {} : { cause: asked.cause }),
          };
        }
        if (!entry) return { ok: false, reason: 'empty' };
        if (asked.vector.length !== entry.dims) {
          return { ok: false, reason: 'error', error: '查询的向量和存着的维数不一致' };
        }
        return { ok: true, ranked: await rank(conversationId, entry, asked.vector, filter, limit) };
      } catch (error) {
        // 请求的错 queryVector 自己接住了，到这里的是读库、比对的。不分是什么错都接：语义是附加的一路，它坏了，
        // 字面查到的照样给她
        return { ok: false, reason: 'error', ...readFailure(error) };
      }
    },
    cached: () => ({ bytes, conversations: cache.size }),
    clear() {
      for (const conversationId of [...cache.keys()]) forget(conversationId);
    },
  };
}
