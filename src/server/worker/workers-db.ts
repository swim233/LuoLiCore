import { DatabaseSync } from 'node:sqlite';
import {
  fileTypeOf,
  newRef,
  pickRef,
  transaction,
  type Trigger,
  type Usage,
} from '../../core/index.js';
import type { SavedFile, TelegramSend } from '../send-files/types.js';

// 核心服务自己的 SQLite 文件（默认数据库所在目录下的 workers.db，LUOLI_WORKERS_DB），不进核心的表：每个派出去的 worker
// 一行。正在做的只在内存里（见 service.ts），这里留下的给重启以后用：哪些没做完、哪些做完了还没说。工作说明和结论是对话
// 内容，不进日志。另有一张表记它们存的文件，内容在 worker-files/ 里（见 send-files/saved-files.ts）；一张表按步记它们的过程
// （见 process.ts）。
// 第 i 项把版本 i 的库升到 i + 1
const migrations = [
  `
CREATE TABLE workers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT, -- 派出的先后
  ref             TEXT NOT NULL UNIQUE,  -- 编号：6 位小写十六进制，不带 #
  worker_id       TEXT NOT NULL UNIQUE,  -- 它自己的 id：日志、模型调用表、工具调用表、请求记录里的回复 id
  conversation_id TEXT NOT NULL,
  reply_id        TEXT NOT NULL,         -- 派它的那次回复
  triggers        TEXT NOT NULL,         -- 谁要求的：那几条消息的发言人和 id（JSON 数组，按先后）；没有人要求时是空的
  from_task       INTEGER NOT NULL,      -- 没有人要求、由任务触发
  decide          INTEGER NOT NULL,      -- 派它的那次回复是「自行决定」的
  requested_at    TEXT NOT NULL,         -- 什么时候要求的（几条消息时是最后一条的时间），或任务触发的时间
  instructions    TEXT NOT NULL,         -- 工作说明
  status          TEXT NOT NULL,         -- running、completed、failed、aborted、voided（见 WorkerStatus）
  started_at      TEXT NOT NULL,
  background_at   TEXT,                  -- 转到后台的时间；没转过的为 NULL
  ended_at        TEXT,
  result          TEXT,                  -- 做完的是结论，失败的是原因
  usage           TEXT,                  -- 花的 token（JSON）；没报、没做完的为 NULL
  event_id        TEXT,                  -- 说它的那条事件的消息 id，写事件之前先记下
  told            TEXT                   -- said 说过了，refused 会话不收了、不用说；还没说的为 NULL
);
CREATE INDEX workers_reply ON workers(reply_id);
CREATE INDEX workers_running ON workers(status) WHERE status = 'running';
`,
  `
CREATE TABLE worker_files (
  id              INTEGER PRIMARY KEY AUTOINCREMENT, -- 存的先后
  ref             TEXT NOT NULL UNIQUE,  -- 编号：6 位小写十六进制，不带 #；也是 worker-files/ 里的文件名
  worker_id       TEXT NOT NULL,         -- 哪个 worker 存的（workers 的 worker_id），它那一行清掉时一起清
  conversation_id TEXT NOT NULL,
  name            TEXT NOT NULL,
  media_type      TEXT NOT NULL,
  bytes           INTEGER NOT NULL,
  width           INTEGER,               -- 宽高、时长（秒）：读不出、没有的为 NULL
  height          INTEGER,
  duration        REAL,
  send            TEXT NOT NULL,         -- 怎么发（见 send-files/ui.ts 的 TelegramSend）
  created_at      TEXT NOT NULL
);
CREATE INDEX worker_files_worker ON worker_files(worker_id);
`,
  `
ALTER TABLE workers ADD COLUMN tool_call_id TEXT; -- 是哪次工具调用派的；这一版以前派的为 NULL
CREATE TABLE worker_steps (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  worker_id       TEXT NOT NULL,         -- 哪个 worker 的（workers 的 worker_id），它那一行清掉时一起清
  step            INTEGER NOT NULL,      -- 第几步，从 1 数
  content         TEXT NOT NULL,         -- 这一步想了什么、写了什么、调用了什么（JSON，见 types.ts 的 WorkerStep）
  UNIQUE (worker_id, step)
);
`,
];

