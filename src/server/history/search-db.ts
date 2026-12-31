import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite';
import { transaction } from '../../core/index.js';
import type { HistoryRow } from './rows.js';
import { foldCase, matchQueryOf, termsOf } from './terms.js';

// search.db：核心服务检索历史消息用的库（默认数据库所在目录下的 search.db，LUOLI_SEARCH_DB）。一张检索表（一条
// 消息一行，见 rows.ts）和它的全文索引。它是从核心的消息完全算得出来的索引，不是正本：表结构的版本和程序的不一样
// （旧的、新的都算）就清掉重建，不写逐版迁移；删掉文件，下次启动从空的建起（由对账补全，见 indexer.ts）。
//
// 每一行的整数主键是「会话的编号 × 2^32 + 序号」：会话的编号是这个库自己给的（conversations 表）。这样一个会话的
// 消息在表里、在全文索引里都挨在一起、按序号排好：在一个会话里从新到旧找只走这一段，全文索引也能按主键的区间和
// 倒序取，不用连表以后再排序。2^32 个序号、2^21 个会话以内主键不超过 JS 能精确表示的整数。
//
// 全文索引是 FTS5 的外部内容表，内容是一个视图：检索表的文字经 search_terms()（JS 里切两字一组，见 terms.ts）
// 换出来的那份。所以切好的字不另存；增、删、改由检索表上的触发器同步，FTS5 的 integrity-check 能逐行对上。
//
// 语义检索的块（见 chunks.ts）和它们的向量也在这里：块只存位置和文字的指纹（文字随时能从检索表算出来），向量一块、
// 一份配置一行，存归一化以后的 float32（普通表的 BLOB 列；不建成 WITHOUT ROWID，那样每行都溢出一页）。服务拒了
// 内容的块按配置另记一张表，这份配置不再试。
// search_terms() 每次打开时注册，没注册时写不了这个库

/** 程序的表结构版本，存在 user_version；和文件里的不一样就清掉重建。改了表、索引、切字的办法都要加一 */
export const schemaVersion = 2;

/** 认得出是检索数据库：application_id（'LLSH'）。不是 0 又不是它、或者不是空库却没有它的文件，不认、不动 */
const applicationId = 0x4c4c5348;

const seqSpan = 2 ** 32;

const schema = `
-- 会话的编号（主键的高位）：第一次写这个会话的消息时给
CREATE TABLE conversations (
  key INTEGER PRIMARY KEY,
  id  TEXT NOT NULL UNIQUE                  -- 核心的会话 id
);
-- 检索表：一条消息一行（见 rows.ts）
CREATE TABLE messages (
  id              INTEGER PRIMARY KEY,      -- 会话的编号 × 2^32 + 序号
  conversation    INTEGER NOT NULL,         -- conversations.key
  seq             INTEGER NOT NULL,
  message_id      TEXT NOT NULL,
  at              INTEGER,                  -- 消息自带的时间，毫秒；读不出来时为 NULL
  kind            TEXT NOT NULL,            -- user、assistant、event
  event           TEXT,                     -- 事件的类型
  plugin          TEXT,                     -- 插件事件的插件名
  author_name     TEXT,
  author_uid      TEXT,
  reply_name      TEXT,
  reply_uid       TEXT,
  reply_assistant INTEGER,                  -- 被回复的是她自己的消息时为 1
  forward_name    TEXT,
  text            TEXT NOT NULL
);
-- 按时间取范围；按发言人筛（uid、名字）。行的主键带在索引里，同一个会话里已经按序号排好
CREATE INDEX messages_at ON messages(conversation, at);
CREATE INDEX messages_author_uid ON messages(conversation, author_uid) WHERE author_uid IS NOT NULL;
CREATE INDEX messages_author_name ON messages(conversation, author_name) WHERE author_name IS NOT NULL;
CREATE VIEW message_terms AS SELECT id, search_terms(text) AS terms FROM messages;
-- 不排相关度（bm25），不存每行的长度（columnsize = 0）
CREATE VIRTUAL TABLE messages_fts USING fts5(
  terms, content = 'message_terms', content_rowid = 'id', tokenize = 'unicode61', columnsize = 0
);
-- 不让 FTS5 在每次写入以后自己合并：成批写入时它合并得不均匀，偶尔一次占住 50 到 100 多毫秒。由写的一方
-- 每次写完调 merge，每次的量有上限（见 SearchDb 的 merge）
INSERT INTO messages_fts (messages_fts, rank) VALUES ('automerge', 0);
CREATE TRIGGER messages_insert AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts (rowid, terms) VALUES (new.id, search_terms(new.text));
END;
CREATE TRIGGER messages_delete AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, terms)
    VALUES ('delete', old.id, search_terms(old.text));
END;
CREATE TRIGGER messages_update AFTER UPDATE OF text ON messages WHEN old.text IS NOT new.text BEGIN
  INSERT INTO messages_fts (messages_fts, rowid, terms)
    VALUES ('delete', old.id, search_terms(old.text));
  INSERT INTO messages_fts (rowid, terms) VALUES (new.id, search_terms(new.text));
END;
-- 语义检索的块：一段（会话的段）里切出来的一小段对话
CREATE TABLE chunks (
  id           INTEGER PRIMARY KEY,
  conversation INTEGER NOT NULL,            -- conversations.key
  segment      INTEGER NOT NULL,            -- 所在的段开始的序号
  first_seq    INTEGER NOT NULL,            -- 覆盖的第一条
  last_seq     INTEGER NOT NULL,            -- 覆盖的最后一条
  assistant    INTEGER NOT NULL,            -- 她的回复块为 1
  hash         TEXT NOT NULL                -- 块的文字的指纹
);
CREATE INDEX chunks_segment ON chunks(conversation, segment);
-- 块的向量：一块、一份配置一行
CREATE TABLE vectors (
  id     INTEGER PRIMARY KEY,
  chunk  INTEGER NOT NULL,                  -- chunks.id
  config TEXT NOT NULL,                     -- 算它的那一份配置的指纹（地址、模型、文档前缀）
  dims   INTEGER NOT NULL,
  vector BLOB NOT NULL                      -- 归一化以后的 float32
);
CREATE UNIQUE INDEX vectors_chunk ON vectors(chunk, config);
CREATE INDEX vectors_config ON vectors(config);
-- 用过的配置和最后一次用的时间：最近的两份的向量留着（改回来直接用），更早的删掉
CREATE TABLE vector_configs (
  config  TEXT PRIMARY KEY,
  used_at INTEGER NOT NULL
);
-- 跳过的块：这份配置下单独发还被服务拒了（内容上的 4xx），这份配置不再试
CREATE TABLE skipped (
  chunk  INTEGER NOT NULL,                  -- chunks.id
  config TEXT NOT NULL,
  status INTEGER NOT NULL,                  -- 拒的时候的状态码
  PRIMARY KEY (chunk, config)
);
CREATE INDEX skipped_config ON skipped(config);
`;

