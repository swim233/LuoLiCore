import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type Message } from '../index.js';

// 旧版本的库升级以后，表结构和新建的库一样，原有的数据都在。旧库照下面固定下来的各版建表语句造，不用现在的程序造：
// 改了已经发出去的一版的语句时，新建的库跟着变，用户手里升过的库不会变，拿固定的样本比才看得出来

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** 另开一个连接看库文件里有什么 */
function inspect<T>(path: string, look: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return look(db);
  } finally {
    db.close();
  }
}

/** 库里的表和索引：建表语句去掉注释，空白不计 */
const structureOf = (db: DatabaseSync) =>
  db
    .prepare('SELECT type, name, sql FROM sqlite_master ORDER BY type, name')
    .all()
    .map(({ type, name, sql }) => ({
      type,
      name,
      sql: sql === null ? null : String(sql).replace(/--.*$/gm, '').replace(/\s+/g, ' '),
    }));

const versionOf = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()!.user_version;

const columnsOf = (db: DatabaseSync, table: string) =>
  db
    .prepare('SELECT name FROM pragma_table_info(?)')
    .all(table)
    .map((column) => String(column.name));

/** 各张表里这些列的全部行 */
const rowsOf = (db: DatabaseSync, columns: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(columns).map(([table, names]) => [
      table,
      db
        .prepare(`SELECT ${names.join(', ')} FROM ${table} ORDER BY rowid`)
        .all()
        .map((row) => ({ ...row })),
    ]),
  );

const time = '2026-11-01T06:02:00.000Z';
const said: Message = {
  id: 'm1',
  role: 'user',
  metadata: { createdAt: time, author: { id: 'u-alice', name: 'Alice' }, platformMessageId: '7' },
  parts: [{ type: 'text', text: '早' }],
};

/** 每张表里放的数据，写着到固定样本的最后一版为止的全部列；造旧库时只写那一版有的表和列 */
const sampleRows: Record<string, Array<Record<string, SQLInputValue>>> = {
  conversations: [
    {
      id: 'c1',
      platform: 'telegram',
      platform_conversation_id: '-100',
      title: '读书会',
      next_seq: 2,
      created_at: time,
    },
    {
      id: 'c2',
      platform: 'web',
      platform_conversation_id: null,
      title: null,
      next_seq: 1,
      created_at: time,
    },
  ],
  messages: [
    {
      id: said.id,
      conversation_id: 'c1',
      seq: 1,
      role: 'user',
      author_id: 'u-alice',
      platform_message_id: '7',
      created_at: time,
      ui_message: JSON.stringify(said),
    },
  ],
  segments: [
    {
      id: 's1',
      conversation_id: 'c1',
      start_seq: 1,
      start_reason: 'first',
      conversation_title: '读书会',
      prior_summary: null,
      created_at: time,
      started_by: null,
      started_by_id: null,
      session_id: 'session-1',
    },
    {
      id: 's2',
      conversation_id: 'c1',
      start_seq: 2,
      start_reason: 'manual',
      conversation_title: '读书会',
      prior_summary: 'Alice 打了招呼',
      created_at: time,
      started_by: 'Bob',
      started_by_id: 'u-bob',
      session_id: 'session-2',
    },
    {
      id: 's3',
      conversation_id: 'c2',
      start_seq: 1,
      start_reason: 'first',
      conversation_title: null,
      prior_summary: null,
      created_at: time,
      started_by: null,
      started_by_id: null,
      session_id: 'session-3',
    },
  ],
  model_calls: [
    {
      conversation_id: 'c1',
      purpose: 'reply',
      summary_reason: null,
      reply_id: 'r1',
      model: 'test-model',
      started_at: time,
      duration_ms: 900,
      first_output_ms: 300,
      attempts: 1,
      outcome: 'completed',
      finish_reason: 'stop',
      input_tokens: 120,
      cache_read_tokens: 100,
      output_tokens: 30,
      reasoning_tokens: null,
      error: null,
      steps: 2,
      tool_calls: 1,
    },
  ],
  tool_calls: [
    {
      conversation_id: 'c1',
      reply_id: 'r1',
      tool: 'create_task',
      step: 1,
      started_at: time,
      duration_ms: 30,
      outcome: 'completed',
      error: null,
      output_chars: 12,
      tool_call_id: 'call_1',
    },
  ],
  tasks: [
    {
      id: 3,
      conversation_id: 'c1',
      action: '说说天气',
      schedule: '{"kind":"daily","time":"08:00"}',
      source_author_id: 'u-alice',
      source_author_name: 'Alice',
      source_message_id: 'm1',
      source_platform_message_id: '7',
      status: 'active',
      next_due_at: '2026-12-05T00:00:00.000Z',
      last_due_at: '2026-12-04T00:00:00.000Z',
      due_count: 30,
      created_at: time,
      ended_at: null,
      ref: 'a3f9c2',
      old_ref: 't3',
      source_plugin: null,
    },
    {
      id: 7,
      conversation_id: 'c1',
      action: '提醒交周报',
      schedule: '{"kind":"once","at":"2026-11-10T01:00:00.000Z"}',
      source_author_id: null,
      source_author_name: 'reminder',
      source_message_id: '',
      source_platform_message_id: null,
      status: 'done',
      next_due_at: null,
      last_due_at: '2026-11-10T01:00:00.000Z',
      due_count: 1,
      created_at: time,
      ended_at: '2026-11-10T01:00:00.000Z',
      ref: 'b00007',
      old_ref: null,
      source_plugin: 'reminder',
    },
  ],
  memories: [
    {
      conversation_id: 'c1',
      ref: 'c0ffee',
      content: 'Alice 喜欢喝茶',
      created_at: time,
      updated_at: time,
      created_by: 'assistant',
      updated_by: 'panel',
      digest: 0,
    },
  ],
  memory_backups: [
    {
      id: 5,
      conversation_id: 'c1',
      kind: 'delete',
      ref: 'decade',
      content: 'Bob 周三不在',
      created_at: time,
      updated_at: time,
      created_by: 'assistant',
      updated_by: 'assistant',
      changed_at: time,
      changed_by: 'curate',
      digest: 1,
    },
  ],
  memory_merge_schedule: [{ id: 1, last_run_at: time }],
  memory_joins: [
    {
      id: 2,
      joined_at: time,
      joined_by: 'panel',
      owner: 'u-alice',
      existing: 0,
      duplicates: 1,
      total: 3,
      has_originals: 1,
      tidied_at: time,
      tidy_attempts: 1,
      undone_at: null,
    },
  ],
  memory_join_conversations: [{ join_id: 2, conversation_id: 'c1', joined: 1, memories: 1 }],
  memory_join_originals: [
    {
      id: 4,
      join_id: 2,
      conversation_id: 'c1',
      ref: 'c0ffee',
      content: 'Alice 喜欢喝茶',
      created_at: time,
      updated_at: time,
      created_by: 'assistant',
      updated_by: 'panel',
      digest: 0,
      shared: 0,
      own_version: null,
    },
  ],
  image_captions: [
    {
      hash: 'hash-1',
      kind: 'photo',
      status: 'done',
      text: '一只猫',
      failures: 0,
      model: 'test-model',
      updated_at: time,
    },
  ],
  file_uploads: [
    {
      account: 'account-1',
      hash: 'hash-1',
      file_id: 'file-1',
      expires_at: '2027-01-01T00:00:00.000Z',
    },
  ],
};

