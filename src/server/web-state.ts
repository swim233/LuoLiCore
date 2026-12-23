import { DatabaseSync } from 'node:sqlite';
import { transaction, type Storage } from '../core/index.js';
import { createAuthStore, type AuthStore } from './auth/store.js';
import { createContactStore, type ContactStore } from './contacts/store.js';
import { createGistStore, type GistStore } from './gists/store.js';

// 网页面板自己的状态，存在服务自己的 SQLite 文件（默认 data/web.db，LUOLI_WEB_DB）里，不进核心的表
// （ADR-0009）。第 i 项把版本 i 的库升到 i + 1

/** 网页会话从这一版起算未读：表不变，只用来认出升级前还没算过的库（见 openWebState） */
const webUnread = '-- 网页会话开始算未读';

const migrations = [
  `
CREATE TABLE read_marks (
  conversation_id TEXT PRIMARY KEY,  -- 核心的会话 id
  seq             INTEGER NOT NULL,  -- 已读位置：看到了第几条（消息的序号）
  updated_at      TEXT NOT NULL      -- 最后一次往前推的时间（ISO）
);
`,
  `
CREATE TABLE titles (
  conversation_id TEXT PRIMARY KEY,  -- 网页、CLI 会话的 id（核心的会话 id）
  title           TEXT NOT NULL,     -- 先是第一句的开头，生成好了换成生成的；只给人看，不进 prompt
  created_at      TEXT NOT NULL
);
`,
  `
CREATE TABLE avatars (
  platform   TEXT NOT NULL,     -- 平台，如 telegram
  subject_id TEXT NOT NULL,     -- 平台里的 id：Telegram 群的 chat id、人的 user id（私聊的 chat id 就是对方的）
  kind       TEXT NOT NULL,     -- group 群 | person 人
  file       TEXT,              -- 文件存储里的地址（luoli-file:…）；没有头像时为 NULL
  file_key   TEXT,              -- 平台给的这张头像的唯一标识（Telegram 的 file_unique_id），没变就不重新下载
  checked_at TEXT NOT NULL,     -- 最近一次取完的时间（ISO；成功、没有头像、失败都算）
  failed     INTEGER NOT NULL,  -- 最近一次取失败了：1；失败时 file 留着以前的
  PRIMARY KEY (platform, subject_id)
);
`,
  // 登录（ADR-0034）：密码只有一行；登录的令牌只存哈希
  `
CREATE TABLE password (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  hash       TEXT NOT NULL,     -- scrypt 的哈希，带参数（见 auth/password.ts）
  updated_at TEXT NOT NULL      -- 最近一次设、改的时间（ISO）
);
CREATE TABLE logins (
  token_hash TEXT PRIMARY KEY,  -- 登录令牌（cookie 的值）的 SHA-256，十六进制
  method     TEXT NOT NULL,     -- 登录的方式：password、passkey
  created_at TEXT NOT NULL,     -- 登录的时间（ISO）
  used_at    TEXT NOT NULL,     -- 最近一次使用（ISO，最多每小时写一次）；30 天没用就过期
  ip         TEXT NOT NULL,     -- 登录时的来源 IP
  user_agent TEXT NOT NULL      -- 登录时的 User-Agent（截短）
);
CREATE INDEX logins_used_at ON logins (used_at);
`,
  // 通行密钥（ADR-0034）：公钥是浏览器给的 SPKI，不验来历证明
  `
CREATE TABLE passkeys (
  id         TEXT PRIMARY KEY,  -- 凭据 id（base64url）
  public_key BLOB NOT NULL,     -- 公钥（SPKI 的 DER）
  algorithm  INTEGER NOT NULL,  -- 签名算法（COSE 的编号）：-8 EdDSA、-7 ES256、-257 RS256
  counter    INTEGER NOT NULL,  -- 签名计数（同步的通行密钥一直是 0）
  name       TEXT NOT NULL,     -- 名字（默认是添加时的「浏览器 · 系统」，最长 64 个字符）
  created_at TEXT NOT NULL,     -- 添加的时间（ISO）
  used_at    TEXT               -- 最近一次用它登录的时间（ISO）；没用过时为 NULL
);
CREATE TABLE passkey_user (
  id     INTEGER PRIMARY KEY CHECK (id = 1),
  handle BLOB NOT NULL          -- 用户句柄：随机 32 字节，第一次用到时生成，以后不变
);
-- 用通行密钥登录的：哪一把（凭据 id）；删掉那一把时用它建的登录跟着删
ALTER TABLE logins ADD COLUMN passkey_id TEXT;
`,
  // 生成标题还能试几次：升级时已有的会话不补，都是 0
  `
ALTER TABLE titles ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
`,
  // 白名单外私聊过 bot 的人，和 bot 在里面、不在白名单里的群（ADR-0043）：不记消息的内容和种类
  `
CREATE TABLE telegram_contacts (
  id       TEXT PRIMARY KEY,  -- 人的 user id、群的 chat id（负数）
  kind     TEXT NOT NULL,     -- person 人 | group 群
  name     TEXT NOT NULL,     -- 人的显示名、群名
  username TEXT,              -- 人的用户名（带 @）；没有时、群为 NULL
  first_at TEXT NOT NULL,     -- 第一次的时间（ISO，照消息上的）
  last_at  TEXT NOT NULL,     -- 最近一次的时间
  gone     INTEGER NOT NULL   -- bot 已经不在这个群里：1
);
`,
  webUnread,
  // 任务的标题、worker 的标题和摘要：只给人看，不进 prompt
  `
CREATE TABLE gists (
  kind   TEXT NOT NULL,     -- task-title 任务的标题 | worker-title worker 的标题 | worker-summary worker 的摘要
  id     TEXT NOT NULL,     -- 任务的 id（主库）、worker 的编号（workers.db，不带 #）
  source TEXT NOT NULL,     -- 照哪份原文做的（任务内容、工作说明、结论）：它的 SHA-256，十六进制
  text   TEXT,              -- 生成好的；还没生成好、没生成出来时为 NULL
  tries  INTEGER NOT NULL,  -- 还能试几次；生成好了为 0
  PRIMARY KEY (kind, id)
);
`,
];

