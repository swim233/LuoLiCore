import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { generateId } from 'ai';
import { callTotalsOf, noEnd, sumTokens, type CallGroup } from './call-summary.js';
import { DuplicateMessageError } from './errors.js';
import { memoryFrom, normalizeMemory, ownVersionAfter, sameMemory } from './memories.js';
import { memoryJoins } from './memory-joins.js';
import { speakerOf, speakerUsername } from './speakers.js';
import { isoTime, normalizeChanges, normalizeSchedule, taskSource } from './tasks.js';
import { transaction } from './transaction.js';
import type { FailureKind } from '../failure.js';
import { newRef as randomRef, pickRef } from '../refs.js';
import type { Author, Message, StickerMark } from '../message.js';
import type {
  CallSource,
  CallTotals,
  CaptionKind,
  ConversationInfo,
  ConversationOverview,
  ConversationStore,
  ImageCaption,
  Memory,
  MemoryActor,
  MemoryBackup,
  MemoryVersion,
  MessageGlance,
  ModelCall,
  NewConversation,
  NewSegment,
  SegmentReason,
  SeqRange,
  Storage,
  StorageOptions,
  StoredConversation,
  StoredMessage,
  StoredSegment,
  Task,
  TaskChanges,
  TaskSchedule,
  TaskStatus,
  TimeRange,
  ToolCall,
} from './types.js';

/** 概览里最后一条消息的文字默认取多少个字符 */
const defaultTextChars = 200;

// 会话的概览：最后一条消息按 messages_order 索引取序号最大的一条；条数、段数按各自的索引数。
// 最后一条消息只取要点：文字部分用 SQLite 的 JSON 函数取出来连起来，不把整条消息读回 JS
const overviewSelect = `
SELECT
  c.id, c.platform, c.platform_conversation_id, c.title, c.created_at, c.shared_memory,
  (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
  MAX(1, (SELECT COUNT(*) FROM segments s WHERE s.conversation_id = c.id)) AS segment_count,
  l.seq AS last_seq,
  l.created_at AS last_created_at,
  l.role AS last_role,
  json_extract(l.ui_message, '$.metadata.author') AS last_author,
  json_extract(l.ui_message, '$.metadata.event.type') AS last_event,
  json_extract(l.ui_message, '$.metadata.stickers[0]') AS last_sticker,
  (SELECT substr(group_concat(json_extract(p.value, '$.text'), char(10)), 1, :chars)
     FROM json_each(l.ui_message, '$.parts') p
     WHERE json_extract(p.value, '$.type') = 'text') AS last_text,
  (SELECT COUNT(*) FROM json_each(l.ui_message, '$.parts') p
     WHERE json_extract(p.value, '$.type') = 'file') AS last_files
FROM conversations c
LEFT JOIN messages l ON l.conversation_id = c.id
  AND l.seq = (SELECT MAX(seq) FROM messages WHERE conversation_id = c.id)`;

/** 迁移时能用的东西：生成编号（与存储新建时用的同一个） */
type MigrationContext = { newRef: NonNullable<StorageOptions['newRef']> };

/** 迁移的一步：一段 SQL；不能只靠 SQL 时是一个函数，在同一个事务里执行 */
type Migration = string | ((db: DatabaseSync, context: MigrationContext) => void);