/** running 执行中；completed 已完成；failed 执行失败；aborted 已中止；voided 已作废（核心服务重启时没做完） */
export type WorkerStatus = 'running' | 'completed' | 'failed' | 'aborted' | 'voided';

/**
 * 一个 worker 是谁、什么引起的（派它的那次回复的触发）：做完来说时告诉谁、引用哪条，照它
 */
export type WorkerOrigin = {
  /** 要求的人发的消息，按先后；没有人要求时是空的 */
  triggers: readonly Trigger[];
  /** 没有人要求、由任务触发的。两样都不是时（如插件写的事件引起的）为 false，triggers 也是空的 */
  fromTask: boolean;
  /** 派它的那次回复是「自行决定」的 */
  decide: boolean;
  /** 什么时候要求的（几条消息时是最后一条的时间），或任务触发的时间（ISO） */
  at: string;
};

/** 一个 worker 的记录 */
export type WorkerRecord = {
  /** 编号，不带 # */
  ref: string;
  /** 它自己的 id */
  workerId: string;
  conversationId: string;
  /** 派它的那次回复 */
  replyId: string;
  /** 那次回复里的哪次工具调用 */
  toolCallId?: string;
  origin: WorkerOrigin;
  instructions: string;
  status: WorkerStatus;
  startedAt: string;
  /** 转到后台的时间；没转过时没有 */
  backgroundAt?: string;
  endedAt?: string;
  /** 做完的是结论，失败的是原因 */
  result?: string;
  usage?: Usage;
  /** 说它的那条事件的消息 id */
  eventId?: string;
  /** said 说过了；refused 会话不收了，不用说 */
  told?: 'said' | 'refused';
};

/** 怎么结束的 */
export type WorkerEnding =
  | { status: 'completed'; result: string; usage?: Usage }
  | { status: 'failed'; result: string }
  | { status: 'aborted' | 'voided' };

export type WorkersDb = {
  /** 记一个刚派出的，编号随机生成、不重复 */
  add(
    worker: Pick<
      WorkerRecord,
      | 'workerId'
      | 'conversationId'
      | 'replyId'
      | 'toolCallId'
      | 'origin'
      | 'instructions'
      | 'startedAt'
    >,
  ): WorkerRecord;
  get(ref: string): WorkerRecord | undefined;
  /** 全部的编号 */
  refs(): string[];
  /** 转到后台了 */
  toBackground(ref: string, at: string): void;
  /** 结束了。已经结束的不改，返回 false */
  end(ref: string, at: string, ending: WorkerEnding): boolean;
  /** 还是执行中的，按派出的先后 */
  running(): WorkerRecord[];
  /** 这次回复派出的，按派出的先后 */
  ofReply(replyId: string): WorkerRecord[];
  /** 这次回复派出、转到了后台的，按派出的先后 */
  batch(replyId: string): WorkerRecord[];
  /** 有该说还没说的（转到了后台，已完成、执行失败、已作废）是哪几次回复派的，按先后 */
  untold(): string[];
  /** 写事件之前记下它的消息 id */
  setEvent(refs: readonly string[], eventId: string): void;
  setTold(refs: readonly string[], told: 'said' | 'refused'): void;
  /** 删掉这个时间以前结束的，返回几个；它们的过程、存的文件的记录一起删 */
  prune(before: string): number;
  /** 记一个 worker 存的文件（内容已经写好了） */
  addFile(file: SavedFile & { workerId: string; conversationId: string; createdAt: string }): void;
  /** 这个编号的文件，连同是哪个会话的 */
  file(ref: string): { file: SavedFile; conversationId: string } | undefined;
  /** 一个 worker 存的，按先后 */
  filesOf(workerId: string): SavedFile[];
  /** 记一个 worker 走完的一步。库正被别的进程锁着时马上抛错，不等（见 isLocked） */
  addStep(workerId: string, step: number, content: string): void;
  /** 一个 worker 记下的各步，按先后 */
  stepsOf(workerId: string): Array<{ step: number; content: string }>;
  /** 记下的最后一步是第几步；一步都没有时 undefined */
  lastStep(workerId: string): number | undefined;
  close(): void;
};