/** 一行在库里的样子（比对用）：除了会话、序号以外的各列，按固定的先后 */
type Columns = readonly [
  messageId: string,
  at: number | null,
  kind: string,
  event: string | null,
  plugin: string | null,
  authorName: string | null,
  authorUid: string | null,
  replyName: string | null,
  replyUid: string | null,
  replyAssistant: number | null,
  forwardName: string | null,
  text: string,
];

function columnsOf(row: HistoryRow): Columns {
  return [
    row.messageId,
    row.at ?? null,
    row.kind,
    row.event?.type ?? null,
    row.event?.plugin ?? null,
    row.author?.name ?? null,
    row.author?.uid ?? null,
    row.replyTo?.name ?? null,
    row.replyTo?.uid ?? null,
    row.replyTo?.assistant ? 1 : null,
    row.forwardFrom ?? null,
    row.text,
  ];
}

/** 两行一样不一样（会话、序号以外的各列） */
export function sameRow(a: HistoryRow, b: HistoryRow): boolean {
  const left = columnsOf(a);
  const right = columnsOf(b);
  return left.every((value, index) => value === right[index]);
}

/**
 * 筛哪些行：序号在 [from, before)（不给的一端不限），时间（毫秒）在 [since, until)（给了时没有时间的行不算），
 * 发言人（见 AuthorFilter）
 */
export type RowFilter = {
  from?: number;
  before?: number;
  since?: number;
  until?: number;
  author?: AuthorFilter;
};

/** 按发言人筛：她的回复；或这几个 uid 的消息，加上没有 uid、显示名是这几个之一的消息 */
export type AuthorFilter = 'assistant' | { uids: readonly string[]; names: readonly string[] };

/** 检索命中的一条：这一行，和给的词里有几个对得上它（见 HistoryReader 的 search） */
export type SearchHit = { row: HistoryRow; matched: number };

/** 一个会话里某个序号之前的行的大概：第一条、最后一条的序号，最早、最晚的时间（毫秒）；一行都没有时都没有 */
export type HistorySpan = {
  firstSeq?: number;
  lastSeq?: number;
  earliest?: number;
  latest?: number;
};

/** 检索历史消息的两个工具读 search.db 用的（只读） */
export type HistoryReader = {
  /** 一个会话里序号在 before 之前的行的大概 */
  span(conversationId: string, before: number): HistorySpan;
  /**
   * 认发言人：先按 uid（和某条消息的发言人 uid 相同），再按显示名（和某条消息的发言人当时的显示名相同）。按名字认
   * 出的是用过这个名字的那几个 uid，加上没有 uid、用这个名字的消息（如 CLI）。只看序号在 before 之前的消息；
   * 认不出时为 undefined
   */
  author(
    conversationId: string,
    text: string,
    before: number,
  ): Exclude<AuthorFilter, 'assistant'> | undefined;
  /** 照 filter 筛出的行，按序号 order（asc 从小到大，desc 从大到小），最多 limit 条（不给时不限） */
  rows(
    conversationId: string,
    filter: RowFilter,
    order: 'asc' | 'desc',
    limit?: number,
  ): HistoryRow[];
  /** 照 filter 筛出的行有几条 */
  count(conversationId: string, filter: RowFilter): number;
  /** 照 filter 筛出的行的序号，从小到大（只要序号，不读整行） */
  seqs(conversationId: string, filter: RowFilter): number[];
  /**
   * 检索：照 filter 筛出的行里，文字里出现给的词（任何一个；含义见 terms.ts）的，最多 limit 条。一个词对得上一行：
   * 出现在它的文字里；或者这个词认得出是某个人（同上面的 author，拿原样的词认），这一行是这个人说的。对得上的词多的
   * 在前，同样多时文字里出现得多的在前，再同样时新的在前。只有人对得上、文字里一个词都没出现的不算。词按 A–Z 折叠以后
   * 相同的算一个；没有词时没有结果
   */
  search(
    conversationId: string,
    words: readonly string[],
    filter: RowFilter,
    limit: number,
  ): SearchHit[];
};

/** 存着的一块（见 chunks.ts）：编号、所在的段、覆盖的序号区间、是不是她的回复块、文字的指纹 */
export type StoredChunk = {
  id: number;
  segment: number;
  first: number;
  last: number;
  assistant: boolean;
  hash: string;
};

