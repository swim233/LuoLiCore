import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite';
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
// search_terms() 每次打开时注册，没注册时写不了这个库

/** 程序的表结构版本，存在 user_version；和文件里的不一样就清掉重建。改了表、索引、切字的办法都要加一 */
export const schemaVersion = 1;

/** 认得出是检索库：application_id（'LLSH'）。不是 0 又不是它、或者不是空库却没有它的文件，不认、不动 */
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

/** 找含某个词的消息：在序号小于 before（不给时不限）的消息里，最新的在前，取前 limit 条 */
export type FindOptions = { before?: number; limit: number };

export type SearchDb = {
  /**
   * 打开时表结构的版本和程序的不一样（旧的、新的都算）、清掉重建了：文件里原来的版本。新建的、版本相同的没有
   */
  readonly cleared?: number;
  /** 一个会话里某个序号的那一行；没有时为 undefined */
  row(conversationId: string, seq: number): HistoryRow | undefined;
  /** 一个会话里序号在 [from, before) 的行，序号从大到小；给了 limit 时最多取这么多 */
  rows(
    conversationId: string,
    range: { from: number; before?: number; limit?: number },
  ): HistoryRow[];
  /** 写一行：没有时新增，有时整行换掉（文字变了全文索引跟着变） */
  put(row: HistoryRow): void;
  /** 删掉一个会话里某个序号的那一行；没有时什么都不做 */
  remove(conversationId: string, seq: number): void;
  /** 一个会话一行都没有时，连它的编号也去掉；还有行时什么都不做 */
  forget(conversationId: string): void;
  /** 库里有行（或记着编号）的会话 */
  conversations(): string[];
  /** 在一个事务里做 */
  transaction(run: () => void): void;
  /** 在一个会话里找文字里出现某个词的消息（见 terms.ts 的含义），最新的在前 */
  find(conversationId: string, word: string, options: FindOptions): HistoryRow[];
  /** 已索引了多少条消息：给了会话时只数它的 */
  count(conversationId?: string): number;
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
 * 是检索库但表结构的版本不一样时清掉重建（见 cleared）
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
      throw new Error('不是检索库（search.db），文件未改动');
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
      transaction(db, () => {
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
  const rowById = db.prepare('SELECT * FROM messages WHERE id = ?');
  const rowsBetween = db.prepare(
    'SELECT * FROM messages WHERE id >= ? AND id < ? ORDER BY id DESC LIMIT ?',
  );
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
  // 逐条比对：在这个会话的那一段里从新到旧走，够数就停
  const scan = db.prepare(
    `SELECT * FROM messages WHERE id >= ? AND id < ? AND instr(lower(text), ?) > 0
     ORDER BY id DESC LIMIT ?`,
  );
  // 全文索引缩小范围再核对原文。全文检索连表再加条件时 SQLite 会先走检索表、逐行去问全文索引（很慢），
  // 所以用 CROSS JOIN 让全文索引在外层；主键的区间和倒序由全文索引自己处理
  const indexed = db.prepare(
    `SELECT m.* FROM messages_fts f CROSS JOIN messages m ON m.id = f.rowid
     WHERE messages_fts MATCH ? AND f.rowid >= ? AND f.rowid < ? AND instr(lower(m.text), ?) > 0
     ORDER BY f.rowid DESC LIMIT ?`,
  );
  const countBetween = db.prepare('SELECT count(*) AS n FROM messages WHERE id >= ? AND id < ?');
  const countAll = db.prepare('SELECT count(*) AS n FROM messages');
  const mergeSome = db.prepare("INSERT INTO messages_fts (messages_fts, rank) VALUES ('merge', ?)");

  // 会话 id → 编号：查过、给过的记在这里（编号给了就不变，只在 forget 时去掉）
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
  const historyRows = (
    conversationId: string,
    statement: StatementSync,
    ...args: Array<string | number>
  ) => statement.all(...args).map((row) => historyRow(conversationId, row));

  return {
    ...(cleared === undefined ? {} : { cleared }),
    row(conversationId, seq) {
      const key = existingKey(conversationId);
      if (key === undefined) return undefined;
      const row = rowById.get(key * seqSpan + seq);
      return row && historyRow(conversationId, row);
    },
    rows(conversationId, { from, before, limit = -1 }) {
      const key = existingKey(conversationId);
      if (key === undefined) return [];
      const [low, high] = idRange(key, from, before);
      return historyRows(conversationId, rowsBetween, low, high, limit);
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
      if (Number(dropConversation.run({ key, low, high }).changes) > 0) keys.delete(conversationId);
    },
    conversations() {
      return allConversations.all().map((row) => String(row.id));
    },
    transaction: (run) => transaction(db, run),
    find(conversationId, word, { before, limit }) {
      const key = existingKey(conversationId);
      if (key === undefined || limit <= 0) return [];
      const [low, high] = idRange(key, 0, before);
      if (high <= low) return [];
      const needle = foldCase(word);
      const match = matchQueryOf(needle);
      return match === undefined
        ? historyRows(conversationId, scan, low, high, needle, limit)
        : historyRows(conversationId, indexed, match, low, high, needle, limit);
    },
    count(conversationId) {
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
  transaction(db, () => {
    // 虚表先去掉（它的影子表跟着去掉），再去掉视图和别的表
    for (const name of names("type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")) {
      db.exec(`DROP TABLE IF EXISTS ${name}`);
    }
    for (const name of names("type = 'view'")) db.exec(`DROP VIEW IF EXISTS ${name}`);
    for (const name of names("type = 'table'")) db.exec(`DROP TABLE IF EXISTS ${name}`);
  });
  db.exec('VACUUM');
}

function transaction(db: DatabaseSync, run: () => void): void {
  db.exec('BEGIN');
  try {
    run();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