/** 造一个第 version 版的库，放进数据；返回那一版的表各有哪些列 */
function createOldLibrary(path: string, version: number): Record<string, string[]> {
  return inspect(path, (db) => {
    db.exec('PRAGMA journal_mode = WAL');
    for (const statements of versions.slice(0, version)) db.exec(statements);
    db.exec(`PRAGMA user_version = ${version}`);
    const columns: Record<string, string[]> = {};
    for (const [table, rows] of Object.entries(sampleRows)) {
      const names = columnsOf(db, table);
      if (names.length === 0) continue;
      columns[table] = names;
      for (const row of rows) {
        const given = names.filter((name) => name in row);
        db.prepare(
          `INSERT INTO ${table} (${given.join(', ')}) VALUES (${given.map(() => '?').join(', ')})`,
        ).run(...given.map((name) => row[name]!));
      }
    }
    return columns;
  });
}

/** 各版的建表语句，照那一版发出去时的原文，不跟着程序改。加了新的一版以后，把它的语句抄一份接在后面 */
const versions = [
  // 1 会话、消息、段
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
  // 2 模型调用表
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
  // 3 工具调用表，模型调用多步数和工具次数两列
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
  // 4 工具调用多调用 id
  `
ALTER TABLE tool_calls ADD COLUMN tool_call_id TEXT;
`,
  // 5 任务表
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
  // 6 段多执行人两列
  `
ALTER TABLE segments ADD COLUMN started_by    TEXT;
ALTER TABLE segments ADD COLUMN started_by_id TEXT;
`,
  // 7 任务多编号两列，加记忆、留底两张表
  `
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
CREATE UNIQUE INDEX tasks_ref ON tasks(ref);
`,
  // 8 留底多「谁动的」
  `
ALTER TABLE memory_backups ADD COLUMN changed_by TEXT NOT NULL DEFAULT 'assistant';
`,
  // 9 任务多插件名
  `
ALTER TABLE tasks ADD COLUMN source_plugin TEXT;
`,
  // 10 段多 session id
  `
ALTER TABLE segments ADD COLUMN session_id TEXT;
`,
  // 11 图片的描述、上传到 Files API 的图两张表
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

CREATE TABLE file_uploads (
  account    TEXT NOT NULL,
  hash       TEXT NOT NULL,
  file_id    TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (account, hash)
);
`,
  // 12 记忆、留底多「是不是往事」，加上一次定时合并的时间一张表
  `
ALTER TABLE memories ADD COLUMN digest INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX memories_digest ON memories(conversation_id) WHERE digest = 1;
ALTER TABLE memory_backups ADD COLUMN digest INTEGER NOT NULL DEFAULT 0;

CREATE TABLE memory_merge_schedule (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_run_at TEXT NOT NULL
);
`,
  // 13 几个会话的记忆合并成一份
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
  // 14 只删误记的描述，表没有变
  `
DELETE FROM image_captions
WHERE status = 'unreadable'
  AND updated_at >= '2026-12-23T15:56:00.000Z' AND updated_at < '2026-12-23T15:57:00.000Z';
`,
];

describe('旧版本的库升级', () => {
  it.each(versions.map((_, index) => index + 1))(
    '版本 %i 的库：打开以后表结构、版本号和新建的库一样，原有的数据一行不少、一个字不变，消息读得出来',
    async (version) => {
      const dir = await tempDir();
      const fresh = join(dir, 'fresh.db');
      openSqliteStorage(fresh).close();
      const path = join(dir, 'luoli.db');
      const columns = createOldLibrary(path, version);
      const before = inspect(path, (db) => rowsOf(db, columns));

      const storage = openSqliteStorage(path);
      const messages = await (await storage.openConversation('c1')).list();
      storage.close();

      expect(messages).toEqual([said]);
      expect(inspect(path, structureOf)).toEqual(inspect(fresh, structureOf));
      expect(inspect(path, versionOf)).toBe(inspect(fresh, versionOf));
      expect(inspect(path, (db) => rowsOf(db, columns))).toEqual(before);
    },
  );

  it('升级到一半出错：整个不算，版本号、表结构、数据都和原来一样；修好以后照常升上来', async () => {
    const path = join(await tempDir(), 'luoli.db');
    // 拿走第 14 版要改的那张表：第 13 版都做完了，做到第 14 版时出错
    const { image_captions, ...columns } = createOldLibrary(path, 12);
    expect(image_captions).toBeDefined();
    inspect(path, (db) => db.exec('ALTER TABLE image_captions RENAME TO taken_away'));
    const look = () =>
      inspect(path, (db) => ({
        version: versionOf(db),
        structure: structureOf(db),
        rows: rowsOf(db, columns),
      }));
    const before = look();

    expect(() => openSqliteStorage(path)).toThrow('image_captions');
    expect(look()).toEqual(before);

    inspect(path, (db) => db.exec('ALTER TABLE taken_away RENAME TO image_captions'));
    openSqliteStorage(path).close();
    expect(look().version).toBe(versions.length + 1);
  });

  it('版本 14 的库：建到第二张表时出错，还是原来的 14；修好以后升上来，以前的调用不知道是哪一家来源，之后的记得下', async () => {
    const path = join(await tempDir(), 'luoli.db');
    const columns = createOldLibrary(path, 14);
    inspect(path, (db) => db.exec('CREATE TABLE model_sources (in_the_way TEXT)'));
    const look = () =>
      inspect(path, (db) => ({
        version: versionOf(db),
        structure: structureOf(db),
        rows: rowsOf(db, columns),
      }));
    const before = look();

    expect(() => openSqliteStorage(path)).toThrow('model_sources');
    expect(look()).toEqual(before);
    expect(before.version).toBe(14);

    inspect(path, (db) => db.exec('DROP TABLE model_sources'));
    const storage = openSqliteStorage(path);
    const store = await storage.openConversation('c1');
    const [old] = await store.calls();
    const sources = [{ sourceId: 'default', model: 'test-model', attempts: 1 }];
    await store.recordCall({ ...old!, sources });
    expect(await store.calls()).toEqual([old, { ...old, sources }]);
    expect(old).not.toHaveProperty('sources');
    storage.close();
  });

  it('版本 13 的库：删掉 2026-12-23 23:56（北京时间）那一分钟里误记成读不了的描述；那一分钟里别的状态的、别的时间读不了的都留着', async () => {
    const path = join(await tempDir(), 'luoli.db');
    createOldLibrary(path, 13);
    const rows: Array<[hash: string, status: string, updatedAt: string]> = [
      ['first', 'unreadable', '2026-12-23T15:56:00.000Z'],
      ['mistaken', 'unreadable', '2026-12-23T15:56:06.358Z'],
      ['last', 'unreadable', '2026-12-23T15:56:59.999Z'],
      ['before', 'unreadable', '2026-12-23T15:55:59.999Z'],
      ['after', 'unreadable', '2026-12-23T15:57:00.000Z'],
      ['pending', 'pending', '2026-12-23T15:56:06.358Z'],
      ['failed', 'failed', '2026-12-23T15:56:06.358Z'],
      ['done', 'done', '2026-12-23T15:56:06.358Z'],
    ];
    const read = () =>
      inspect(path, (db) =>
        db
          .prepare('SELECT hash, status, updated_at FROM image_captions ORDER BY rowid')
          .all()
          .map((row) => Object.values(row)),
      );
    inspect(path, (db) => {
      const insert = db.prepare(
        `INSERT INTO image_captions (hash, kind, status, failures, updated_at)
         VALUES (?, 'image', ?, 0, ?)`,
      );
      for (const row of rows) insert.run(...row);
    });
    const before = read();

    openSqliteStorage(path).close();

    expect(read()).toEqual(
      before.filter(([hash]) => !['first', 'mistaken', 'last'].includes(String(hash))),
    );
  });
});