/** 语义检索的块和向量（见文件开头） */
export type ChunkStore = {
  /** 一个会话里的块（给了 segment 时只要那一段的），照编号 */
  chunks(conversationId: string, segment?: number): StoredChunk[];
  /** 一个会话里有块的段（开始的序号），从小到大 */
  segments(conversationId: string): number[];
  /**
   * 一个会话的一段里，把 removed 这几块（连同它们的向量、跳过的记录）换成 added 这几块。一起成败：出错时抛错，这一段
   * 照旧，旧的块和向量都在
   */
  replace(
    conversationId: string,
    segment: number,
    removed: readonly number[],
    added: ReadonlyArray<Omit<StoredChunk, 'id' | 'segment'>>,
  ): void;
  /** 删掉几块，连同它们的向量、跳过的记录 */
  remove(ids: readonly number[]): void;
  /** 编号大于 after、还没有这份配置的向量、也没有被跳过的块，照编号，最多 limit 块；带着所在的会话 */
  pending(
    config: string,
    after: number,
    limit: number,
  ): Array<StoredChunk & { conversationId: string }>;
  /** 存一块的向量（这份配置的已有时换掉）。vector 要已经归一化 */
  put(chunk: number, config: string, vector: Float32Array): void;
  /** 记下这份配置下跳过一块（服务拒了它的内容）：status 是拒的时候的状态码 */
  skip(chunk: number, config: string, status: number): void;
  /** 这份配置下：要算的有几块（跳过的不算）、其中几块有向量、跳过了几块 */
  counts(config: string): { total: number; done: number; skipped: number };
  /** 记下这份配置此刻在用；返回该删的配置（最近用的两份以外的） */
  use(config: string, at: number): string[];
  /** 删掉一份配置的向量，一次最多 limit 行；删完时连配置、它跳过的记录也去掉。返回这次删了几行 */
  drop(config: string, limit: number): number;
  /**
   * 一个会话的块和向量变没变的记号：这个会话的块、向量、跳过的记录每写一次（或删掉一份配置）就换一个。只在这次运行
   * 的内存里，给检索时的缓存认它还能不能用
   */
  stamp(conversationId: string): string;
  /** 一个会话里有几块有这份配置的向量 */
  vectorCount(conversationId: string, config: string): number;
  /**
   * 一个会话里有这份配置的向量的块，编号大于 after，照编号，最多 limit 块：位置、她的回复块与否、第一条和最后一条
   * 的时间（毫秒；没有时为 undefined）、向量（float32 的字节，和存的时候一样）
   */
  vectorPage(
    conversationId: string,
    config: string,
    after: number,
    limit: number,
  ): Array<{
    id: number;
    first: number;
    last: number;
    assistant: boolean;
    firstAt?: number;
    lastAt?: number;
    vector: Uint8Array;
  }>;
};

export type SearchDb = HistoryReader & {
  /**
   * 打开时表结构的版本和程序的不一样（旧的、新的都算）、清掉重建了：文件里原来的版本。新建的、版本相同的没有
   */
  readonly cleared?: number;
  /** 语义检索的块和向量 */
  readonly vectors: ChunkStore;
  /** 一个会话里某个序号的那一行；没有时为 undefined */
  row(conversationId: string, seq: number): HistoryRow | undefined;
  /** 写一行：没有时新增，有时整行换掉（文字变了全文索引跟着变） */
  put(row: HistoryRow): void;
  /** 删掉一个会话里某个序号的那一行；没有时什么都不做 */
  remove(conversationId: string, seq: number): void;
  /** 一个会话一行都没有时，连它的编号也去掉（它的块、向量一起去掉）；还有行时什么都不做 */
  forget(conversationId: string): void;
  /** 库里有行（或记着编号）的会话 */
  conversations(): string[];
  /** 在一个事务里做 */
  transaction(run: () => void): void;
  /** 已索引了多少条消息：给了会话时只数它的 */
  indexed(conversationId?: string): number;
  /**
   * 全文索引合并一点：最多写约 pages 页（FTS5 的 merge）。每次写入以后调：自动合并关着（见建表），全靠它把一次次
   * 写入留下的小块并起来；写得多时给得多
   */
  merge(pages: number): void;
  /** 全文索引和检索表逐行对得上（FTS5 的 integrity-check）；对不上时抛错 */
  check(): void;
  close(): void;
  readonly isOpen: boolean;
};

/**
 * 打开 search.db；文件不存在时新建。打不开（坏了、没有权限、不是 SQLite 文件、是别的程序的库）时抛错，不动文件。
 * 是检索数据库但表结构的版本不一样时清掉重建（见 cleared）
 */
