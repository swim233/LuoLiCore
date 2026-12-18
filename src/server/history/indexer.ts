import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Logger, Storage } from '../../core/index.js';
import type { StorageChange } from '../observed-storage.js';
import { createEmbed, type Embed, type EmbeddingConfig } from './embedding.js';
import { rowOf, type HistoryRow } from './rows.js';
import {
  openSearchDb,
  sameRow,
  type FindOptions,
  type HistoryReader,
  type SearchDb,
} from './search-db.js';
import { createSemanticSearch, type SemanticSearch, type SemanticTiming } from './semantic.js';
import { createVectorWorker, type VectorStatus, type VectorTiming } from './vectors.js';

// 检索历史消息的索引（search.db）怎么跟着核心的消息走：
// - 同步：核心服务包存储的那一层通知（消息的写入、编辑）也交给这里。按收到的先后一条一条做，每次读出那条消息此刻
//   的样子，算出该有的那一行，增、改或删。出错只记一行 warn，不重试，下次启动的对账补上；不影响写入、回复、面板。
// - 对账：启动以后在后台把所有会话对一遍。经核心存储从新到旧分批读出消息，和表里的比：缺的补上，不一样的改掉，
//   表里有、存储里已经没有或已经不该进表的删掉。批与批之间让出事件循环，一批的同步工作按约 15 毫秒定条数。
// - 新的不被盖成旧的：对账读出一批以后、写回之前，其中一条可能刚被编辑。通知总在写入以后才来，同步总在通知以后
//   才读，所以对账期间记下每条消息最后一次收到通知的时刻：读这一批之前之后通知过的消息，对账不写、不删，由同步
//   去写（它读到的是新的）。整个会话也是：对账开始以后有通知的会话，不当作已经没有了的会话删掉。
// - 关了以后到来的同步、还没做完的对账静静放弃，不抛错，下次启动对账补上
// - 语义检索的向量（vectors.ts）：同步写了一行、会话切了新段时交给它，对账做完以后它在后台切、算一遍

/** 检索历史消息的索引 */
export type HistoryIndex = {
  /** 存储的通知：消息的写入、编辑排进同步；别的不管 */
  onChange(change: StorageChange): void;
  /** 启动时的对账：所有会话对一遍，结束时记一行 info（出错时一行 warn）。已经在对账时等那一次 */
  reconcile(): Promise<void>;
  /** 在一个会话里找文字里出现某个词的消息，最新的在前（含义见 terms.ts）；关了以后没有结果 */
  find(conversationId: string, word: string, options: FindOptions): HistoryRow[];
  /** 已索引了多少条消息：给了会话时只数它的；关了以后为 0 */
  count(conversationId?: string): number;
  /** 检索历史消息的两个工具读检索表用的；关了以后为 undefined */
  reader(): HistoryReader | undefined;
  /** 检索的语义这一路（search_history 用）：算查询的向量、和这个会话的片段比 */
  semantic: SemanticSearch;
  /** 语义检索的向量：设置改了、测试连接成功时叫它重来；面板要的状态；测试里等它做完 */
  vectors: {
    configChanged(): void;
    retryNow(): void;
    /** 已索引多少条消息、向量的状态；关了以后为 undefined */
    status(): { messages: number; vectors: VectorStatus } | undefined;
    idle(): Promise<void>;
  };
  /** 已经收到的通知都同步完（测试用） */
  settled(): Promise<void>;
  /** 关掉 search.db。之后的通知不做，进行中的对账在下一次读完、写之前停下 */
  close(): void;
};

/** 对账一批的同步工作照这个时长定条数（毫秒） */
const batchTargetMs = 15;
const minBatch = 32;
const maxBatch = 4000;
/** 对账删一个区间里多余的行（不对着存储比的那几段）时，一次删多少行 */
const clearChunk = 500;

/**
 * 写了 rows 行以后，全文索引合并多少页（见 SearchDb 的 merge）。实测一行约写三分之一页，给一半页再加一点就跟得上，
 * 每次合并的用时有上限，不像 FTS5 自己合并那样偶尔占住很久
 */
const mergePagesFor = (rows: number) => 16 + rows / 2;

/**
 * 打开 search.db（所在的目录没有时先建）并建索引。打不开（坏了、没有权限、不是 SQLite 文件、是别的程序的库）时
 * 记一行 error，返回出错的原因：核心服务照常启动，只是这次运行没有索引。表结构的版本不一样、清掉重建了时记一行 info
 */
export function openHistoryIndex(options: {
  path: string;
  storage: Storage;
  logger: Logger;
  embedding?: EmbeddingOptions;
}): { ok: true; index: HistoryIndex } | { ok: false; error: string } {
  const { path, logger } = options;
  let db: SearchDb;
  try {
    mkdirSync(dirname(path), { recursive: true });
    db = openSearchDb(path);
  } catch (error) {
    const reason = (error as Error).message;
    logger.error({ path, error: reason }, 'search.open_failed');
    return { ok: false, error: reason };
  }
  if (db.cleared !== undefined) {
    logger.info({ path, from: db.cleared }, 'search.cleared');
  }
  return { ok: true, index: createHistoryIndex({ ...options, db }) };
}