// 表结构见 docs/adr/0005-sqlite-storage-in-core.md。第 i 项把版本 i 的库升到 i + 1：
// 新库（版本 0）依次执行全部，已有的库只执行比它新的部分
const migrations: Migration[] = [
  `
CREATE TABLE conversations (
  id                       TEXT PRIMARY KEY,
  platform                 TEXT NOT NULL,
  platform_conversation_id TEXT,
  title                    TEXT,
  next_seq                 INTEGER NOT NULL DEFAULT 1,
  created_at               TEXT NOT NULL
);
CREATE UNIQUE INDEX conversations_platform
  ON conversations(platform, platform_conversation_id) WHERE platform_conversation_id IS NOT NULL;

CREATE TABLE messages (
  id                  TEXT PRIMARY KEY,
  conversation_id     TEXT NOT NULL REFERENCES conversations(id),
  seq                 INTEGER NOT NULL,
  role                TEXT NOT NULL,
  author_id           TEXT,
  platform_message_id TEXT,
  created_at          TEXT NOT NULL,
  ui_message          TEXT NOT NULL
);
CREATE UNIQUE INDEX messages_order    ON messages(conversation_id, seq);
CREATE UNIQUE INDEX messages_platform ON messages(conversation_id, platform_message_id)
  WHERE platform_message_id IS NOT NULL;

CREATE TABLE segments (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id),
  start_seq          INTEGER NOT NULL,
  start_reason       TEXT NOT NULL,
  conversation_title TEXT,
  prior_summary      TEXT,
  created_at         TEXT NOT NULL
);
CREATE UNIQUE INDEX segments_order ON segments(conversation_id, start_seq);
`,
  `
CREATE TABLE model_calls (
  id                INTEGER PRIMARY KEY,
  conversation_id   TEXT NOT NULL REFERENCES conversations(id),
  purpose           TEXT NOT NULL,
  summary_reason    TEXT,
  reply_id          TEXT,
  model             TEXT NOT NULL,
  started_at        TEXT NOT NULL,
  duration_ms       INTEGER NOT NULL,
  first_output_ms   INTEGER,
  attempts          INTEGER NOT NULL,
  outcome           TEXT NOT NULL,
  finish_reason     TEXT,
  input_tokens      INTEGER,
  cache_read_tokens INTEGER,
  output_tokens     INTEGER,
  reasoning_tokens  INTEGER,
  error             TEXT
);
CREATE INDEX model_calls_time         ON model_calls(started_at);
CREATE INDEX model_calls_conversation ON model_calls(conversation_id, started_at);
`,
  `
ALTER TABLE model_calls ADD COLUMN steps      INTEGER;
ALTER TABLE model_calls ADD COLUMN tool_calls INTEGER;

CREATE TABLE tool_calls (
  id              INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  reply_id        TEXT NOT NULL,
  tool            TEXT NOT NULL,
  step            INTEGER NOT NULL,
  started_at      TEXT NOT NULL,
  duration_ms     INTEGER NOT NULL,
  outcome         TEXT NOT NULL,
  error           TEXT,
  output_chars    INTEGER
);
CREATE INDEX tool_calls_time ON tool_calls(started_at);
CREATE INDEX tool_calls_tool ON tool_calls(tool, started_at);
`,
  `
ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
`,
  `
CREATE TABLE tasks (
  id                         INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id            TEXT NOT NULL REFERENCES conversations(id),
  action                     TEXT NOT NULL,
  schedule                   TEXT NOT NULL,
  source_author_id           TEXT,
  source_author_name         TEXT NOT NULL,
  source_message_id          TEXT NOT NULL,
  source_platform_message_id TEXT,
  status                     TEXT NOT NULL,
  next_due_at                TEXT,
  last_due_at                TEXT,
  due_count                  INTEGER NOT NULL DEFAULT 0,
  created_at                 TEXT NOT NULL,
  ended_at                   TEXT
);
CREATE INDEX tasks_due          ON tasks(status, next_due_at);
CREATE INDEX tasks_conversation ON tasks(conversation_id, status);
`,
  `
ALTER TABLE segments ADD COLUMN started_by    TEXT;
ALTER TABLE segments ADD COLUMN started_by_id TEXT;
`,
  // 记忆（ADR-0019）：任务多编号和旧编号两列，加记忆、留底两张表
  (db, { newRef }) => {
    db.exec(`
ALTER TABLE tasks ADD COLUMN ref     TEXT;
ALTER TABLE tasks ADD COLUMN old_ref TEXT;

CREATE TABLE memories (
  id              INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  ref             TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL
);
CREATE UNIQUE INDEX memories_ref ON memories(conversation_id, ref);

CREATE TABLE memory_backups (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  kind            TEXT NOT NULL,
  ref             TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  changed_at      TEXT NOT NULL
);
CREATE INDEX memory_backups_conversation ON memory_backups(conversation_id, changed_at);
CREATE INDEX memory_backups_time         ON memory_backups(changed_at);
`);
    // 已有的任务（不管什么状态）各生成一个编号，互不相同；旧编号记原来的写法（t 加 id）
    const used = new Set<string>();
    const setRef = db.prepare(`UPDATE tasks SET ref = ?, old_ref = 't' || id WHERE id = ?`);
    for (const row of db.prepare('SELECT id FROM tasks ORDER BY id').all()) {
      const ref = pickRef(
        () => newRef('task'),
        (candidate) => used.has(candidate),
      );
      used.add(ref);
      setRef.run(ref, Number(row.id));
    }
    db.exec('CREATE UNIQUE INDEX tasks_ref ON tasks(ref)');
  },
  // 切段时整理记忆（ADR-0026）：留底记下是谁动的；之前的留底都是洛璃在回复里用工具动的
  `
ALTER TABLE memory_backups ADD COLUMN changed_by TEXT NOT NULL DEFAULT 'assistant';
`,
  // 插件建的任务（ADR-0030）：记下是哪个插件
  `
ALTER TABLE tasks ADD COLUMN source_plugin TEXT;
`,
  // session id：一段一个，发给模型的请求带上它。已有的段各生成一个；早期建的会话（那时建会话还不写第一段）没有段，
  // 这时写进第一段（从 1 开始、标题取此刻的会话标题、时间取会话的建立时间），之后每个会话都至少有一段，读的时候不用
  // 再补
  (db) => {
    db.exec('ALTER TABLE segments ADD COLUMN session_id TEXT');
    const setId = db.prepare('UPDATE segments SET session_id = ? WHERE id = ?');
    for (const row of db.prepare('SELECT id FROM segments').all()) {
      setId.run(randomUUID(), String(row.id));
    }
    const addFirst = db.prepare(
      `INSERT INTO segments
         (id, conversation_id, start_seq, start_reason, conversation_title, created_at, session_id)
       SELECT ?, id, 1, 'first', title, created_at, ? FROM conversations WHERE id = ?`,
    );
    const segmentless = db.prepare(
      `SELECT id FROM conversations c
       WHERE NOT EXISTS (SELECT 1 FROM segments s WHERE s.conversation_id = c.id)
       ORDER BY rowid`,
    );
    for (const row of segmentless.all()) addFirst.run(generateId(), randomUUID(), String(row.id));
  },
  // 图片的描述：按图的内容哈希一行，所有会话共用（见 captions.ts）
  `
CREATE TABLE image_captions (
  hash       TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  status     TEXT NOT NULL,
  text       TEXT,
  failures   INTEGER NOT NULL,
  model      TEXT,
  updated_at TEXT NOT NULL
);

-- 上传到模型服务的 Files API 的图（见 file-refs.ts）：按账号（base URL 加 API key 的哈希）和图的内容哈希一行
CREATE TABLE file_uploads (
  account    TEXT NOT NULL,
  hash       TEXT NOT NULL,
  file_id    TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (account, hash)
);
`,
  // 合并往事（见 memory-merge.ts）：往事是 memories 里 digest 为 1 的一行，每个会话至多一条（唯一索引保证）；留底记下
  // 动的是不是往事。已有的记忆、留底都是普通的。另记上一次定时合并开始的时间（只有一行）
  `
ALTER TABLE memories ADD COLUMN digest INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX memories_digest ON memories(conversation_id) WHERE digest = 1;
ALTER TABLE memory_backups ADD COLUMN digest INTEGER NOT NULL DEFAULT 0;

CREATE TABLE memory_merge_schedule (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at TEXT NOT NULL
);
`,
  // 几个会话的记忆合并成一份（ADR-0042，见 memory-joins.ts）：会话、记忆各记着用不用、是不是合并后的那份，已有的都不是；
  // 编号、往事至多一条的唯一索引各分成两个，会话自己的和合并后的那份各管各的。memories、memory_backups 的
  // conversation_id 意思不变：在哪个会话里新增的。
  // 留底的 join_id 是带它进合并后那份的那一次合并，或者进了以后才记下的留底当时最近的一次；会话自己的为空。原样里不存
  // 留底，撤销靠它分清哪些要还给会话。
  // own_version（JSON，见 Memory 的 ownVersion）跟着一条记忆走：在合并后的那份里、在留底里、在原样里都带着
  // memory_joins 的 tidied_at、tidy_attempts：合并以后整理重复的做完的时间、试过几次
  `
ALTER TABLE conversations ADD COLUMN shared_memory INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memories ADD COLUMN own_version TEXT;
ALTER TABLE memory_backups ADD COLUMN join_id INTEGER;
ALTER TABLE memory_backups ADD COLUMN own_version TEXT;

DROP INDEX memories_ref;
DROP INDEX memories_digest;
CREATE UNIQUE INDEX memories_ref           ON memories(conversation_id, ref) WHERE shared = 0;
CREATE UNIQUE INDEX memories_digest        ON memories(conversation_id) WHERE digest = 1 AND shared = 0;
CREATE UNIQUE INDEX memories_shared_ref    ON memories(ref) WHERE shared = 1;
CREATE UNIQUE INDEX memories_shared_digest ON memories(digest) WHERE digest = 1 AND shared = 1;

CREATE TABLE memory_joins (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  joined_at      TEXT NOT NULL,
  joined_by      TEXT NOT NULL,
  owner          TEXT,
  existing       INTEGER NOT NULL,
  duplicates     INTEGER NOT NULL,
  total          INTEGER NOT NULL,
  has_originals  INTEGER NOT NULL DEFAULT 1,
  tidied_at      TEXT,
  tidy_attempts  INTEGER NOT NULL DEFAULT 0,
  undone_at      TEXT
);

CREATE TABLE memory_join_conversations (
  join_id         INTEGER NOT NULL REFERENCES memory_joins(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  joined          INTEGER NOT NULL,
  memories        INTEGER NOT NULL,
  PRIMARY KEY (join_id, conversation_id)
);

CREATE TABLE memory_join_originals (
  id              INTEGER PRIMARY KEY,
  join_id         INTEGER NOT NULL REFERENCES memory_joins(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  ref             TEXT NOT NULL,
  content         TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL,
  updated_by      TEXT NOT NULL,
  digest          INTEGER NOT NULL,
  shared          INTEGER NOT NULL,
  own_version     TEXT
);
CREATE INDEX memory_join_originals_join ON memory_join_originals(join_id);
CREATE INDEX memory_join_originals_ref  ON memory_join_originals(ref);
`,
  // 2026-12-23 23:56（北京时间）有一张图写描述时被内容过滤拦下，那时把它当成拒收图片，记成了读不了、以后不再写。图没有
  // 问题，删掉这一条，下次用到时重写。只删那一分钟里的：别的读不了是模型服务真的不收
  `
DELETE FROM image_captions
WHERE status = 'unreadable'
  AND updated_at >= '2026-12-23T15:56:00.000Z' AND updated_at < '2026-12-23T15:57:00.000Z';
`,
  // 以前的调用不补：升级之前能手动换来源，不知道是哪一家做的
  `
CREATE TABLE model_call_sources (
  call_id           INTEGER NOT NULL REFERENCES model_calls(id),
  position          INTEGER NOT NULL,
  source_id         TEXT NOT NULL,
  model             TEXT NOT NULL,
  attempts          INTEGER NOT NULL,
  failure           TEXT,
  input_tokens      INTEGER,
  cache_read_tokens INTEGER,
  output_tokens     INTEGER,
  reasoning_tokens  INTEGER,
  PRIMARY KEY (call_id, position)
) WITHOUT ROWID;

CREATE TABLE model_sources (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;
`,
  // 以前的事件不补：看不出它们回复过没有
  `
CREATE TABLE unanswered_events (
  message_id      TEXT PRIMARY KEY REFERENCES messages(id),
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  seq             INTEGER NOT NULL,
  details         TEXT NOT NULL
) WITHOUT ROWID;
`,
];

const schemaVersion = migrations.length;

/** 打开（不存在时新建）一个 SQLite 数据库文件作为存储。目录须已存在 */
export function openSqliteStorage(path: string, options: StorageOptions = {}): Storage {
  return openDatabase(path, options).storage;
}

/**
 * 新开一个内存里的库，建一个会话，同步交回它的存取（createMemoryStore 用）。库不用关，没人用了随对象一起回收
 */
export function openMemoryConversation(conversation: NewConversation): ConversationStore {
  const { createConversation, store } = openDatabase(':memory:');
  return store(createConversation(conversation));
}