export function openSearchDb(path: string): SearchDb {
  const db = new DatabaseSync(path);
  let cleared: number | undefined;
  try {
    db.function('search_terms', { deterministic: true }, (text) => termsOf(String(text)));
    // 先只读：不是 SQLite 文件、是别的程序的库时，在这里就报错，什么都不写
    const app = Number(pragma(db, 'application_id'));
    const version = Number(pragma(db, 'user_version'));
    const objects = Number(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get()?.n ?? 0);
    if (app !== applicationId && (app !== 0 || version !== 0 || objects > 0)) {
      throw new Error('不是检索数据库（search.db），文件未改动');
    }
    // 写得进去才算打开：文件只读（如曾用 root 起过）时 SQLite 静静地以只读打开，读 pragma、改 journal_mode、
    // BEGIN IMMEDIATE 都不报错，要到写的时候才报。写一次同样的版本号探一下，只读时在这里就报错，文件不变
    db.exec(`PRAGMA user_version = ${version}`);
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA synchronous = NORMAL');
    db.exec('PRAGMA busy_timeout = 5000');
    if (app === applicationId && version !== schemaVersion) {
      clearAll(db);
      cleared = version;
    }
    if (app !== applicationId || version !== schemaVersion) {
      transaction(db, 'BEGIN', () => {
        db.exec(schema);
        db.exec(`PRAGMA application_id = ${applicationId}`);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const keyOf = db.prepare('SELECT key FROM conversations WHERE id = ?');
  const addConversation = db.prepare('INSERT INTO conversations (id) VALUES (?) RETURNING key');
  const allConversations = db.prepare('SELECT key, id FROM conversations ORDER BY key');
  const dropConversation = db.prepare(
    `DELETE FROM conversations
     WHERE key = :key AND NOT EXISTS (SELECT 1 FROM messages WHERE id >= :low AND id < :high)`,
  );
  const dropConversationVectors = db.prepare(
    'DELETE FROM vectors WHERE chunk IN (SELECT id FROM chunks WHERE conversation = ?)',
  );
  const dropConversationSkipped = db.prepare(
    'DELETE FROM skipped WHERE chunk IN (SELECT id FROM chunks WHERE conversation = ?)',
  );
  const dropConversationChunks = db.prepare('DELETE FROM chunks WHERE conversation = ?');
  const rowById = db.prepare('SELECT * FROM messages WHERE id = ?');
  const upsert = db.prepare(
    `INSERT INTO messages (id, conversation, seq, message_id, at, kind, event, plugin, author_name,
       author_uid, reply_name, reply_uid, reply_assistant, forward_name, text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       message_id = excluded.message_id, at = excluded.at, kind = excluded.kind,
       event = excluded.event, plugin = excluded.plugin, author_name = excluded.author_name,
       author_uid = excluded.author_uid, reply_name = excluded.reply_name,
       reply_uid = excluded.reply_uid, reply_assistant = excluded.reply_assistant,
       forward_name = excluded.forward_name, text = excluded.text`,
  );
  const deleteById = db.prepare('DELETE FROM messages WHERE id = ?');
  const countBetween = db.prepare('SELECT count(*) AS n FROM messages WHERE id >= ? AND id < ?');
  const countAll = db.prepare('SELECT count(*) AS n FROM messages');
  // 是这几个人说的（见 AuthorFilter）：两个参数各是一个 JSON 数组
  const saidBy = (uids: string, names: string) =>
    `m.author_uid IN (SELECT value FROM json_each(${uids}))
       OR (m.author_uid IS NULL AND m.author_name IN (SELECT value FROM json_each(${names})))`;
  // 核对原文用 LIKE：只折 A–Z，和 terms.ts 的含义一样，比 instr(lower(text)) 快（不用每行另造一份小写）
  const filtered = `m.id >= :low AND m.id < :high
     AND (:since IS NULL OR m.at >= :since) AND (:until IS NULL OR m.at < :until)
     AND (:assistant = 0 OR m.kind = 'assistant')
     AND (:people = 0 OR ${saidBy(':uids', ':names')})`;
  const rowsAsc = db.prepare(
    `SELECT m.* FROM messages m WHERE ${filtered} ORDER BY m.id ASC LIMIT :limit`,
  );
  const rowsDesc = db.prepare(
    `SELECT m.* FROM messages m WHERE ${filtered} ORDER BY m.id DESC LIMIT :limit`,
  );
  const countWhere = db.prepare(`SELECT count(*) AS n FROM messages m WHERE ${filtered}`);
  const seqsWhere = db.prepare(`SELECT m.seq FROM messages m WHERE ${filtered} ORDER BY m.id`);
  // 一个词，逐条比对：在这个会话的那一段里从新到旧走，够数就停
  const scanOne = db.prepare(
    `SELECT m.* FROM messages m WHERE ${filtered} AND m.text LIKE :w0 ESCAPE '\\'
     ORDER BY m.id DESC LIMIT :limit`,
  );
  // 一个词，全文索引缩小范围再核对原文。全文检索连表再加条件时 SQLite 会先走检索表、逐行去问全文索引（很慢），
  // 所以用 CROSS JOIN 让全文索引在外层；主键的区间和倒序由全文索引自己处理
  const indexedOne = db.prepare(
    `SELECT m.* FROM messages_fts f CROSS JOIN messages m ON m.id = f.rowid
     WHERE messages_fts MATCH :match AND f.rowid >= :low AND f.rowid < :high AND ${filtered}
       AND m.text LIKE :w0 ESCAPE '\\'
     ORDER BY f.rowid DESC LIMIT :limit`,
  );
  // 几个词，两步：先从新到旧找全部词都出现的，够数就停（词都常见时很快）；不够时逐条数出现了几个，按词数、新旧排。
  // 排序只带主键和词数，排完再取整行（带着整行排要多花一倍的时间）。词数不同 SQL 不同，用到时再准备
  const prepared = new Map<string, StatementSync>();
  const preparedOf = (key: string, sql: () => string): StatementSync => {
    let statement = prepared.get(key);
    if (!statement) {
      statement = db.prepare(sql());
      prepared.set(key, statement);
    }
    return statement;
  };
  const likes = (words: number) =>
    Array.from({ length: words }, (_, i) => `(m.text LIKE :w${i} ESCAPE '\\')`);
  const allOf = (words: number) =>
    preparedOf(
      `all:${words}`,
      () =>
        `SELECT m.* FROM messages m WHERE ${filtered} AND ${likes(words).join(' AND ')}
         ORDER BY m.id DESC LIMIT :limit`,
    );
  const rankedOf = (words: number) =>
    preparedOf(
      `ranked:${words}`,
      () =>
        `SELECT m.*, r.matched FROM (
           SELECT m.id AS id, ${likes(words).join(' + ')} AS matched FROM messages m
           WHERE ${filtered} AND (${likes(words).join(' OR ')})
           ORDER BY matched DESC, m.id DESC LIMIT :limit
         ) r CROSS JOIN messages m ON m.id = r.id
         ORDER BY r.matched DESC, r.id DESC`,
    );
  // 几个词，前 people 个认得出是人：这几个词多一种对得上（是这个人说的）。同样多时要按文字里出现了几个排，不能从新到旧
  // 够数就停，所以只有逐条数的这一步。每个词一行只比一次（LIMIT -1 让 SQLite 不把里层并进外层，并了要比三次，慢一倍）；
  // 没有发言人的行比出来是 NULL，IS TRUE 换成 0
  const namedOf = (words: number, people: number) =>
    preparedOf(`named:${words}:${people}`, () => {
      const inText = Array.from({ length: words }, (_, i) => `t${i}`);
      const matching = inText.map((column, i) => (i < people ? `(${column} OR s${i})` : column));
      const columns = [
        ...likes(words).map((like, i) => `${like} AS t${i}`),
        ...Array.from(
          { length: people },
          (_, i) => `(${saidBy(`:uids${i}`, `:names${i}`)}) IS TRUE AS s${i}`,
        ),
      ];
      return `SELECT m.*, r.matched FROM (
           SELECT id, ${matching.join(' + ')} AS matched, ${inText.join(' + ')} AS in_text FROM (
             SELECT m.id AS id, ${columns.join(', ')} FROM messages m WHERE ${filtered} LIMIT -1
           ) WHERE ${inText.join(' OR ')}
           ORDER BY matched DESC, in_text DESC, id DESC LIMIT :limit
         ) r CROSS JOIN messages m ON m.id = r.id
         ORDER BY r.matched DESC, r.in_text DESC, r.id DESC`;
    });
  const firstRow = db.prepare(
    'SELECT seq FROM messages WHERE id >= :low AND id < :high ORDER BY id ASC LIMIT 1',
  );
  const lastRow = db.prepare(
    'SELECT seq FROM messages WHERE id >= :low AND id < :high ORDER BY id DESC LIMIT 1',
  );
  // 最早、最晚的时间：走（会话，时间）的索引，从一头往里找第一条序号在范围里的
  const earliestAt = db.prepare(
    `SELECT at FROM messages WHERE conversation = :key AND at IS NOT NULL AND id < :high
     ORDER BY at ASC LIMIT 1`,
  );
  const latestAt = db.prepare(
    `SELECT at FROM messages WHERE conversation = :key AND at IS NOT NULL AND id < :high
     ORDER BY at DESC LIMIT 1`,
  );
  const authorByUid = db.prepare(
    `SELECT 1 AS found FROM messages WHERE conversation = :key AND author_uid = :uid AND id < :high
     LIMIT 1`,
  );
  const authorsByName = db.prepare(
    `SELECT DISTINCT author_uid AS uid FROM messages
     WHERE conversation = :key AND author_name = :name AND id < :high`,
  );
  const mergeSome = db.prepare("INSERT INTO messages_fts (messages_fts, rank) VALUES ('merge', ?)");

  // 会话 id → 编号：查过、给过的记在这里（编号给了就不变，只在 forget 和事务回滚时去掉）
  const keys = new Map<string, number>();
  const existingKey = (conversationId: string): number | undefined => {
    const known = keys.get(conversationId);
    if (known !== undefined) return known;
    const row = keyOf.get(conversationId);
    if (!row) return undefined;
    const key = Number(row.key);
    keys.set(conversationId, key);
    return key;
  };
  const keyFor = (conversationId: string): number => {
    const known = existingKey(conversationId);
    if (known !== undefined) return known;
    const key = Number(addConversation.get(conversationId)!.key);
    keys.set(conversationId, key);
    return key;
  };
  /**
   * 在一个事务里写。回滚时把记着的编号都丢掉、用到时重查：这个事务里新给的编号，库里已经没有了，之后会给别的会话，
   * 照旧用它写，两个会话的消息就混在一起
   */
  const write = (run: () => void): void => {
    try {
      transaction(db, 'BEGIN', run);
    } catch (error) {
      keys.clear();
      throw error;
    }
  };

  /** 序号的区间 [from, before) 换成主键的区间；before 不给时到这个会话的末尾 */
  const idRange = (key: number, from: number, before?: number): [number, number] => {
    const clamp = (seq: number) => Math.min(Math.max(Math.ceil(seq), 0), seqSpan);
    return [
      key * seqSpan + clamp(from),
      key * seqSpan + (before === undefined ? seqSpan : clamp(before)),
    ];
  };

  const historyRow = (conversationId: string, row: Record<string, SQLOutputValue>): HistoryRow => {
    const text = (value: SQLOutputValue) => (value === null ? undefined : String(value));
    const at = row.at === null ? undefined : Number(row.at);
    const event = text(row.event);
    const plugin = text(row.plugin);
    const authorName = text(row.author_name);
    const authorUid = text(row.author_uid);
    const replyName = text(row.reply_name);
    const replyUid = text(row.reply_uid);
    const forwardName = text(row.forward_name);
    return {
      conversationId,
      messageId: String(row.message_id),
      seq: Number(row.seq),
      ...(at === undefined ? {} : { at }),
      kind: String(row.kind) as HistoryRow['kind'],
      ...(event === undefined
        ? {}
        : {
            event: {
              type: event as NonNullable<HistoryRow['event']>['type'],
              ...(plugin === undefined ? {} : { plugin }),
            },
          }),
      ...(authorName === undefined
        ? {}
        : { author: { name: authorName, ...(authorUid === undefined ? {} : { uid: authorUid }) } }),
      ...(replyName === undefined
        ? {}
        : {
            replyTo: {
              name: replyName,
              ...(replyUid === undefined ? {} : { uid: replyUid }),
              ...(row.reply_assistant === null ? {} : { assistant: true as const }),
            },
          }),
      ...(forwardName === undefined ? {} : { forwardFrom: forwardName }),
      text: String(row.text),
    };
  };

  /** filter 换成 SQL 的参数（见 filtered）；会话没有编号时为 undefined（一行都没有） */
  const filterParams = (conversationId: string, filter: RowFilter) => {
    const key = existingKey(conversationId);
    if (key === undefined) return undefined;
    const [low, high] = idRange(key, filter.from ?? 0, filter.before);
    if (high <= low) return undefined;
    const { author } = filter;
    const people = author !== undefined && author !== 'assistant' ? author : undefined;
    return {
      low,
      high,
      since: filter.since ?? null,
      until: filter.until ?? null,
      assistant: author === 'assistant' ? 1 : 0,
      people: people ? 1 : 0,
      uids: JSON.stringify(people?.uids ?? []),
      names: JSON.stringify(people?.names ?? []),
    };
  };

  /** LIKE 的模式：子串，词里的 \、%、_ 照原样比 */
  const likePattern = (word: string) => `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

  const author: HistoryReader['author'] = (conversationId, text, before) => {
    const params = filterParams(conversationId, { before });
    if (!params) return undefined;
    const key = existingKey(conversationId)!;
    const { high } = params;
    if (authorByUid.get({ key, uid: text, high })) return { uids: [text], names: [] };
    const found = authorsByName.all({ key, name: text, high });
    if (found.length === 0) return undefined;
    return {
      uids: found.flatMap(({ uid }) => (uid === null ? [] : [String(uid)])),
      names: found.some(({ uid }) => uid === null) ? [text] : [],
    };
  };

  const search: HistoryReader['search'] = (conversationId, words, filter, limit) => {
    const params = filterParams(conversationId, filter);
    if (!params || limit <= 0) return [];
    // 只折 A–Z 以后相同的词算一个。认人要用原样的词：名字、uid 分大小写
    const spellings = Map.groupBy(new Set(words), foldCase);
    const needles = [...spellings.keys()];
    if (needles.length === 0) return [];
    const toHits = (rows: Array<Record<string, SQLOutputValue>>, matched?: number) =>
      rows.map((row) => ({
        row: historyRow(conversationId, row),
        matched: matched ?? Number(row.matched),
      }));
    if (needles.length === 1) {
      const needle = needles[0]!;
      const match = matchQueryOf(needle);
      const args = { ...params, w0: likePattern(needle), limit };
      return toHits(
        match === undefined ? scanOne.all(args) : indexedOne.all({ ...args, match }),
        1,
      );
    }
    const people = new Map<string, Array<Exclude<AuthorFilter, 'assistant'>>>();
    for (const [needle, spelled] of spellings) {
      const found = spelled.flatMap(
        (word) => author(conversationId, word, filter.before ?? Infinity) ?? [],
      );
      if (found.length > 0) people.set(needle, found);
    }
    // 认得出是人的词排在前面（见 namedOf）
    const ordered = [...people.keys(), ...needles.filter((needle) => !people.has(needle))];
    const args: Record<string, string | number | null> = { ...params, limit };
    ordered.forEach((needle, i) => (args[`w${i}`] = likePattern(needle)));
    if (people.size > 0) {
      [...people.values()].forEach((found, i) => {
        args[`uids${i}`] = JSON.stringify(found.flatMap(({ uids }) => uids));
        args[`names${i}`] = JSON.stringify(found.flatMap(({ names }) => names));
      });
      return toHits(namedOf(needles.length, people.size).all(args));
    }
    const full = allOf(needles.length).all(args);
    if (full.length >= limit) return toHits(full, needles.length);
    return toHits(rankedOf(needles.length).all(args));
  };

  const chunkColumns = 'c.id, c.segment, c.first_seq, c.last_seq, c.assistant, c.hash';
  const chunksOfConversation = db.prepare(
    `SELECT ${chunkColumns} FROM chunks c WHERE c.conversation = ? ORDER BY c.id`,
  );
  const chunksOfSegment = db.prepare(
    `SELECT ${chunkColumns} FROM chunks c WHERE c.conversation = ? AND c.segment = ? ORDER BY c.id`,
  );
  const chunkSegments = db.prepare(
    'SELECT DISTINCT segment FROM chunks WHERE conversation = ? ORDER BY segment',
  );
  const insertChunk = db.prepare(
    `INSERT INTO chunks (conversation, segment, first_seq, last_seq, assistant, hash)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const deleteChunkVectors = db.prepare('DELETE FROM vectors WHERE chunk = ?');
  const deleteChunkSkipped = db.prepare('DELETE FROM skipped WHERE chunk = ?');
  const deleteChunk = db.prepare('DELETE FROM chunks WHERE id = ?');
  const pendingChunks = db.prepare(
    `SELECT ${chunkColumns}, k.id AS conversation_id FROM chunks c
     JOIN conversations k ON k.key = c.conversation
     WHERE c.id > :after
       AND NOT EXISTS (SELECT 1 FROM vectors v WHERE v.chunk = c.id AND v.config = :config)
       AND NOT EXISTS (SELECT 1 FROM skipped s WHERE s.chunk = c.id AND s.config = :config)
     ORDER BY c.id LIMIT :limit`,
  );
  const upsertVector = db.prepare(
    `INSERT INTO vectors (chunk, config, dims, vector) VALUES (?, ?, ?, ?)
     ON CONFLICT (chunk, config) DO UPDATE SET dims = excluded.dims, vector = excluded.vector`,
  );
  const countChunks = db.prepare('SELECT count(*) AS n FROM chunks');
  const countVectors = db.prepare('SELECT count(*) AS n FROM vectors WHERE config = ?');
  const countSkipped = db.prepare('SELECT count(*) AS n FROM skipped WHERE config = ?');
  const insertSkipped = db.prepare(
    `INSERT INTO skipped (chunk, config, status) VALUES (?, ?, ?)
     ON CONFLICT (chunk, config) DO UPDATE SET status = excluded.status`,
  );
  const dropSkipped = db.prepare('DELETE FROM skipped WHERE config = ?');
  const useConfig = db.prepare(
    `INSERT INTO vector_configs (config, used_at) VALUES (?, ?)
     ON CONFLICT (config) DO UPDATE SET used_at = excluded.used_at`,
  );
  const staleConfigs = db.prepare(
    'SELECT config FROM vector_configs ORDER BY used_at DESC, config LIMIT -1 OFFSET 2',
  );
  const dropVectors = db.prepare(
    'DELETE FROM vectors WHERE id IN (SELECT id FROM vectors WHERE config = ? LIMIT ?)',
  );
  const dropConfig = db.prepare(
    'DELETE FROM vector_configs WHERE config = :config AND NOT EXISTS (SELECT 1 FROM vectors WHERE config = :config)',
  );
  const chunkConversation = db.prepare('SELECT conversation FROM chunks WHERE id = ?');
  const countConversationVectors = db.prepare(
    `SELECT count(*) AS n FROM chunks c JOIN vectors v ON v.chunk = c.id AND v.config = ?
     WHERE c.conversation = ?`,
  );
  // 第一条、最后一条的时间：检索表的主键是「会话的编号 × 2^32 + 序号」。按块的编号往后走（+ 让会话那一条不用索引，
  // CROSS JOIN 让块在外层）：不然 SQLite 会从这份配置的全部向量走起、再排序，每读一页都把整份向量读一遍
  const vectorRows = db.prepare(
    `SELECT c.id, c.first_seq, c.last_seq, c.assistant, a.at AS first_at, b.at AS last_at, v.vector
     FROM chunks c
     CROSS JOIN vectors v ON v.chunk = c.id AND v.config = :config
     LEFT JOIN messages a ON a.id = :base + c.first_seq
     LEFT JOIN messages b ON b.id = :base + c.last_seq
     WHERE c.id > :after AND +c.conversation = :key
     ORDER BY c.id LIMIT :limit`,
  );
  // 块和向量变没变：每个会话一个计数（写了它的块、向量、跳过的记录就加一），删一份配置时总的那个加一
  let epoch = 0;
  const generations = new Map<number, number>();
  const touchKey = (key: number) => generations.set(key, (generations.get(key) ?? 0) + 1);
  const touchChunk = (chunk: number) => {
    const row = chunkConversation.get(chunk);
    if (row) touchKey(Number(row.conversation));
  };
  /** 删掉几块，连同它们的向量、跳过的记录。在事务里调 */
  const removeChunks = (ids: readonly number[]) => {
    for (const id of ids) {
      touchChunk(id);
      deleteChunkVectors.run(id);
      deleteChunkSkipped.run(id);
      deleteChunk.run(id);
    }
  };
  const storedChunk = (row: Record<string, SQLOutputValue>): StoredChunk => ({
    id: Number(row.id),
    segment: Number(row.segment),
    first: Number(row.first_seq),
    last: Number(row.last_seq),
    assistant: Number(row.assistant) === 1,
    hash: String(row.hash),
  });

  const vectors: ChunkStore = {
    chunks(conversationId, segment) {
      const key = existingKey(conversationId);
      if (key === undefined) return [];
      const rows =
        segment === undefined ? chunksOfConversation.all(key) : chunksOfSegment.all(key, segment);
      return rows.map(storedChunk);
    },
    segments(conversationId) {
      const key = existingKey(conversationId);
      if (key === undefined) return [];
      return chunkSegments.all(key).map((row) => Number(row.segment));
    },
    replace(conversationId, segment, removed, added) {
      if (removed.length === 0 && added.length === 0) return;
      write(() => {
        removeChunks(removed);
        if (added.length === 0) return;
        const key = keyFor(conversationId);
        touchKey(key);
        for (const chunk of added) {
          insertChunk.run(
            key,
            segment,
            chunk.first,
            chunk.last,
            chunk.assistant ? 1 : 0,
            chunk.hash,
          );
        }
      });
    },
    remove(ids) {
      if (ids.length === 0) return;
      write(() => removeChunks(ids));
    },
    pending(config, after, limit) {
      return pendingChunks.all({ config, after, limit }).map((row) => ({
        ...storedChunk(row),
        conversationId: String(row.conversation_id),
      }));
    },
    put(chunk, config, vector) {
      touchChunk(chunk);
      upsertVector.run(
        chunk,
        config,
        vector.length,
        new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength),
      );
    },
    skip(chunk, config, status) {
      touchChunk(chunk);
      insertSkipped.run(chunk, config, status);
    },
    counts(config) {
      const skipped = Number(countSkipped.get(config)?.n ?? 0);
      return {
        total: Number(countChunks.get()?.n ?? 0) - skipped,
        done: Number(countVectors.get(config)?.n ?? 0),
        skipped,
      };
    },
    use(config, at) {
      useConfig.run(config, at);
      return staleConfigs.all().map((row) => String(row.config));
    },
    drop(config, limit) {
      epoch++;
      const removed = Number(dropVectors.run(config, limit).changes);
      if (removed < limit) {
        write(() => {
          dropSkipped.run(config);
          dropConfig.run({ config });
        });
      }
      return removed;
    },
    stamp(conversationId) {
      const key = existingKey(conversationId);
      return `${epoch}:${key === undefined ? 0 : (generations.get(key) ?? 0)}`;
    },
    vectorCount(conversationId, config) {
      const key = existingKey(conversationId);
      if (key === undefined) return 0;
      return Number(countConversationVectors.get(config, key)?.n ?? 0);
    },
    vectorPage(conversationId, config, after, limit) {
      const key = existingKey(conversationId);
      if (key === undefined) return [];
      return vectorRows.all({ config, key, base: key * seqSpan, after, limit }).map((row) => ({
        id: Number(row.id),
        first: Number(row.first_seq),
        last: Number(row.last_seq),
        assistant: Number(row.assistant) === 1,
        ...(row.first_at === null ? {} : { firstAt: Number(row.first_at) }),
        ...(row.last_at === null ? {} : { lastAt: Number(row.last_at) }),
        vector: row.vector as Uint8Array,
      }));
    },
  };

  return {
    ...(cleared === undefined ? {} : { cleared }),
    row(conversationId, seq) {
      const key = existingKey(conversationId);
      if (key === undefined) return undefined;
      const row = rowById.get(key * seqSpan + seq);
      return row && historyRow(conversationId, row);
    },
    put(row) {
      if (!Number.isInteger(row.seq) || row.seq < 0 || row.seq >= seqSpan) {
        throw new Error(`序号 ${row.seq} 超出检索表的范围`);
      }
      const key = keyFor(row.conversationId);
      upsert.run(key * seqSpan + row.seq, key, row.seq, ...columnsOf(row));
    },
    remove(conversationId, seq) {
      const key = existingKey(conversationId);
      if (key !== undefined) deleteById.run(key * seqSpan + seq);
    },
    forget(conversationId) {
      const key = existingKey(conversationId);
      if (key === undefined) return;
      const [low, high] = idRange(key, 0);
      write(() => {
        if (Number(dropConversation.run({ key, low, high }).changes) === 0) return;
        touchKey(key);
        dropConversationVectors.run(key);
        dropConversationSkipped.run(key);
        dropConversationChunks.run(key);
        keys.delete(conversationId);
      });
    },
    vectors,
    conversations() {
      return allConversations.all().map((row) => String(row.id));
    },
    transaction: write,
    search,
    rows(conversationId, filter, order, limit = -1) {
      const params = filterParams(conversationId, filter);
      if (!params) return [];
      const statement = order === 'asc' ? rowsAsc : rowsDesc;
      return statement.all({ ...params, limit }).map((row) => historyRow(conversationId, row));
    },
    count(conversationId, filter) {
      const params = filterParams(conversationId, filter);
      return params ? Number(countWhere.get(params)?.n ?? 0) : 0;
    },
    seqs(conversationId, filter) {
      const params = filterParams(conversationId, filter);
      return params ? seqsWhere.all(params).map((row) => Number(row.seq)) : [];
    },
    span(conversationId, before) {
      const params = filterParams(conversationId, { before });
      if (!params) return {};
      const { low, high } = params;
      const key = existingKey(conversationId)!;
      const first = firstRow.get({ low, high });
      if (!first) return {};
      const earliest = earliestAt.get({ key, high })?.at;
      const latest = latestAt.get({ key, high })?.at;
      return {
        firstSeq: Number(first.seq),
        lastSeq: Number(lastRow.get({ low, high })!.seq),
        ...(earliest === undefined || earliest === null ? {} : { earliest: Number(earliest) }),
        ...(latest === undefined || latest === null ? {} : { latest: Number(latest) }),
      };
    },
    author,
    indexed(conversationId) {
      if (conversationId === undefined) return Number(countAll.get()?.n ?? 0);
      const key = existingKey(conversationId);
      if (key === undefined) return 0;
      const [low, high] = idRange(key, 0);
      return Number(countBetween.get(low, high)?.n ?? 0);
    },
    merge(pages) {
      mergeSome.run(Math.max(1, Math.round(pages)));
    },
    check() {
      db.exec("INSERT INTO messages_fts (messages_fts, rank) VALUES ('integrity-check', 1)");
    },
    close() {
      if (db.isOpen) db.close();
    },
    get isOpen() {
      return db.isOpen;
    },
  };
}

function pragma(db: DatabaseSync, name: string): SQLOutputValue | undefined {
  return db.prepare(`PRAGMA ${name}`).get()?.[name];
}

/** 清掉库里的全部表、视图（索引、触发器随表去掉），腾出空间 */
function clearAll(db: DatabaseSync): void {
  const names = (where: string) =>
    db
      .prepare(`SELECT name FROM sqlite_schema WHERE ${where} AND name NOT LIKE 'sqlite_%'`)
      .all()
      .map((row) => `"${String(row.name).replaceAll('"', '""')}"`);
  transaction(db, 'BEGIN', () => {
    // 虚表先去掉（它的影子表跟着去掉），再去掉视图和别的表
    for (const name of names("type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")) {
      db.exec(`DROP TABLE IF EXISTS ${name}`);
    }
    for (const name of names("type = 'view'")) db.exec(`DROP VIEW IF EXISTS ${name}`);
    for (const name of names("type = 'table'")) db.exec(`DROP TABLE IF EXISTS ${name}`);
  });
  db.exec('VACUUM');
}