/** 语义检索的向量服务：此刻的配置（没有时未启用）；请求的办法、失败原因里抹密钥、几个数，测试里换 */
export type EmbeddingOptions = {
  config: () => EmbeddingConfig | undefined;
  embed?: Embed;
  redact?: (text: string) => string;
  timing?: VectorTiming;
  semanticTiming?: SemanticTiming;
};

/** 在打开了的 search.db 上建索引：同步与对账（见文件开头），语义检索的向量（不给 embedding 时未启用） */
export function createHistoryIndex({
  db,
  storage,
  logger,
  embedding,
}: {
  db: SearchDb;
  storage: Storage;
  logger: Logger;
  embedding?: EmbeddingOptions;
}): HistoryIndex {
  let closed = false;
  const config = embedding?.config ?? (() => undefined);
  const embed = embedding?.embed ?? createEmbed();
  const vectors = createVectorWorker({
    db,
    storage,
    logger,
    config,
    embed,
    ...(embedding?.redact ? { redact: embedding.redact } : {}),
    ...(embedding?.timing ? { timing: embedding.timing } : {}),
  });
  const semantic = createSemanticSearch({
    db,
    config,
    embed,
    ...(embedding?.redact ? { redact: embedding.redact } : {}),
    ...(embedding?.semanticTiming ? { timing: embedding.semanticTiming } : {}),
  });
  let queue: Promise<void> = Promise.resolve();
  // 通知的计数：对账期间每条消息、每个会话最后一次收到通知时的计数
  let tick = 0;
  let reconciling: Promise<void> | undefined;
  const touchedMessages = new Map<string, number>();
  const touchedConversations = new Map<string, number>();
  const messageKey = (conversationId: string, messageId: string) =>
    `${conversationId}\u0000${messageId}`;
  /** 这条消息在 mark 之后收到过通知：对账不动它，由同步去写 */
  const touchedAfter = (conversationId: string, messageId: string, mark: number) =>
    (touchedMessages.get(messageKey(conversationId, messageId)) ?? 0) > mark;

  /** 这一行该是 desired（undefined 是不该有）：照库里此刻的比，一样时不写。返回做了什么 */
  const apply = (
    conversationId: string,
    seq: number,
    desired: HistoryRow | undefined,
    current = db.row(conversationId, seq),
  ): 'added' | 'updated' | 'deleted' | undefined => {
    if (!desired) {
      if (!current) return undefined;
      db.remove(conversationId, seq);
      return 'deleted';
    }
    if (current && sameRow(current, desired)) return undefined;
    db.put(desired);
    return current ? 'updated' : 'added';
  };

  async function sync(conversationId: string, messageId: string): Promise<void> {
    if (closed) return;
    try {
      const store = await storage.openConversation(conversationId);
      const entry = await store.entry(messageId);
      // 读完到写之间不让出：这里写的就是此刻存储里的样子
      if (closed || !entry) return;
      if (apply(conversationId, entry.seq, rowOf(conversationId, entry))) {
        db.merge(mergePagesFor(1));
        vectors.rowChanged(conversationId, entry.seq);
      }
    } catch (error) {
      if (closed) return;
      logger.warn(
        { conversationId, messageId, error: (error as Error).message },
        'search.sync_failed',
      );
    }
  }

  type Stats = { messages: number; added: number; updated: number; deleted: number };

  /** 让出事件循环 */
  const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

  /**
   * 删掉一个会话里序号在 [from, before) 的行（不对着存储比的那几段：存储里最新的一条之后、最早的一条之前），mark 之后
   * 收到过通知的不删。分几次删，每次之前让出（接在一批对账后面时也不连着占住）
   */
  async function clearRange(
    conversationId: string,
    range: { from: number; before?: number },
    mark: number,
    stats: Stats,
  ): Promise<void> {
    let before = range.before;
    for (;;) {
      await yieldNow();
      if (closed) return;
      const rows = db.rows(
        conversationId,
        { from: range.from, ...(before === undefined ? {} : { before }) },
        'desc',
        clearChunk,
      );
      if (rows.length === 0) return;
      let removed = 0;
      db.transaction(() => {
        for (const row of rows) {
          if (touchedAfter(conversationId, row.messageId, mark)) continue;
          db.remove(conversationId, row.seq);
          removed++;
        }
      });
      stats.deleted += removed;
      if (removed > 0) db.merge(mergePagesFor(removed));
      if (rows.length < clearChunk) return;
      before = rows.at(-1)!.seq;
    }
  }

  // 一批读多少条：照上一批的用时调，跨会话接着用
  let batch = 256;
  /** 一条的用时（毫秒），按最近几批平滑过：一批的用时忽高忽低（合并、机器忙），直接照上一批定条数会来回摆 */
  let msPerMessage: number | undefined;

  /** 对一个会话：从新到旧分批读出消息，每批和表里同一段序号的行比 */
  async function reconcileConversation(conversationId: string, stats: Stats): Promise<void> {
    const store = await storage.openConversation(conversationId);
    // 这一批对着比的序号区间的上界（不含）：第一批是最新的一条之后，之后是上一批最早的那一条
    let upper: number | undefined;
    for (;;) {
      await yieldNow();
      if (closed) return;
      const mark = tick;
      const started = performance.now();
      const page = await store.page({
        ...(upper === undefined ? {} : { before: upper }),
        limit: batch,
      });
      // 读完到写完之间不让出（见文件开头）
      if (closed) return;
      const { entries } = page;
      if (entries.length === 0) {
        // 这个会话没有消息：表里它的行都是多余的
        await clearRange(
          conversationId,
          { from: 0, ...(upper === undefined ? {} : { before: upper }) },
          mark,
          stats,
        );
        return;
      }
      const lower = entries[0]!.seq;
      const newest = entries.at(-1)!.seq;
      const before = upper ?? newest + 1;
      const current = new Map(
        db.rows(conversationId, { from: lower, before }, 'desc').map((row) => [row.seq, row]),
      );
      let written = 0;
      db.transaction(() => {
        for (const entry of entries) {
          stats.messages++;
          const existing = current.get(entry.seq);
          current.delete(entry.seq);
          if (touchedAfter(conversationId, entry.message.id, mark)) continue;
          const done = apply(conversationId, entry.seq, rowOf(conversationId, entry), existing);
          if (done) {
            stats[done]++;
            written++;
          }
        }
        // 这一段里存储没有的序号
        for (const stale of current.values()) {
          if (touchedAfter(conversationId, stale.messageId, mark)) continue;
          db.remove(conversationId, stale.seq);
          stats.deleted++;
          written++;
        }
      });
      if (written > 0) db.merge(mergePagesFor(written));
      const elapsed = performance.now() - started;
      const sample = elapsed / entries.length;
      msPerMessage = msPerMessage === undefined ? sample : msPerMessage * 0.7 + sample * 0.3;
      // 一次最多涨一半（跨会话接着用，下一个会话可能贵得多）
      batch = Math.round(
        Math.min(maxBatch, batch * 1.5, Math.max(minBatch, batchTargetMs / msPerMessage)),
      );
      // 存储里最新的一条之后的行（第一批时）、最早的一条之前的行（最后一批时）
      if (upper === undefined) await clearRange(conversationId, { from: newest + 1 }, mark, stats);
      if (!page.hasMore) {
        await clearRange(conversationId, { from: 0, before: lower }, mark, stats);
        return;
      }
      upper = lower;
    }
  }

  async function reconcileAll(): Promise<void> {
    const started = performance.now();
    const stats: Stats = { messages: 0, added: 0, updated: 0, deleted: 0 };
    try {
      const mark = tick;
      const overviews = await storage.overviews({ textChars: 0 });
      for (const { id } of overviews) {
        if (closed) return;
        await reconcileConversation(id, stats);
      }
      if (closed) return;
      // 存储里已经没有的会话（换过数据库）：对账开始以后收到过通知的不算
      const present = new Set(overviews.map(({ id }) => id));
      for (const conversationId of db.conversations()) {
        if (closed) return;
        if (present.has(conversationId)) continue;
        if ((touchedConversations.get(conversationId) ?? 0) > mark) continue;
        await clearRange(conversationId, { from: 0 }, mark, stats);
        if (closed) return;
        db.forget(conversationId);
      }
      if (closed) return;
      logger.info(
        {
          conversations: overviews.length,
          ...stats,
          ms: Math.round(performance.now() - started),
        },
        'search.reconciled',
      );
    } catch (error) {
      if (closed) return;
      logger.warn(
        { error: (error as Error).message, ms: Math.round(performance.now() - started) },
        'search.reconcile_failed',
      );
    }
  }

  return {
    onChange(change) {
      if (closed) return;
      if (change.type === 'conversation') vectors.conversationChanged(change.conversationId);
      if (change.type !== 'message') return;
      const { conversationId, messageId } = change;
      tick++;
      if (reconciling) {
        touchedMessages.set(messageKey(conversationId, messageId), tick);
        touchedConversations.set(conversationId, tick);
      }
      queue = queue.then(() => sync(conversationId, messageId));
    },
    reconcile() {
      if (closed) return Promise.resolve();
      reconciling ??= reconcileAll().finally(() => {
        reconciling = undefined;
        touchedMessages.clear();
        touchedConversations.clear();
        vectors.start();
      });
      return reconciling;
    },
    find(conversationId, word, options) {
      return closed ? [] : db.find(conversationId, word, options);
    },
    count(conversationId) {
      return closed ? 0 : db.indexed(conversationId);
    },
    reader: () => (closed ? undefined : db),
    semantic,
    vectors: {
      configChanged: () => vectors.configChanged(),
      retryNow: () => vectors.retryNow(),
      status: () => (closed ? undefined : { messages: db.indexed(), vectors: vectors.status() }),
      idle: () => vectors.idle(),
    },
    settled: () => queue,
    close() {
      if (closed) return;
      closed = true;
      vectors.close();
      semantic.clear();
      db.close();
    },
  };
}