const schemaVersion = migrations.length;

/** 写的时候别的进程正锁着，等多久（毫秒） */
const busyMs = 5000;

/** 这次没写进去是因为别的进程正锁着（SQLITE_BUSY、SQLITE_LOCKED）：过一会儿再写可能就好 */
export function isLocked(error: unknown): boolean {
  const { errcode } = error as { errcode?: unknown };
  return typeof errcode === 'number' && [5, 6].includes(errcode & 0xff);
}

/** 打开（不存在时新建）workers.db。目录须已存在。打不开、版本比程序新时抛错 */
export function openWorkersDb(
  path: string,
  { ref = newRef }: { ref?: () => string } = {},
): WorkersDb {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version > schemaVersion) {
      throw new Error(`workers.db 的版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`);
    }
    if (version < schemaVersion) {
      transaction(db, 'BEGIN', () => {
        for (const migration of migrations.slice(version)) db.exec(migration);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const byRef = db.prepare('SELECT * FROM workers WHERE ref = ?');
  const refs = db.prepare('SELECT ref FROM workers');
  const insert = db.prepare(
    `INSERT INTO workers (ref, worker_id, conversation_id, reply_id, triggers, from_task, decide,
       requested_at, instructions, status, started_at, tool_call_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?) RETURNING *`,
  );
  const background = db.prepare('UPDATE workers SET background_at = ? WHERE ref = ?');
  const end = db.prepare(
    `UPDATE workers SET status = ?, ended_at = ?, result = ?, usage = ?
     WHERE ref = ? AND status = 'running'`,
  );
  const running = db.prepare(`SELECT * FROM workers WHERE status = 'running' ORDER BY id`);
  const ofReply = db.prepare('SELECT * FROM workers WHERE reply_id = ? ORDER BY id');
  const batch = db.prepare(
    'SELECT * FROM workers WHERE reply_id = ? AND background_at IS NOT NULL ORDER BY id',
  );
  const untold = db.prepare(
    `SELECT reply_id FROM workers
     WHERE background_at IS NOT NULL AND told IS NULL AND status IN ('completed', 'failed', 'voided')
     GROUP BY reply_id ORDER BY MIN(id)`,
  );
  const setEvent = db.prepare('UPDATE workers SET event_id = ? WHERE ref = ?');
  const setTold = db.prepare('UPDATE workers SET told = ? WHERE ref = ?');
  const prune = db.prepare('DELETE FROM workers WHERE ended_at < ?');
  const pruneFiles = db.prepare(
    'DELETE FROM worker_files WHERE worker_id NOT IN (SELECT worker_id FROM workers)',
  );
  const pruneSteps = db.prepare(
    'DELETE FROM worker_steps WHERE worker_id NOT IN (SELECT worker_id FROM workers)',
  );
  const insertFile = db.prepare(
    `INSERT INTO worker_files (ref, worker_id, conversation_id, name, media_type, bytes, width,
       height, duration, send, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const fileByRef = db.prepare('SELECT * FROM worker_files WHERE ref = ?');
  const filesOf = db.prepare('SELECT * FROM worker_files WHERE worker_id = ? ORDER BY id');
  const insertStep = db.prepare(
    'INSERT INTO worker_steps (worker_id, step, content) VALUES (?, ?, ?)',
  );
  const stepsOf = db.prepare(
    'SELECT step, content FROM worker_steps WHERE worker_id = ? ORDER BY step',
  );
  const lastStep = db.prepare('SELECT MAX(step) AS step FROM worker_steps WHERE worker_id = ?');

  const each = (refs: readonly string[], run: (ref: string) => void) =>
    transaction(db, 'BEGIN', () => {
      for (const item of refs) run(item);
    });

  return {
    add({ workerId, conversationId, replyId, toolCallId, origin, instructions, startedAt }) {
      return record(
        insert.get(
          pickRef(ref, (candidate) => byRef.get(candidate) !== undefined),
          workerId,
          conversationId,
          replyId,
          JSON.stringify(origin.triggers),
          origin.fromTask ? 1 : 0,
          origin.decide ? 1 : 0,
          origin.at,
          instructions,
          startedAt,
          toolCallId ?? null,
        )!,
      );
    },
    get(wanted) {
      const row = byRef.get(wanted);
      return row && record(row);
    },
    refs: () => refs.all().map((row) => String(row.ref)),
    toBackground(wanted, at) {
      background.run(at, wanted);
    },
    end(wanted, at, ending) {
      const { changes } = end.run(
        ending.status,
        at,
        'result' in ending ? ending.result : null,
        'usage' in ending && ending.usage ? JSON.stringify(ending.usage) : null,
        wanted,
      );
      return Number(changes) > 0;
    },
    running: () => running.all().map(record),
    ofReply: (replyId) => ofReply.all(replyId).map(record),
    batch: (replyId) => batch.all(replyId).map(record),
    untold: () => untold.all().map((row) => String(row.reply_id)),
    setEvent: (refs, eventId) => each(refs, (item) => setEvent.run(eventId, item)),
    setTold: (refs, told) => each(refs, (item) => setTold.run(told, item)),
    prune: (before) =>
      transaction(db, 'BEGIN', () => {
        const count = Number(prune.run(before).changes);
        if (count > 0) {
          pruneFiles.run();
          pruneSteps.run();
        }
        return count;
      }),
    addFile({ ref: fileRef, workerId, conversationId, createdAt, ...file }) {
      insertFile.run(
        fileRef,
        workerId,
        conversationId,
        file.name,
        file.mediaType,
        file.bytes,
        file.width ?? null,
        file.height ?? null,
        file.duration ?? null,
        file.send,
        createdAt,
      );
    },
    file(wanted) {
      const row = fileByRef.get(wanted);
      return row && { file: savedFile(row), conversationId: String(row.conversation_id) };
    },
    filesOf: (workerId) => filesOf.all(workerId).map(savedFile),
    addStep(workerId, step, content) {
      // node:sqlite 是同步的：等锁的时候整个进程都停着。过程不急，先不等，由 process.ts 过一会儿再写
      db.exec('PRAGMA busy_timeout = 0');
      try {
        insertStep.run(workerId, step, content);
      } finally {
        db.exec(`PRAGMA busy_timeout = ${busyMs}`);
      }
    },
    stepsOf: (workerId) =>
      stepsOf
        .all(workerId)
        .map((row) => ({ step: Number(row.step), content: String(row.content) })),
    lastStep(workerId) {
      const step = lastStep.get(workerId)?.step;
      return step === null || step === undefined ? undefined : Number(step);
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}

const optional = (value: unknown) =>
  value === null || value === undefined ? undefined : String(value);

function record(row: Record<string, unknown>): WorkerRecord {
  const usage = optional(row.usage);
  const rest = {
    toolCallId: optional(row.tool_call_id),
    backgroundAt: optional(row.background_at),
    endedAt: optional(row.ended_at),
    result: optional(row.result),
    usage: usage === undefined ? undefined : (JSON.parse(usage) as Usage),
    eventId: optional(row.event_id),
    told: optional(row.told),
  };
  return {
    ref: String(row.ref),
    workerId: String(row.worker_id),
    conversationId: String(row.conversation_id),
    replyId: String(row.reply_id),
    origin: {
      triggers: JSON.parse(String(row.triggers)) as Trigger[],
      fromTask: Number(row.from_task) === 1,
      decide: Number(row.decide) === 1,
      at: String(row.requested_at),
    },
    instructions: String(row.instructions),
    status: String(row.status) as WorkerStatus,
    startedAt: String(row.started_at),
    ...(Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined),
    ) as Partial<WorkerRecord>),
  };
}

function savedFile(row: Record<string, unknown>): SavedFile {
  const mediaType = String(row.media_type);
  return {
    ref: String(row.ref),
    name: String(row.name),
    mediaType,
    // 存的都是类型表里的
    category: fileTypeOf(mediaType)?.category ?? 'document',
    bytes: Number(row.bytes),
    ...(row.width === null ? {} : { width: Number(row.width) }),
    ...(row.height === null ? {} : { height: Number(row.height) }),
    ...(row.duration === null ? {} : { duration: Number(row.duration) }),
    send: String(row.send) as TelegramSend,
  };
}