/** 新的会话生成标题最多试几次：没有主题、生成失败各算一次 */
const maxTitleTries = 3;

const schemaVersion = migrations.length;

/** 往前推已读位置：已有的位置不比新的小时不改 */
const advanceSql = `INSERT INTO read_marks (conversation_id, seq, updated_at) VALUES (?, ?, ?)
  ON CONFLICT (conversation_id) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at
  WHERE excluded.seq > read_marks.seq`;

/**
 * 一个对象（群、人）的头像的记录（见 avatars.ts）。三种情况：有头像（有 file）；没有头像（没有 file、没失败）；
 * 最近一次取失败了（failed，file 是以前取到的，可能没有）。还没取过的对象没有记录
 */
export type AvatarRecord = {
  platform: string;
  /** 平台里的 id */
  id: string;
  kind: 'group' | 'person';
  /** 文件存储里的地址；没有头像时没有 */
  file?: string;
  /** 平台给的这张头像的唯一标识；没有头像时没有 */
  key?: string;
  /** 最近一次取完的时间，ISO */
  checkedAt: string;
  failed: boolean;
};

export type WebState = {
  /** 会话的已读位置（看到了第几条，序号）；没有记过时为 0，从头算 */
  readSeq(conversationId: string): number;
  /** 把已读位置往前推到 seq；不比现在的大时不变。返回之后的位置 */
  advanceRead(conversationId: string, seq: number): number;
  /** 会话的标题：网页、CLI 会话的；没有记过时（Telegram 会话、早期建的 CLI 会话）为 undefined */
  title(conversationId: string): string | undefined;
  /** 记下新会话的临时标题，之后可以试着生成（见 titleTries）；已有的只覆盖标题 */
  setTitle(conversationId: string, title: string): void;
  /** 这个会话生成标题还能试几次；没有记过标题的、已经生成好的为 0 */
  titleTries(conversationId: string): number;
  /** 标题生成好了：换上它，以后不再生成 */
  finishTitle(conversationId: string, title: string): void;
  /** 这一次没有生成出标题：还能试的次数减一 */
  missTitle(conversationId: string): void;
  /** 一个对象的头像的记录（按主键查一行）；还没取过时为 undefined */
  avatar(platform: string, id: string): AvatarRecord | undefined;
  /** 有头像的全部记录 */
  avatars(): AvatarRecord[];
  /** 记下一个对象的头像（已有的整行覆盖） */
  putAvatar(record: AvatarRecord): void;
  /** 去掉这一种对象里 id 不在 keep 里的头像的记录（文件不动） */
  forgetAvatars(platform: string, kind: AvatarRecord['kind'], keep: Iterable<string>): void;
  /** 登录用的密码和登录（ADR-0034） */
  auth: AuthStore;
  /** 白名单外的人和群（ADR-0043） */
  contacts: ContactStore;
  /** 任务的标题、worker 的标题和摘要 */
  gists: GistStore;
  close(): void;
};

/** 会话 id → 最后一条消息的序号；给了 platform 时只要这个平台的会话（见 openWebState） */
type LastSeqs = (platform?: string) => Promise<Iterable<readonly [string, number]>>;

/**
 * 现有会话各自最后一条消息的序号（没有消息的会话不算），给 openWebState 定已读位置用。核心服务和 pnpm passwd 共用
 */
export async function lastSeqs(
  storage: Pick<Storage, 'overviews'>,
  platform?: string,
): Promise<Array<readonly [string, number]>> {
  return (await storage.overviews({ textChars: 0 })).flatMap((overview) =>
    overview.last && (platform === undefined || overview.platform === platform)
      ? [[overview.id, overview.last.seq] as const]
      : [],
  );
}