/** 打开库，交回存储，和存储里同步的两步：新建会话、按 id 取会话的存取（不查会话在不在） */
function openDatabase(
  path: string,
  { newRef = randomRef, sharesMemory = () => false }: StorageOptions = {},
): {
  storage: Storage;
  createConversation: (conversation: NewConversation) => string;
  store: (conversationId: string) => ConversationStore;
} {
  const db = new DatabaseSync(path);
  try {
    migrate(db, { newRef });
  } catch (error) {
    db.close();
    throw error;
  }

  const insertConversation = db.prepare(
    `INSERT INTO conversations
       (id, platform, platform_conversation_id, title, created_at, shared_memory)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const conversationExists = db.prepare('SELECT 1 FROM conversations WHERE id = ?');
  // 单条 UPDATE … RETURNING：读出并加一在同一条语句里完成，多个连接（进程）同时取也不重号
  const reserveSeq = db.prepare(
    'UPDATE conversations SET next_seq = next_seq + 1 WHERE id = ? RETURNING next_seq - 1 AS seq',
  );
  const insertMessage = db.prepare(
    `INSERT INTO messages
       (id, conversation_id, seq, role, author_id, platform_message_id, created_at, ui_message)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertUnanswered = db.prepare(
    `INSERT INTO unanswered_events (message_id, conversation_id, seq, details) VALUES (?, ?, ?, ?)`,
  );
  const listUnanswered = db.prepare(
    'SELECT * FROM unanswered_events ORDER BY conversation_id, seq',
  );
  const deleteAnswered = db.prepare(
    'DELETE FROM unanswered_events WHERE conversation_id = ? AND seq < ?',
  );
  const deleteUnanswered = db.prepare('DELETE FROM unanswered_events WHERE message_id = ?');
  const listMessages = db.prepare(
    `SELECT seq, ui_message FROM messages
     WHERE conversation_id = ? AND seq >= ? AND seq < ? ORDER BY seq`,
  );
  const messageById = db.prepare(
    'SELECT ui_message FROM messages WHERE conversation_id = ? AND id = ?',
  );
  const messageByPlatformId = db.prepare(
    'SELECT ui_message FROM messages WHERE conversation_id = ? AND platform_message_id = ?',
  );
  // 在存下的 JSON 里按字面找（instr 区分大小写，不把 % _ 当通配符）；按会话走 messages_order 索引，几串字一起找时
  // 只扫一遍。按要找几串字各准备一条
  const containing = new Map<number, ReturnType<typeof db.prepare>>();
  const messagesContaining = (count: number) => {
    let statement = containing.get(count);
    if (statement === undefined) {
      const any = Array.from({ length: count }, () => 'instr(ui_message, ?) > 0').join(' OR ');
      statement = db.prepare(
        `SELECT ui_message FROM messages WHERE conversation_id = ? AND (${any}) ORDER BY seq DESC`,
      );
      containing.set(count, statement);
    }
    return statement;
  };
  const updateMessage = db.prepare(
    'UPDATE messages SET ui_message = ? WHERE conversation_id = ? AND id = ?',
  );
  const lastMessage = db.prepare(
    'SELECT seq, created_at FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT 1',
  );
  const firstMessage = db.prepare(
    'SELECT seq, created_at FROM messages WHERE conversation_id = ? ORDER BY seq LIMIT 1',
  );
  // 发言人：按 author_id 列（发言人 id 的副本）找。人发的消息 = 有发言人 id 的用户消息：这个口径靠的是事件不带发言人
  // （核心写事件时只有事件和时间，author_id 总是空的），助手的回复也没有；所以只看列，不逐行解析 ui_message 看是不是
  // 事件（20 万条的群里要多一倍的时间）。author_id 没有索引，每次现查：一个会话的走 messages_order 看遍这个会话的消息
  const humanMessage = `role = 'user' AND author_id IS NOT NULL`;
  const speakerActivity = db.prepare(
    `SELECT COUNT(*) AS n, MIN(created_at) AS first_at, MAX(created_at) AS last_at FROM messages
     WHERE conversation_id = ? AND author_id = ? AND ${humanMessage}`,
  );
  const speakerCount = db.prepare(
    `SELECT COUNT(DISTINCT author_id) AS n FROM messages WHERE conversation_id = ? AND ${humanMessage}`,
  );
  // 一个平台里最近的一条：按写入的先后（rowid）从后往前看，找到就停，说话多的人很快找到；找不到时看遍整张表。
  // 会话那一项前面的 + 让 SQLite 不走 messages_order（走它要按会话分批取出再排序，总要看遍）
  const latestOf = (condition: string) =>
    db.prepare(
      `SELECT json_extract(ui_message, '$.metadata.author') AS author FROM messages
       WHERE +conversation_id IN (SELECT id FROM conversations WHERE platform = :platform)
         AND ${humanMessage} AND ${condition}
       ORDER BY rowid DESC LIMIT 1`,
    );
  const latestSpeakerById = latestOf('author_id = :id');
  // 用户名：先在整条 JSON 里按字面粗筛（LIKE 不分 ASCII 的大小写，比逐条解析 JSON 快），再核对发言人的用户名
  const latestSpeakerByUsername = latestOf(
    `ui_message LIKE :pattern ESCAPE '\\'
         AND ltrim(lower(json_extract(ui_message, '$.metadata.author.username')), '@') = :username`,
  );
  // 一个平台的全部发言人：先只看列，按人和会话归拢，再各取最近写入的那一条的发言人，不逐条解析 JSON。
  // conversation_id 前面的 + 是不走索引：反正要看遍整张表，顺着表扫更快
  const allSpeakers = db.prepare(
    `WITH spoken AS (
       SELECT author_id, conversation_id, MAX(rowid) AS latest, MAX(created_at) AS last_at
       FROM messages
       WHERE +conversation_id IN (SELECT id FROM conversations WHERE platform = ?)
         AND ${humanMessage}
       GROUP BY author_id, conversation_id
     ), people AS (
       SELECT MAX(latest) AS latest, MAX(last_at) AS last_at,
         json_group_array(conversation_id ORDER BY latest DESC) AS conversation_ids
       FROM spoken GROUP BY author_id
     )
     SELECT json_extract(messages.ui_message, '$.metadata.author') AS author,
       people.last_at, people.conversation_ids
     FROM people JOIN messages ON messages.rowid = people.latest
     ORDER BY people.last_at DESC, people.latest DESC`,
  );
  const segmentColumns =
    'start_seq, start_reason, conversation_title, prior_summary, started_by, started_by_id, created_at, session_id';
  const currentSegment = db.prepare(
    `SELECT ${segmentColumns} FROM segments
     WHERE conversation_id = ? ORDER BY start_seq DESC LIMIT 1`,
  );
  // 标题取会话此刻的标题，与插入在同一条语句里。同一序号已有一段时什么也不做
  const insertSegment = db.prepare(
    `INSERT INTO segments
       (id, conversation_id, start_seq, start_reason, conversation_title, prior_summary,
        started_by, started_by_id, created_at, session_id)
     SELECT ?, id, ?, ?, title, ?, ?, ?, ?, ? FROM conversations WHERE id = ?
     ON CONFLICT (conversation_id, start_seq) DO NOTHING`,
  );
  // 把还没有消息的当前段改成清空的段。条件与改写在同一条语句里，是一次原子的写入：
  // 这一段还是当前段（startSeq 最大），而且序号不小于它的消息一条都没有。session id 换新的
  const clearSegment = db.prepare(
    `UPDATE segments
     SET start_reason = 'clear', prior_summary = NULL, started_by = :name, started_by_id = :authorId,
         created_at = :at, session_id = :sessionId,
         conversation_title = (SELECT title FROM conversations WHERE id = :conversation)
     WHERE conversation_id = :conversation AND start_seq = :start
       AND start_seq = (SELECT MAX(start_seq) FROM segments WHERE conversation_id = :conversation)
       AND NOT EXISTS
         (SELECT 1 FROM messages WHERE conversation_id = :conversation AND seq >= :start)`,
  );
  const findConversation = db.prepare(
    `SELECT id, platform_conversation_id, title FROM conversations
     WHERE platform = ? AND platform_conversation_id = ?`,
  );
  const listConversations = db.prepare(
    `SELECT id, platform_conversation_id, title FROM conversations
     WHERE platform = ? ORDER BY created_at, rowid`,
  );
  const updateTitle = db.prepare('UPDATE conversations SET title = ? WHERE id = ?');

  const insertCall = db.prepare(
    `INSERT INTO model_calls
       (conversation_id, purpose, summary_reason, reply_id, model, started_at, duration_ms,
        first_output_ms, attempts, outcome, finish_reason, input_tokens, cache_read_tokens,
        output_tokens, reasoning_tokens, error, steps, tool_calls)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const listCalls = db.prepare('SELECT * FROM model_calls WHERE conversation_id = ? ORDER BY id');
  const insertCallSource = db.prepare(
    `INSERT INTO model_call_sources
       (call_id, position, source_id, model, attempts, failure, input_tokens, cache_read_tokens,
        output_tokens, reasoning_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const listCallSources = db.prepare(
    'SELECT * FROM model_call_sources WHERE call_id = ? ORDER BY position',
  );
  const saveSourceName = db.prepare(
    `INSERT INTO model_sources (id, name) VALUES (?, ?)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name WHERE name <> excluded.name`,
  );
  const insertToolCall = db.prepare(
    `INSERT INTO tool_calls
       (conversation_id, reply_id, tool, step, started_at, duration_ms, outcome, error,
        output_chars, tool_call_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const listToolCalls = db.prepare(
    'SELECT * FROM tool_calls WHERE conversation_id = ? ORDER BY id',
  );

  // 读取：都走已有的索引（messages_order、segments_order、model_calls_time）
  const entryById = db.prepare(
    'SELECT seq, created_at, ui_message FROM messages WHERE conversation_id = ? AND id = ?',
  );
  const pageBefore = db.prepare(
    `SELECT seq, created_at, ui_message FROM messages
     WHERE conversation_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
  );
  // 条件为 NULL 的一项不筛；不数事件时看 ui_message 里的 metadata.event（事件不另存一列）。
  // 走 messages_order：会话加序号的范围
  const countAfter = db.prepare(
    `SELECT COUNT(*) AS n FROM messages
     WHERE conversation_id = :conversation AND seq > :after
       AND (:role IS NULL OR role = :role)
       AND (:events = 1 OR json_extract(ui_message, '$.metadata.event') IS NULL)`,
  );
  const listSegments = db.prepare(
    `SELECT ${segmentColumns} FROM segments WHERE conversation_id = ? ORDER BY start_seq`,
  );
  const allOverviews = db.prepare(`${overviewSelect} ORDER BY c.created_at, c.rowid`);
  const oneOverview = db.prepare(`${overviewSelect} WHERE c.id = :id`);
  const conversationTitles = db.prepare(
    'SELECT id, title FROM conversations ORDER BY created_at, rowid',
  );
  // 下面几句查模型调用的都走 model_calls_time
  const callGroups = db.prepare(
    `SELECT conversation_id, purpose, COUNT(*) AS calls, SUM(outcome = 'failed') AS failed,
       SUM(input_tokens) AS input_tokens,
       SUM(cache_read_tokens) AS cache_read_tokens,
       SUM(output_tokens) AS output_tokens,
       SUM(outcome = 'completed') AS completed,
       SUM(duration_ms) FILTER (WHERE outcome = 'completed') AS total_ms,
       MAX(duration_ms) FILTER (WHERE outcome = 'completed') AS max_ms,
       COUNT(first_output_ms) FILTER (WHERE outcome = 'completed') AS first_output_completed,
       SUM(first_output_ms) FILTER (WHERE outcome = 'completed') AS first_output_total_ms
     FROM model_calls WHERE started_at >= ? AND started_at < ?
     GROUP BY conversation_id, purpose`,
  );
  const countCallsBefore = db.prepare('SELECT COUNT(*) AS n FROM model_calls WHERE started_at < ?');
  const firstCall = db.prepare('SELECT MIN(started_at) AS at FROM model_calls');
  // SQLite 选的是 tool_calls_tool（按工具名有序，分组不用另排，代价是扫一遍整个索引），不是 tool_calls_time；
  // 一天的工具调用不多，不强制索引
  const toolTotals = db.prepare(
    `SELECT tool, COUNT(*) AS total, COALESCE(SUM(outcome <> 'completed'), 0) AS failed
     FROM tool_calls WHERE started_at >= ?
     GROUP BY tool ORDER BY tool`,
  );
  const replyStarts = db.prepare(
    `SELECT started_at FROM model_calls
     WHERE started_at >= ? AND purpose = 'reply' AND outcome = 'completed'
     ORDER BY started_at, id`,
  );
  // 索引按开始时刻有序，分组和排序都不用另排
  const tokensByStart = db.prepare(
    `SELECT started_at,
       COALESCE(SUM(input_tokens), 0) AS input_tokens,
       COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
       COALESCE(SUM(output_tokens), 0) AS output_tokens
     FROM model_calls WHERE started_at >= ?
     GROUP BY started_at ORDER BY started_at`,
  );

  // 按结束时间（开始加耗时，毫秒）取最晚的，同一时刻的取后写入的。结束时间没有索引，
  // 要看一遍完成的回复；只在启动时查一次
  const latestReply = db.prepare(
    `SELECT conversation_id, reply_id, started_at, duration_ms FROM model_calls
     WHERE purpose = 'reply' AND outcome = 'completed'
     ORDER BY unixepoch(started_at, 'subsec') * 1000 + duration_ms DESC, id DESC LIMIT 1`,
  );

  // 任务：要到点的、最近的到点走 tasks_due，按会话列出走 tasks_conversation
  const insertTask = db.prepare(
    `INSERT INTO tasks
       (conversation_id, action, schedule, source_author_id, source_author_name,
        source_message_id, source_platform_message_id, status, next_due_at, created_at, ref,
        source_plugin)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
     RETURNING *`,
  );
  const taskById = db.prepare('SELECT * FROM tasks WHERE id = ?');
  // 走 tasks_ref
  const taskByRef = db.prepare('SELECT * FROM tasks WHERE ref = ?');
  // 条件为 NULL 的一项不筛；已结束的（不是进行中的）只要结束时间不早于 since 的。
  // 按会话列出另用一条：写成 (:conversation IS NULL OR …) 时 SQLite 用不上 tasks_conversation
  const taskFilter = `(:status IS NULL OR status = :status)
       AND (:since IS NULL OR status = 'active' OR ended_at >= :since)`;
  const listTasks = db.prepare(`SELECT * FROM tasks WHERE ${taskFilter} ORDER BY id`);
  const listConversationTasks = db.prepare(
    `SELECT * FROM tasks WHERE conversation_id = :conversation AND ${taskFilter} ORDER BY id`,
  );
  const dueTasks = db.prepare(
    `SELECT * FROM tasks WHERE status = 'active' AND next_due_at <= ? ORDER BY next_due_at, id`,
  );
  const nextDueAt = db.prepare("SELECT MIN(next_due_at) AS at FROM tasks WHERE status = 'active'");

  // 记忆与留底。一个会话用自己的那份，或者合并后的那份（ADR-0042，conversations.shared_memory）：读写一份的语句两种各
  // 准备一套，按会话的操作先取它该用的那一套（memorySetOf），写法一样。自己的走 memories_ref、
  // memory_backups_conversation，合并后的走 memories_shared_ref。普通记忆是 digest 为 0 的行，往事是为 1 的那一行
  const memorySet = (shared: boolean) => {
    const own = 'conversation_id = :conversation AND';
    const memories = shared ? 'shared = 1' : `${own} shared = 0`;
    const backups = shared ? 'join_id IS NOT NULL' : `${own} join_id IS NULL`;
    const prepare = (sql: string) => {
      const statement = db.prepare(sql);
      // 合并后的那份的语句里没有 :conversation，照样给它
      statement.setAllowUnknownNamedParameters(true);
      return statement;
    };
    return {
      shared,
      list: prepare(
        `SELECT * FROM memories WHERE ${memories} AND digest = 0 ORDER BY created_at, id`,
      ),
      count: prepare(`SELECT COUNT(*) AS n FROM memories WHERE ${memories} AND digest = 0`),
      // 按编号找一条：digest 为 0 只找普通的，为 1 只找往事
      byRef: prepare(
        `SELECT * FROM memories WHERE ${memories} AND ref = :ref AND digest = :digest`,
      ),
      // 编号有没有被这一份的记忆（普通的、往事都算）占着
      refTaken: prepare(`SELECT 1 FROM memories WHERE ${memories} AND ref = :ref`),
      digest: prepare(`SELECT * FROM memories WHERE ${memories} AND digest = 1`),
      update: prepare(
        `UPDATE memories
         SET content = :content, updated_at = :at, updated_by = :by, own_version = :own
         WHERE ${memories} AND ref = :ref AND digest = :digest
         RETURNING *`,
      ),
      delete: prepare(`DELETE FROM memories WHERE ${memories} AND ref = :ref`),
      clear: prepare(`DELETE FROM memories WHERE ${memories}`),
      backups: prepare(
        `SELECT * FROM memory_backups
         WHERE ${backups} AND (:since IS NULL OR changed_at >= :since)
         ORDER BY changed_at DESC, id DESC`,
      ),
      backup: prepare(`SELECT * FROM memory_backups WHERE ${backups} AND id = :id`),
    };
  };
  const ownMemories = memorySet(false);
  const sharedMemories = memorySet(true);
  const usesShared = db.prepare('SELECT 1 FROM conversations WHERE id = ? AND shared_memory = 1');
  const memorySetOf = (conversationId: string) =>
    usesShared.get(conversationId) ? sharedMemories : ownMemories;
  // 新编号要避开的：这个会话的记忆和留底里用过的；合并过的话，还有合并后的那份里的，和存着的原样里的（撤销时按编号认
  // 哪些是合并以后新增的，新增的不能和原样里的撞上）
  const memoryRefUsed = db.prepare(
    `SELECT EXISTS (SELECT 1 FROM memories
           WHERE ref = :ref AND (conversation_id = :conversation OR shared = 1))
         OR EXISTS (SELECT 1 FROM memory_backups
           WHERE ref = :ref AND (conversation_id = :conversation OR join_id IS NOT NULL))
         OR EXISTS (SELECT 1 FROM memory_join_originals WHERE ref = :ref)
       AS used`,
  );
  const insertMemory = db.prepare(
    `INSERT INTO memories
       (conversation_id, ref, content, created_at, updated_at, created_by, updated_by, digest,
        shared, own_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertBackup = db.prepare(
    `INSERT INTO memory_backups
       (conversation_id, kind, ref, content, created_at, updated_at, created_by, updated_by,
        changed_at, changed_by, digest, join_id, own_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteBackup = db.prepare('DELETE FROM memory_backups WHERE id = ?');
  const pruneBackups = db.prepare('DELETE FROM memory_backups WHERE changed_at < ?');
  // 上一次定时合并往事的时间：只有一行
  const lastMerge = db.prepare('SELECT last_run_at FROM memory_merge_schedule WHERE id = 1');
  const setLastMerge = db.prepare(
    `INSERT INTO memory_merge_schedule (id, last_run_at) VALUES (1, ?)
     ON CONFLICT (id) DO UPDATE SET last_run_at = excluded.last_run_at`,
  );

  // 上传到 Files API 的图：按主键取、写；按文件 id 删时 id 放进一个 JSON 数组
  const uploadByHash = db.prepare('SELECT * FROM file_uploads WHERE account = ? AND hash = ?');
  const putUpload = db.prepare(
    `INSERT INTO file_uploads (account, hash, file_id, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, hash) DO UPDATE SET
       file_id = excluded.file_id, expires_at = excluded.expires_at`,
  );
  const deleteUploads = db.prepare(
    'DELETE FROM file_uploads WHERE account = ? AND file_id IN (SELECT value FROM json_each(?))',
  );

  // 图片的描述：按主键取；几张一起取时哈希放进一个 JSON 数组
  const captionsByHash = db.prepare(
    'SELECT * FROM image_captions WHERE hash IN (SELECT value FROM json_each(?))',
  );
  // 种类以第一次写的为准：已经有这一行时不改它
  const putCaption = db.prepare(
    `INSERT INTO image_captions (hash, kind, status, text, failures, model, updated_at)
     VALUES (:hash, :kind, :status, :text, :failures, :model, :at)
     ON CONFLICT (hash) DO UPDATE SET
       status = excluded.status, text = excluded.text, failures = excluded.failures,
       model = excluded.model, updated_at = excluded.updated_at`,
  );

  const ensureConversation = (conversationId: string): void => {
    if (!conversationExists.get(conversationId)) throw new Error(`会话 ${conversationId} 不存在`);
  };

  /**
   * 写入一条记忆，各项照给的（往事写成往事），返回写成的样子。会话用的是合并后的那份时写进那一份，origin 照给的，没给时
   * 是这个会话；写进会话自己的那份时不带 origin、ownVersion
   */
  const putMemory = (conversationId: string, { origin, ownVersion, ...memory }: Memory): Memory => {
    const { shared } = memorySetOf(conversationId);
    const from = shared ? (origin ?? conversationId) : conversationId;
    insertMemory.run(
      from,
      memory.ref,
      memory.content,
      memory.createdAt,
      memory.updatedAt,
      memory.createdBy,
      memory.updatedBy,
      memory.digest ? 1 : 0,
      shared ? 1 : 0,
      shared ? jsonOf(ownVersion) : null,
    );
    if (!shared) return memory;
    return { ...memory, origin: from, ...(ownVersion ? { ownVersion } : {}) };
  };

  /** 这个会话的记忆和留底里都没用过的新编号（恢复被删的记忆时要拿回原来的编号），另见 memoryRefUsed */
  const freshMemoryRef = (conversationId: string): string =>
    pickRef(
      () => newRef('memory'),
      (candidate) =>
        Number(memoryRefUsed.get({ conversation: conversationId, ref: candidate })?.used) === 1,
    );

  /** 把一条记忆此刻的样子记进留底，连同动的时间、谁动的。合并后的那份里的记在新增它的会话名下 */
  const backUp = (
    conversationId: string,
    kind: MemoryBackup['kind'],
    memory: Memory,
    changedAt: string,
    changedBy: MemoryActor,
  ): void => {
    insertBackup.run(
      memory.origin ?? conversationId,
      kind,
      memory.ref,
      memory.content,
      memory.createdAt,
      memory.updatedAt,
      memory.createdBy,
      memory.updatedBy,
      changedAt,
      changedBy,
      memory.digest ? 1 : 0,
      memory.origin === undefined ? null : (joins.current()?.id ?? null),
      jsonOf(memory.ownVersion),
    );
  };

  const joins = memoryJoins(db, { sharesMemory, newRef: () => newRef('memory'), backUp });
  /** 这个会话用的是哪一次合并的那份；用自己的时为 undefined */
  const shareOf = (conversationId: string): number | undefined =>
    usesShared.get(conversationId) ? joins.current()?.id : undefined;

  const reserve = (conversationId: string): number => {
    const row = reserveSeq.get(conversationId);
    if (!row) throw new Error(`会话 ${conversationId} 不存在`);
    return Number(row.seq);
  };

  const insert = (conversationId: string, message: Message, seq: number): void => {
    const platformMessageId = message.metadata?.platformMessageId;
    try {
      // 这几列是 ui_message 的副本，用于查询；读取以 ui_message 为准
      insertMessage.run(
        message.id,
        conversationId,
        seq,
        message.role,
        message.metadata?.author?.id ?? null,
        platformMessageId ?? null,
        message.metadata?.createdAt ?? new Date().toISOString(),
        JSON.stringify(message),
      );
    } catch (error) {
      // 撞上 messages_platform 唯一索引：这条平台消息已经写入过
      if (platformMessageId !== undefined && isPlatformMessageConflict(error)) {
        throw new DuplicateMessageError(platformMessageId);
      }
      throw error;
    }
  };

  const entries = (conversationId: string, { from, before }: SeqRange = {}) =>
    listMessages.all(conversationId, from ?? 0, before ?? Number.MAX_SAFE_INTEGER).map((row) => ({
      seq: Number(row.seq),
      message: JSON.parse(String(row.ui_message)) as Message,
    }));

  const addSegment = (
    conversationId: string,
    segment: NewSegment | { startSeq: 1; startReason: 'first' },
  ): boolean => {
    const startedBy = 'startedBy' in segment ? segment.startedBy : undefined;
    const { changes } = insertSegment.run(
      generateId(),
      segment.startSeq,
      segment.startReason,
      'priorSummary' in segment ? segment.priorSummary : null,
      startedBy?.name ?? null,
      startedBy?.id ?? null,
      new Date().toISOString(),
      randomUUID(),
      conversationId,
    );
    return Number(changes) > 0;
  };

  const callTotals = (ranges: readonly TimeRange[]): CallTotals[] => {
    const titles = new Map(
      conversationTitles.all().map((row) => [String(row.id), optional(row.title)]),
    );
    return ranges.map(({ since, until }) =>
      callTotalsOf(callGroups.all(since, until).map(callGroup), titles),
    );
  };

  /** 这个会话该用的那份里的全部普通记忆 */
  const memoriesOf = (conversationId: string): Memory[] =>
    memorySetOf(conversationId).list.all({ conversation: conversationId }).map(memoryFrom);

  /** 这个会话该用的那份里的往事 */
  const digestOf = (conversationId: string): Memory | undefined => {
    const row = memorySetOf(conversationId).digest.get({ conversation: conversationId });
    return row && memoryFrom(row);
  };

  /** 按编号找一条，digest 时只找往事，不然只找普通的 */
  const memoryOf = (conversationId: string, ref: string, digest: boolean): Memory | undefined => {
    const row = memorySetOf(conversationId).byRef.get({
      conversation: conversationId,
      ref,
      digest: digest ? 1 : 0,
    });
    return row && memoryFrom(row);
  };

  /**
   * 把 before 这一条（刚读出来的）换成 next 这一版，返回换了以后的。elsewhere 是 next 不是在新增它的会话里写成的（见
   * Memory 的 ownVersion）；往事撤销合并时不留，不用记
   */
  const changeMemory = (
    conversationId: string,
    before: Memory,
    next: MemoryVersion,
    elsewhere: boolean,
  ): Memory =>
    memoryFrom(
      memorySetOf(conversationId).update.get({
        conversation: conversationId,
        ref: before.ref,
        digest: before.digest ? 1 : 0,
        content: next.content,
        at: next.updatedAt,
        by: next.updatedBy,
        own: jsonOf(ownVersionAfter(before, next, elsewhere && !before.digest)),
      })!,
    );

  /** 在 conversationId 里动 memory，是不是在别处动的：它在合并后的那份里，是别的会话新增的 */
  const fromElsewhere = (conversationId: string, { origin }: Memory): boolean =>
    origin !== undefined && origin !== conversationId;

  /** 能不能放回这一条：编号没被占着；是往事的话，还没有别的往事 */
  const fits = (conversationId: string, { ref, digest }: Memory): boolean =>
    !memorySetOf(conversationId).refTaken.get({ conversation: conversationId, ref }) &&
    !(digest && digestOf(conversationId));

  /**
   * 会话一段都没有：建会话时就写进第一段，升到版本 10 时给以前没有段的会话补上了，只在库被手改过时出现。
   * 读的时候不补写（补写会生成新的 session id），当作出错
   */
  const noSegment = (conversationId: string) => new Error(`会话 ${conversationId} 没有段`);

  const storedMessage = (row: Record<string, unknown>): StoredMessage => ({
    seq: Number(row.seq),
    createdAt: String(row.created_at),
    message: JSON.parse(String(row.ui_message)) as Message,
  });

  const store = (conversationId: string): ConversationStore => ({
    async list(range) {
      return entries(conversationId, range).map((entry) => entry.message);
    },
    async entries(range) {
      return entries(conversationId, range);
    },
    async get(id) {
      const row = messageById.get(conversationId, id);
      return row && (JSON.parse(String(row.ui_message)) as Message);
    },
    async entry(id) {
      const row = entryById.get(conversationId, id);
      return row && storedMessage(row);
    },
    async page({ before, limit }) {
      // 多取一条，看这批之前还有没有
      const rows = pageBefore.all(conversationId, before ?? Number.MAX_SAFE_INTEGER, limit + 1);
      return {
        entries: rows.slice(0, limit).reverse().map(storedMessage),
        hasMore: rows.length > limit,
      };
    },
    async count({ after = 0, role, excludeEvents = false } = {}) {
      const row = countAfter.get({
        conversation: conversationId,
        after,
        role: role ?? null,
        events: excludeEvents ? 0 : 1,
      });
      return Number(row?.n ?? 0);
    },
    async findByPlatformMessageId(platformMessageId) {
      const row = messageByPlatformId.get(conversationId, platformMessageId);
      return row && (JSON.parse(String(row.ui_message)) as Message);
    },
    async findContaining(texts) {
      if (texts.length === 0) return [];
      return messagesContaining(texts.length)
        .all(conversationId, ...texts)
        .map((row) => JSON.parse(String(row.ui_message)) as Message);
    },
    async update(id, change) {
      // 从读到写不能有 await：隔一个微任务，同时在改这一条的就可能插进来，后写的盖掉先写的
      const row = messageById.get(conversationId, id);
      const changed = row && change(JSON.parse(String(row.ui_message)) as Message);
      if (changed) updateMessage.run(JSON.stringify(changed), conversationId, id);
      return changed;
    },
    async last() {
      const row = lastMessage.get(conversationId);
      return row && { seq: Number(row.seq), createdAt: String(row.created_at) };
    },
    async first() {
      const row = firstMessage.get(conversationId);
      return row && { seq: Number(row.seq), createdAt: String(row.created_at) };
    },
    async speakerActivity(authorId) {
      const row = speakerActivity.get(conversationId, authorId);
      const messages = Number(row?.n ?? 0);
      return messages === 0
        ? { messages }
        : { messages, firstAt: String(row!.first_at), lastAt: String(row!.last_at) };
    },
    async speakerCount() {
      return Number(speakerCount.get(conversationId)?.n ?? 0);
    },
    async add(message, seq, unanswered) {
      if (unanswered === undefined) {
        insert(conversationId, message, seq ?? reserve(conversationId));
        return;
      }
      transaction(db, 'BEGIN', () => {
        const own = seq ?? reserve(conversationId);
        insert(conversationId, message, own);
        insertUnanswered.run(message.id, conversationId, own, unanswered);
      });
    },
    async reserve() {
      return reserve(conversationId);
    },
    async currentSegment() {
      const row = currentSegment.get(conversationId);
      if (!row) throw noSegment(conversationId);
      return storedSegment(row);
    },
    async segments() {
      const rows = listSegments.all(conversationId);
      if (rows.length === 0) throw noSegment(conversationId);
      return rows.map(storedSegment);
    },
    async addSegment(segment) {
      return addSegment(conversationId, segment);
    },
    async clearSegment({ startSeq, startedBy }) {
      const { changes } = clearSegment.run({
        conversation: conversationId,
        start: startSeq,
        name: startedBy.name,
        authorId: startedBy.id ?? null,
        at: new Date().toISOString(),
        sessionId: randomUUID(),
      });
      return Number(changes) > 0;
    },
    async recordCall(call) {
      transaction(db, 'BEGIN', () => {
        const { lastInsertRowid } = insertCall.run(
          conversationId,
          call.purpose,
          call.summaryReason ?? null,
          call.replyId ?? null,
          call.model,
          call.startedAt,
          call.durationMs,
          call.firstOutputMs ?? null,
          call.attempts,
          call.outcome,
          call.finishReason ?? null,
          call.inputTokens ?? null,
          call.cacheReadTokens ?? null,
          call.outputTokens ?? null,
          call.reasoningTokens ?? null,
          call.error ?? null,
          call.steps ?? null,
          call.toolCalls ?? null,
        );
        call.sources?.forEach((source, at) => {
          insertCallSource.run(
            lastInsertRowid,
            at + 1,
            source.sourceId,
            source.model,
            source.attempts,
            source.failure ?? null,
            source.inputTokens ?? null,
            source.cacheReadTokens ?? null,
            source.outputTokens ?? null,
            source.reasoningTokens ?? null,
          );
        });
      });
    },
    async calls() {
      return listCalls.all(conversationId).map((row) => {
        const sources = listCallSources.all(row.id!).map(callSource);
        return { ...modelCall(row), ...(sources.length === 0 ? {} : { sources }) };
      });
    },
    async recordToolCall(call) {
      insertToolCall.run(
        conversationId,
        call.replyId,
        call.tool,
        call.step,
        call.startedAt,
        call.durationMs,
        call.outcome,
        call.error ?? null,
        call.outputChars ?? null,
        call.toolCallId ?? null,
      );
    },
    async toolCalls() {
      return listToolCalls.all(conversationId).map(toolCall);
    },
    async memories() {
      return memoriesOf(conversationId);
    },
    async memoryDigest() {
      return digestOf(conversationId);
    },
    async sharedMemory() {
      return usesShared.get(conversationId) !== undefined;
    },
  });

  /** 新建会话，同时写入它的第一段，返回会话 id */
  const createConversation = ({
    platform,
    platformConversationId,
    title,
  }: NewConversation): string => {
    const id = generateId();
    transaction(db, 'BEGIN', () => {
      insertConversation.run(
        id,
        platform,
        platformConversationId ?? null,
        title ?? null,
        new Date().toISOString(),
        joins.includes({ id, platform, platformConversationId }) ? 1 : 0,
      );
      addSegment(id, { startSeq: 1, startReason: 'first' });
    });
    return id;
  };

  const storage: Storage = {
    async createConversation(conversation) {
      return createConversation(conversation);
    },
    async openConversation(id) {
      if (!conversationExists.get(id)) throw new Error(`会话 ${id} 不存在`);
      return store(id);
    },
    async findConversation(platform, platformConversationId) {
      const row = findConversation.get(platform, platformConversationId);
      return row && conversationInfo(row);
    },
    async listConversations(platform) {
      return listConversations.all(platform).map(conversationInfo);
    },
    async latestSpeaker(platform, query) {
      let row: Record<string, unknown> | undefined;
      if ('id' in query) {
        row = latestSpeakerById.get({ platform, id: query.id });
      } else {
        const username = speakerUsername(query.username);
        if (username === '') return undefined;
        const pattern = `%${username.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        row = latestSpeakerByUsername.get({ platform, pattern, username });
      }
      return row && speakerOf(String(row.author));
    },
    async speakers(platform) {
      return allSpeakers.all(platform).flatMap((row) => {
        const speaker = speakerOf(String(row.author));
        if (speaker?.id === undefined) return [];
        return {
          ...speaker,
          id: speaker.id,
          lastAt: String(row.last_at),
          conversationIds: JSON.parse(String(row.conversation_ids)) as string[],
        };
      });
    },
    async updateTitle(id, title) {
      if (updateTitle.run(title ?? null, id).changes === 0) throw new Error(`会话 ${id} 不存在`);
    },
    async overviews({ textChars = defaultTextChars } = {}) {
      return allOverviews.all({ chars: textChars }).map(overview);
    },
    async overview(id, { textChars = defaultTextChars } = {}) {
      const row = oneOverview.get({ id, chars: textChars });
      return row && overview(row);
    },
    async callSummary(since) {
      const byStart = tokensByStart.all(since).map((row) => ({
        startedAt: String(row.started_at),
        inputTokens: Number(row.input_tokens),
        cacheReadTokens: Number(row.cache_read_tokens),
        outputTokens: Number(row.output_tokens),
      }));
      return {
        ...callTotals([{ since, until: noEnd }])[0]!,
        ...sumTokens(byStart),
        replyStarts: replyStarts.all(since).map((row) => String(row.started_at)),
        tokensByStart: byStart,
        callsBefore: Number(countCallsBefore.get(since)?.n ?? 0),
      };
    },
    async callTotals(ranges) {
      return callTotals(ranges);
    },
    async firstCallAt() {
      return optional(firstCall.get()?.at);
    },
    async toolCallTotals(since) {
      return toolTotals.all(since).map((row) => ({
        tool: String(row.tool),
        total: Number(row.total),
        failed: Number(row.failed),
      }));
    },
    async lastReply() {
      const row = latestReply.get();
      if (!row) return undefined;
      return {
        conversationId: String(row.conversation_id),
        replyId: optional(row.reply_id),
        endedAt: endOf(String(row.started_at), Number(row.duration_ms)),
      };
    },
    async saveSourceNames(sources) {
      transaction(db, 'BEGIN', () => {
        for (const { id, name } of sources) saveSourceName.run(id, name);
      });
    },
    async createTask({ conversationId, action, schedule, source, plugin, nextDueAt, createdAt }) {
      // 外键也会拦，这里先查，报错写明是哪个会话不存在
      ensureConversation(conversationId);
      const scheduleJson = JSON.stringify(normalizeSchedule(schedule));
      const next = nextDueAt === undefined ? null : isoTime(nextDueAt);
      const created = isoTime(createdAt ?? new Date().toISOString());
      // 编号全库不重复：撞上已有的就重新生成（查与写之间没有 await；唯一索引兜底）
      const ref = pickRef(
        () => newRef('task'),
        (candidate) => taskByRef.get(candidate) !== undefined,
      );
      const row = insertTask.get(
        conversationId,
        action,
        scheduleJson,
        source.author.id ?? null,
        source.author.name,
        source.messageId,
        source.platformMessageId ?? null,
        next,
        created,
        ref,
        plugin ?? null,
      );
      return task(row!);
    },
    async getTask(id) {
      const row = taskById.get(id);
      return row && task(row);
    },
    async getTaskByRef(ref) {
      const row = taskByRef.get(ref);
      return row && task(row);
    },
    async listTasks({ conversationId, status, endedSince } = {}) {
      const filter = {
        status: status ?? null,
        since: endedSince === undefined ? null : isoTime(endedSince),
      };
      const rows =
        conversationId === undefined
          ? listTasks.all(filter)
          : listConversationTasks.all({ ...filter, conversation: conversationId });
      return rows.map(task);
    },
    async updateTask(id, changes) {
      // 先换好写法：时间不合法时抛错，任务不变。只改给出的项（null 也是给出，清掉这一列）
      const normalized = normalizeChanges(changes);
      const given = (Object.keys(taskColumns) as Array<keyof TaskChanges>).filter(
        (key) => normalized[key] !== undefined,
      );
      const row =
        given.length === 0
          ? taskById.get(id)
          : db
              .prepare(
                `UPDATE tasks SET ${given.map((key) => `${taskColumns[key]} = ?`).join(', ')}
                 WHERE id = ? RETURNING *`,
              )
              .get(
                ...given.map((key) =>
                  // schedule 存成 JSON，与新建时相同
                  key === 'schedule'
                    ? JSON.stringify(normalized.schedule)
                    : (normalized[key] ?? null),
                ),
                id,
              );
      if (!row) throw new Error(`任务 ${id} 不存在`);
      return task(row);
    },
    async dueTasks(at) {
      return dueTasks.all(isoTime(at)).map(task);
    },
    async nextDueAt() {
      return optional(nextDueAt.get()?.at);
    },
    async unansweredEvents() {
      return listUnanswered.all().map((row) => ({
        messageId: String(row.message_id),
        conversationId: String(row.conversation_id),
        seq: Number(row.seq),
        details: String(row.details),
      }));
    },
    async markAnswered(conversationId, before) {
      deleteAnswered.run(conversationId, before);
    },
    async dropUnanswered(messageId) {
      deleteUnanswered.run(messageId);
    },
    async listMemories(conversationId) {
      ensureConversation(conversationId);
      return memoriesOf(conversationId);
    },
    async countMemories(conversationId) {
      ensureConversation(conversationId);
      const row = memorySetOf(conversationId).count.get({ conversation: conversationId });
      return Number(row?.n ?? 0);
    },
    async memoryDigest(conversationId) {
      ensureConversation(conversationId);
      return digestOf(conversationId);
    },
    async addMemory({ conversationId, content, by, at }) {
      ensureConversation(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      return putMemory(conversationId, {
        ref: freshMemoryRef(conversationId),
        content,
        createdAt: time,
        updatedAt: time,
        createdBy: by,
        updatedBy: by,
      });
    },
    // 从这里起，记忆、留底的几个操作在事务里先读再写（看那一条在不在、写留底、改或删），用的是 BEGIN（开始时不拿
    // 写锁，到写的时候才拿）：只有一个进程写库时没有问题。有第二个写库的进程时要改成 BEGIN IMMEDIATE（一开始就拿
    // 写锁），不然读完要写时可能因为对方先写了而出错（SQLITE_BUSY）
    async updateMemory({ conversationId, ref, content, by, digest = false, backup = false, at }) {
      ensureConversation(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      return transaction(db, 'BEGIN', () => {
        const before = memoryOf(conversationId, ref, digest);
        if (!before) return undefined;
        if (backup) backUp(conversationId, 'update', before, time, by);
        const next = { content, updatedAt: time, updatedBy: by };
        return changeMemory(conversationId, before, next, fromElsewhere(conversationId, before));
      });
    },
    async deleteMemories({ conversationId, refs, by, digest = false, backup = false, at }) {
      ensureConversation(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      const wanted = new Set(refs);
      return transaction(db, 'BEGIN', () => {
        const digestNow = digest ? digestOf(conversationId) : undefined;
        const pool = digest ? (digestNow ? [digestNow] : []) : memoriesOf(conversationId);
        const found = pool.filter((item) => wanted.has(item.ref));
        if (found.length < wanted.size) {
          const present = new Set(found.map((item) => item.ref));
          return { missing: [...wanted].filter((ref) => !present.has(ref)) };
        }
        const set = memorySetOf(conversationId);
        for (const item of found) {
          if (backup) backUp(conversationId, 'delete', item, time, by);
          set.delete.run({ conversation: conversationId, ref: item.ref });
        }
        return { deleted: found };
      });
    },
    async clearMemories(conversationId) {
      ensureConversation(conversationId);
      return transaction(db, 'BEGIN', () => {
        const all = memoriesOf(conversationId);
        const digest = digestOf(conversationId);
        if (digest) all.push(digest);
        memorySetOf(conversationId).clear.run({ conversation: conversationId });
        return all;
      });
    },
    async putBackMemories(conversationId, memories) {
      ensureConversation(conversationId);
      // 先换好写法：时间不合法时抛错，什么都不放回
      const items = memories.map(normalizeMemory);
      return transaction(db, 'BEGIN', () => {
        const restored: Memory[] = [];
        const taken: string[] = [];
        for (const item of items) {
          if (fits(conversationId, item)) restored.push(putMemory(conversationId, item));
          else taken.push(item.ref);
        }
        return { restored, taken };
      });
    },
    async listMemoryBackups(conversationId, { since } = {}) {
      ensureConversation(conversationId);
      return memorySetOf(conversationId)
        .backups.all({
          conversation: conversationId,
          since: since === undefined ? null : isoTime(since),
        })
        .map(memoryBackup);
    },
    async restoreMemoryBackup(conversationId, backupId) {
      ensureConversation(conversationId);
      return transaction(db, 'BEGIN', () => {
        const row = memorySetOf(conversationId).backup.get({
          conversation: conversationId,
          id: backupId,
        });
        if (!row) return { failed: 'backup-missing' } as const;
        const { kind, memory: saved } = memoryBackup(row);
        let restored: Memory;
        if (kind === 'delete') {
          // 编号被别的记忆占着；往事的留底，已经有了往事
          if (!fits(conversationId, saved)) return { failed: 'ref-taken' } as const;
          restored = putMemory(conversationId, saved);
        } else {
          // 更新的留底：那条记忆（往事的是那一条往事）还在才能放回。留底里的那一版带着别处写的话时，在新增它的会话里
          // 恢复也算别处写的
          const before = memoryOf(conversationId, saved.ref, !!saved.digest);
          if (!before) return { failed: 'memory-missing' } as const;
          const elsewhere = fromElsewhere(conversationId, before) || saved.ownVersion !== undefined;
          restored = changeMemory(conversationId, before, saved, elsewhere);
        }
        deleteBackup.run(backupId);
        return { restored };
      });
    },
    async pruneMemoryBackups(before) {
      const time = isoTime(before);
      return transaction(db, 'BEGIN', () => {
        joins.prune(time);
        return Number(pruneBackups.run(time).changes);
      });
    },
    async mergeMemories({ conversationId, digest, updates, deletes, expected, by, at, tidy }) {
      ensureConversation(conversationId);
      const time = isoTime(at ?? new Date().toISOString());
      const snapshot = new Map(expected.memories.map((item) => [item.ref, item]));
      const touched = [...updates.map((item) => item.ref), ...deletes];
      for (const ref of touched) {
        if (!snapshot.has(ref)) throw new Error(`合并往事：#${ref} 不在快照里`);
      }
      return transaction(db, 'BEGIN', () => {
        // 写之前核对：要动的记忆和往事此刻的样子和快照里的一样；整理的，用的还是那一次合并的那份
        if (tidy !== undefined && shareOf(conversationId) !== tidy) {
          return { conflict: true } as const;
        }
        const currentDigest = digestOf(conversationId);
        if (!sameMemory(currentDigest, expected.digest)) return { conflict: true } as const;
        for (const ref of new Set(touched)) {
          if (!sameMemory(memoryOf(conversationId, ref, false), snapshot.get(ref))) {
            return { conflict: true } as const;
          }
        }
        const version = (content: string) => ({ content, updatedAt: time, updatedBy: by });
        let mergedDigest: Memory | undefined;
        if (digest !== undefined) {
          if (currentDigest) {
            backUp(conversationId, 'update', currentDigest, time, by);
            mergedDigest = changeMemory(conversationId, currentDigest, version(digest), true);
          } else {
            mergedDigest = putMemory(conversationId, {
              ref: freshMemoryRef(conversationId),
              content: digest,
              createdAt: time,
              updatedAt: time,
              createdBy: by,
              updatedBy: by,
              digest: true,
            });
          }
        }
        const updated = updates.map(({ ref, content }) => {
          const before = memoryOf(conversationId, ref, false)!;
          backUp(conversationId, 'update', before, time, by);
          // 合并后的那份的：是照全部会话的记忆写的，不管请求记在哪个会话名下都算别处写的
          return changeMemory(
            conversationId,
            before,
            version(content),
            before.origin !== undefined,
          );
        });
        const set = memorySetOf(conversationId);
        const deleted = [...new Set(deletes)].map((ref) => {
          const before = memoryOf(conversationId, ref, false)!;
          backUp(conversationId, 'delete', before, time, by);
          set.delete.run({ conversation: conversationId, ref });
          return before;
        });
        if (tidy !== undefined) joins.finishTidy(tidy, time);
        return {
          merged: { ...(mergedDigest ? { digest: mergedDigest } : {}), updated, deleted },
        };
      });
    },
    async sharedMemoryJoin(conversationId) {
      return shareOf(conversationId);
    },
    async memoryJoins() {
      return joins.all();
    },
    async previewMemoryJoin(owner) {
      return joins.preview(owner);
    },
    async joinMemories({ owner, by, at }) {
      const time = isoTime(at ?? new Date().toISOString());
      return transaction(db, 'BEGIN', () => joins.join({ owner, by, at: time }));
    },
    async undoMemoryJoin({ since, at }) {
      const time = isoTime(at ?? new Date().toISOString());
      const earliest = isoTime(since);
      return transaction(db, 'BEGIN', () => joins.undo({ since: earliest, at: time }));
    },
    async leaveSharedMemory() {
      return transaction(db, 'BEGIN', () => joins.leave());
    },
    async pendingMemoryTidy() {
      return joins.pendingTidy();
    },
    async startMemoryTidy(join) {
      return joins.startTidy(join);
    },
    async cancelMemoryTidy(join) {
      joins.cancelTidy(join);
    },
    async finishMemoryTidy(join, at) {
      return joins.finishTidy(join, isoTime(at ?? new Date().toISOString()));
    },
    async lastScheduledMerge() {
      return optional(lastMerge.get()?.last_run_at);
    },
    async setLastScheduledMerge(at) {
      setLastMerge.run(isoTime(at));
    },
    async imageCaptions(hashes) {
      if (hashes.length === 0) return [];
      return captionsByHash.all(JSON.stringify([...new Set(hashes)])).map(imageCaption);
    },
    async putImageCaption(caption) {
      putCaption.run({
        hash: caption.hash,
        kind: caption.kind,
        status: caption.status,
        text: caption.text ?? null,
        failures: caption.failures,
        model: caption.model ?? null,
        at: isoTime(caption.updatedAt),
      });
    },
    async fileUpload(account, hash) {
      const row = uploadByHash.get(account, hash);
      return (
        row && {
          account: String(row.account),
          hash: String(row.hash),
          fileId: String(row.file_id),
          expiresAt: String(row.expires_at),
        }
      );
    },
    async putFileUpload(upload) {
      putUpload.run(upload.account, upload.hash, upload.fileId, isoTime(upload.expiresAt));
    },
    async deleteFileUploads(account, fileIds) {
      if (fileIds.length > 0) deleteUploads.run(account, JSON.stringify([...new Set(fileIds)]));
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
  return { storage, createConversation, store };
}

/**
 * 只读打开数据库，读出全部会话（按建立先后）后关闭。不迁移、不写（不设 WAL 等要写的 pragma）；
 * 文件不存在时报错，不创建。表结构版本与程序不一致时报错。供导出等不写库的工具使用，
 * 洛璃服务运行时也能读
 */
export function readConversations(path: string): StoredConversation[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    // 另一个进程正在写时等它，而不是立即报 SQLITE_BUSY
    db.exec('PRAGMA busy_timeout = 5000');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version !== schemaVersion) {
      throw new Error(
        version > schemaVersion
          ? `数据库版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`
          : `数据库版本比程序旧（文件为 ${version}，程序为 ${schemaVersion}），请先启动一次核心服务`,
      );
    }
    return db
      .prepare(
        `SELECT id, platform, platform_conversation_id, title FROM conversations
         ORDER BY created_at, rowid`,
      )
      .all()
      .map((row) => ({ ...conversationInfo(row), platform: String(row.platform) }));
  } finally {
    db.close();
  }
}

function migrate(db: DatabaseSync, context: MigrationContext): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  // 另一个进程正在写时等它，而不是立即报 SQLITE_BUSY
  db.exec('PRAGMA busy_timeout = 5000');
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version > schemaVersion) {
    throw new Error(`数据库版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`);
  }
  if (version === schemaVersion) return;
  // 一个事务里升到最新：中途出错时库保持原来的版本，已有数据不动
  transaction(db, 'BEGIN', () => {
    for (const migration of migrations.slice(version)) {
      if (typeof migration === 'string') db.exec(migration);
      else migration(db, context);
    }
    db.exec(`PRAGMA user_version = ${schemaVersion}`);
  });
}

function conversationInfo(row: Record<string, unknown>): ConversationInfo {
  return {
    id: String(row.id),
    platformConversationId: optional(row.platform_conversation_id),
    title: optional(row.title),
  };
}

/** segments 的一行；started_by 为 NULL 时（以前的行、其他原因的段）没有执行人 */
function storedSegment(row: Record<string, unknown>): StoredSegment {
  const priorSummary = optional(row.prior_summary);
  const name = optional(row.started_by);
  const authorId = optional(row.started_by_id);
  return {
    startSeq: Number(row.start_seq),
    startReason: String(row.start_reason) as SegmentReason,
    conversationTitle: optional(row.conversation_title),
    ...(priorSummary === undefined ? {} : { priorSummary }),
    ...(name === undefined
      ? {}
      : { startedBy: authorId === undefined ? { name } : { id: authorId, name } }),
    createdAt: String(row.created_at),
    // 每一行都有：升到版本 10 时补上，之后写入、改写时生成
    sessionId: String(row.session_id),
  };
}

function overview(row: Record<string, unknown>): ConversationOverview {
  return {
    ...conversationInfo(row),
    platform: String(row.platform),
    createdAt: String(row.created_at),
    ...(Number(row.shared_memory) === 1 ? { sharedMemory: true as const } : {}),
    messages: Number(row.message_count),
    segments: Number(row.segment_count),
    ...(row.last_seq === null || row.last_seq === undefined
      ? {}
      : {
          last: {
            seq: Number(row.last_seq),
            createdAt: String(row.last_created_at),
            role: String(row.last_role) as Message['role'],
            ...(row.last_author === null || row.last_author === undefined
              ? {}
              : { author: JSON.parse(String(row.last_author)) as Author }),
            ...(row.last_event === null || row.last_event === undefined
              ? {}
              : { event: String(row.last_event) as NonNullable<MessageGlance['event']> }),
            text: optional(row.last_text) ?? '',
            files: Number(row.last_files ?? 0),
            ...(row.last_sticker === null || row.last_sticker === undefined
              ? {}
              : { sticker: JSON.parse(String(row.last_sticker)) as StickerMark }),
          },
        }),
  };
}

/** 按会话和用途分组的一行。没有可加的（都没记到、没有正常完成的）时 SUM、MAX 是 NULL，Number 当成 0 */
function callGroup(row: Record<string, unknown>): CallGroup {
  return {
    conversationId: String(row.conversation_id),
    purpose: String(row.purpose) as ModelCall['purpose'],
    calls: Number(row.calls),
    failed: Number(row.failed),
    tokens: {
      inputTokens: Number(row.input_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      outputTokens: Number(row.output_tokens),
    },
    completed: {
      replies: Number(row.completed),
      totalMs: Number(row.total_ms),
      maxMs: Number(row.max_ms),
      firstOutputReplies: Number(row.first_output_completed),
      firstOutputTotalMs: Number(row.first_output_total_ms),
    },
  };
}

function modelCall(row: Record<string, unknown>): ModelCall {
  return {
    purpose: String(row.purpose) as ModelCall['purpose'],
    summaryReason: optional(row.summary_reason) as ModelCall['summaryReason'],
    replyId: optional(row.reply_id),
    model: String(row.model),
    startedAt: String(row.started_at),
    durationMs: Number(row.duration_ms),
    firstOutputMs: optionalNumber(row.first_output_ms),
    attempts: Number(row.attempts),
    outcome: String(row.outcome) as ModelCall['outcome'],
    finishReason: optional(row.finish_reason),
    inputTokens: optionalNumber(row.input_tokens),
    cacheReadTokens: optionalNumber(row.cache_read_tokens),
    outputTokens: optionalNumber(row.output_tokens),
    reasoningTokens: optionalNumber(row.reasoning_tokens),
    error: optional(row.error),
    steps: optionalNumber(row.steps),
    toolCalls: optionalNumber(row.tool_calls),
  };
}

function callSource(row: Record<string, unknown>): CallSource {
  return {
    sourceId: String(row.source_id),
    model: String(row.model),
    attempts: Number(row.attempts),
    ...(row.failure === null ? {} : { failure: String(row.failure) as FailureKind }),
    inputTokens: optionalNumber(row.input_tokens),
    cacheReadTokens: optionalNumber(row.cache_read_tokens),
    outputTokens: optionalNumber(row.output_tokens),
    reasoningTokens: optionalNumber(row.reasoning_tokens),
  };
}

/** 修改任务时能改的几项与对应的列 */
const taskColumns = {
  action: 'action',
  schedule: 'schedule',
  status: 'status',
  nextDueAt: 'next_due_at',
  lastDueAt: 'last_due_at',
  dueCount: 'due_count',
  endedAt: 'ended_at',
} as const satisfies Record<keyof TaskChanges, string>;

/** tasks 的一行；为 NULL 的项不写 */
function task(row: Record<string, unknown>): Task {
  const nextDueAt = optional(row.next_due_at);
  const lastDueAt = optional(row.last_due_at);
  const endedAt = optional(row.ended_at);
  const oldRef = optional(row.old_ref);
  const plugin = optional(row.source_plugin);
  return {
    id: Number(row.id),
    ref: String(row.ref),
    ...(oldRef === undefined ? {} : { oldRef }),
    conversationId: String(row.conversation_id),
    action: String(row.action),
    schedule: JSON.parse(String(row.schedule)) as TaskSchedule,
    source: taskSource({
      author: { id: optional(row.source_author_id), name: String(row.source_author_name) },
      messageId: String(row.source_message_id),
      platformMessageId: optional(row.source_platform_message_id),
    }),
    ...(plugin === undefined ? {} : { plugin }),
    status: String(row.status) as TaskStatus,
    ...(nextDueAt === undefined ? {} : { nextDueAt }),
    ...(lastDueAt === undefined ? {} : { lastDueAt }),
    dueCount: Number(row.due_count),
    createdAt: String(row.created_at),
    ...(endedAt === undefined ? {} : { endedAt }),
  };
}

/** 存成 JSON 的一项；没有时为空 */
const jsonOf = (value: unknown): string | null =>
  value === undefined ? null : JSON.stringify(value);

/** image_captions 的一行；为 NULL 的项不写 */
function imageCaption(row: Record<string, unknown>): ImageCaption {
  const text = optional(row.text);
  const model = optional(row.model);
  return {
    hash: String(row.hash),
    kind: String(row.kind) as CaptionKind,
    status: String(row.status) as ImageCaption['status'],
    ...(text === undefined ? {} : { text }),
    failures: Number(row.failures),
    ...(model === undefined ? {} : { model }),
    updatedAt: String(row.updated_at),
  };
}

/** memory_backups 的一行 */
function memoryBackup(row: Record<string, unknown>): MemoryBackup {
  return {
    id: Number(row.id),
    kind: String(row.kind) as MemoryBackup['kind'],
    changedAt: String(row.changed_at),
    changedBy: String(row.changed_by) as MemoryActor,
    // 留底没有 shared 这一列：有 join_id 的是合并后的那份里的
    memory: memoryFrom({ ...row, shared: row.join_id === null ? 0 : 1 }),
  };
}

function toolCall(row: Record<string, unknown>): ToolCall {
  return {
    replyId: String(row.reply_id),
    toolCallId: optional(row.tool_call_id),
    tool: String(row.tool),
    step: Number(row.step),
    startedAt: String(row.started_at),
    durationMs: Number(row.duration_ms),
    outcome: String(row.outcome) as ToolCall['outcome'],
    error: optional(row.error),
    outputChars: optionalNumber(row.output_chars),
  };
}

// SQLITE_CONSTRAINT_UNIQUE；同一错误码也用于序号冲突，再看是哪一列
function isPlatformMessageConflict(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error as { errcode?: number }).errcode === 2067 &&
    error.message.includes('platform_message_id')
  );
}

/** 开始时间（ISO）加上耗时（毫秒） */
function endOf(startedAt: string, durationMs: number): string {
  return new Date(Date.parse(startedAt) + durationMs).toISOString();
}

// NULL 列读成 undefined
function optional(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function optionalNumber(value: unknown): number | undefined {
  return value === null || value === undefined ? undefined : Number(value);
}
