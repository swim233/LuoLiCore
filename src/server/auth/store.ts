import type { DatabaseSync } from 'node:sqlite';

// 登录用的两张表（ADR-0034），在 web.db 里（建表见 web-state.ts 的迁移）。核心服务每次请求都现查，不在内存里缓存：
// pnpm passwd 在另一个进程里删了登录，核心服务马上认不出

/** 登录的方式（第 3 步加通行密钥） */
export type LoginMethod = 'password';

/** 一次登录（一个浏览器里的 cookie）。令牌本身不存，只存它的 SHA-256 */
export type LoginRecord = {
  /** 令牌的 SHA-256（十六进制） */
  tokenHash: string;
  method: LoginMethod;
  createdAt: Date;
  /** 最近一次使用（最多每小时写一次） */
  usedAt: Date;
  /** 登录时的来源 IP */
  ip: string;
  /** 登录时的 User-Agent（截短） */
  userAgent: string;
};

export type AuthStore = {
  /** 存的密码哈希；没设过时 undefined */
  passwordHash(): string | undefined;
  /**
   * 换密码，同时删掉 keep 以外的全部登录（一起成败）。pnpm passwd 不给 keep（全部退出），面板里改密码给当前这个
   */
  setPassword(hash: string, now: Date, keep?: string): void;
  addLogin(record: LoginRecord): void;
  /** 按令牌的哈希找一次登录；没有时 undefined */
  login(tokenHash: string): LoginRecord | undefined;
  /** 记下最近一次使用 */
  touchLogin(tokenHash: string, usedAt: Date): void;
  /** 删掉一次登录；有这一行时为 true */
  removeLogin(tokenHash: string): boolean;
  /** 删掉最近一次使用早于 before 的登录，返回删了几个 */
  removeIdle(before: Date): number;
};

/** db 是打开着的 web.db（已经迁移到有这两张表的版本） */
export function createAuthStore(db: DatabaseSync): AuthStore {
  const readPassword = db.prepare('SELECT hash FROM password WHERE id = 1');
  const writePassword = db.prepare(
    `INSERT INTO password (id, hash, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
  );
  const removeAll = db.prepare('DELETE FROM logins');
  const removeOthers = db.prepare('DELETE FROM logins WHERE token_hash <> ?');
  const insertLogin = db.prepare(
    `INSERT INTO logins (token_hash, method, created_at, used_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const loginOf = db.prepare(
    'SELECT token_hash, method, created_at, used_at, ip, user_agent FROM logins WHERE token_hash = ?',
  );
  const touch = db.prepare('UPDATE logins SET used_at = ? WHERE token_hash = ?');
  const removeOne = db.prepare('DELETE FROM logins WHERE token_hash = ?');
  const removeBefore = db.prepare('DELETE FROM logins WHERE used_at < ?');

  return {
    passwordHash() {
      const row = readPassword.get();
      return row ? String(row.hash) : undefined;
    },
    setPassword(hash, now, keep) {
      db.exec('BEGIN IMMEDIATE');
      try {
        writePassword.run(hash, now.toISOString());
        if (keep === undefined) removeAll.run();
        else removeOthers.run(keep);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    addLogin({ tokenHash, method, createdAt, usedAt, ip, userAgent }) {
      insertLogin.run(
        tokenHash,
        method,
        createdAt.toISOString(),
        usedAt.toISOString(),
        ip,
        userAgent,
      );
    },
    login(tokenHash) {
      const row = loginOf.get(tokenHash);
      if (!row) return undefined;
      return {
        tokenHash: String(row.token_hash),
        method: String(row.method) as LoginMethod,
        createdAt: new Date(String(row.created_at)),
        usedAt: new Date(String(row.used_at)),
        ip: String(row.ip),
        userAgent: String(row.user_agent),
      };
    },
    touchLogin(tokenHash, usedAt) {
      touch.run(usedAt.toISOString(), tokenHash);
    },
    removeLogin(tokenHash) {
      return Number(removeOne.run(tokenHash).changes) > 0;
    },
    removeIdle(before) {
      return Number(removeBefore.run(before.toISOString()).changes);
    },
  };
}