/**
 * 打开（不存在时新建）网页面板的状态库。目录须已存在。
 * 文件第一次建立时，用 seqs() 给出的「会话 id → 序号」初始化已读位置：现有的会话以当时
 * 最后一条消息为已读，以前的历史不算未读；之后新建的会话没有已读位置，从头算。
 * 网页会话以前不算未读，已读位置可能落在后面：从那时的版本升上来时，用 seqs('web') 把它们也推到最后一条，只做这一次。
 * 打不开、版本比程序新时抛错
 */
export async function openWebState(path: string, seqs: LastSeqs): Promise<WebState> {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA busy_timeout = 5000');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version > schemaVersion) {
      throw new Error(`网页状态库的版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`);
    }
    if (version < schemaVersion) {
      const read =
        version === 0
          ? await seqs()
          : version <= migrations.indexOf(webUnread)
            ? await seqs('web')
            : [];
      const now = new Date().toISOString();
      transaction(db, 'BEGIN', () => {
        for (const migration of migrations.slice(version)) db.exec(migration);
        const mark = db.prepare(advanceSql);
        for (const [conversationId, seq] of read) mark.run(conversationId, seq, now);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const readMark = db.prepare('SELECT seq FROM read_marks WHERE conversation_id = ?');
  const advance = db.prepare(advanceSql);
  const readSeq = (conversationId: string) => Number(readMark.get(conversationId)?.seq ?? 0);
  const titleRow = db.prepare('SELECT title, tries FROM titles WHERE conversation_id = ?');
  const writeTitle = db.prepare(
    `INSERT INTO titles (conversation_id, title, created_at, tries) VALUES (?, ?, ?, ${maxTitleTries})
     ON CONFLICT (conversation_id) DO UPDATE SET title = excluded.title`,
  );
  const finishTitle = db.prepare(
    'UPDATE titles SET title = ?, tries = 0 WHERE conversation_id = ?',
  );
  const missTitle = db.prepare(
    'UPDATE titles SET tries = tries - 1 WHERE conversation_id = ? AND tries > 0',
  );

  const avatarColumns = 'platform, subject_id, kind, file, file_key, checked_at, failed';
  const avatarOf = db.prepare(
    `SELECT ${avatarColumns} FROM avatars WHERE platform = ? AND subject_id = ?`,
  );
  const allAvatars = db.prepare(
    `SELECT ${avatarColumns} FROM avatars WHERE file IS NOT NULL ORDER BY platform, subject_id`,
  );
  const writeAvatar = db.prepare(
    `INSERT INTO avatars (${avatarColumns}) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (platform, subject_id) DO UPDATE SET
       kind = excluded.kind, file = excluded.file, file_key = excluded.file_key,
       checked_at = excluded.checked_at, failed = excluded.failed`,
  );
  const forgetAvatars = db.prepare(
    `DELETE FROM avatars WHERE platform = ? AND kind = ?
       AND subject_id NOT IN (SELECT value FROM json_each(?))`,
  );

  return {
    readSeq,
    advanceRead(conversationId, seq) {
      advance.run(conversationId, seq, new Date().toISOString());
      return readSeq(conversationId);
    },
    title(conversationId) {
      const row = titleRow.get(conversationId);
      return row ? String(row.title) : undefined;
    },
    setTitle(conversationId, title) {
      writeTitle.run(conversationId, title, new Date().toISOString());
    },
    titleTries: (conversationId) => Number(titleRow.get(conversationId)?.tries ?? 0),
    finishTitle(conversationId, title) {
      finishTitle.run(title, conversationId);
    },
    missTitle(conversationId) {
      missTitle.run(conversationId);
    },
    avatar(platform, id) {
      const row = avatarOf.get(platform, id);
      return row && avatarRecord(row);
    },
    avatars() {
      return allAvatars.all().map(avatarRecord);
    },
    putAvatar({ platform, id, kind, file, key, checkedAt, failed }) {
      writeAvatar.run(platform, id, kind, file ?? null, key ?? null, checkedAt, failed ? 1 : 0);
    },
    forgetAvatars(platform, kind, keep) {
      forgetAvatars.run(platform, kind, JSON.stringify([...keep]));
    },
    auth: createAuthStore(db),
    contacts: createContactStore(db),
    gists: createGistStore(db),
    close() {
      if (db.isOpen) db.close();
    },
  };
}

function avatarRecord(row: Record<string, unknown>): AvatarRecord {
  return {
    platform: String(row.platform),
    id: String(row.subject_id),
    kind: row.kind === 'group' ? 'group' : 'person',
    ...(row.file === null ? {} : { file: String(row.file) }),
    ...(row.file_key === null ? {} : { key: String(row.file_key) }),
    checkedAt: String(row.checked_at),
    failed: Number(row.failed) === 1,
  };
}
