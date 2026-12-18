import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// 登录用的几张表（ADR-0034），在 web.db 里（建表见 web-state.ts 的迁移）：密码、登录、通行密钥、通行密钥的用户句柄。
// 核心服务每次请求都现查，不在内存里缓存：pnpm passwd 在另一个进程里删了登录，核心服务马上认不出

/** 登录的方式 */
export type LoginMethod = 'password' | 'passkey';

/** 一次登录（一个浏览器里的 cookie）。令牌本身不存，只存它的 SHA-256 */
export type LoginRecord = {
  /** 令牌的 SHA-256（十六进制） */
  tokenHash: string;
  method: LoginMethod;
  /** 用通行密钥登录的：哪一把（凭据 id）。那一把删掉时这个登录跟着撤掉 */
  passkeyId?: string;
  createdAt: Date;
  /** 最近一次使用（最多每小时写一次） */
  usedAt: Date;
  /** 登录时的来源 IP */
  ip: string;
  /** 登录时的 User-Agent（截短） */
  userAgent: string;
};

/** 收的三种签名算法（COSE 的编号）：EdDSA（Ed25519）、ES256（P-256）、RS256 */
export type PasskeyAlgorithm = -8 | -7 | -257;

/** 一把通行密钥 */
export type PasskeyRecord = {
  /** 凭据 id（base64url） */
  id: string;
  /** 公钥：SPKI 的 DER */
  publicKey: Uint8Array;
  algorithm: PasskeyAlgorithm;
  /** 签名计数（同步的通行密钥一直是 0） */
  counter: number;
  name: string;
  createdAt: Date;
  /** 最近一次用它登录；没用过时没有 */
  usedAt?: Date;
};

export type AuthStore = {
  /** 存的密码哈希；没设过时 undefined */
  passwordHash(): string | undefined;
  /**
   * 换密码，同时删掉全部登录、换上 replacement（一起成败）。pnpm passwd 不给 replacement（全部退出）；面板里改密码
   * 给当前这个浏览器的新登录（令牌换新的，被拷走的旧 cookie 跟着作废）
   */
  setPassword(hash: string, now: Date, replacement?: LoginRecord): void;
  addLogin(record: LoginRecord): void;
  /** 按令牌的哈希找一次登录；没有时 undefined */
  login(tokenHash: string): LoginRecord | undefined;
  /** 记下最近一次使用 */
  touchLogin(tokenHash: string, usedAt: Date): void;
  /** 删掉一次登录；有这一行时为 true */
  removeLogin(tokenHash: string): boolean;
  /** 删掉最近一次使用早于 before 的登录，返回删了几个 */
  removeIdle(before: Date): number;
  /** 通行密钥的用户句柄（随机 32 字节）：第一次用到时生成，以后不变 */
  userHandle(): Uint8Array;
  /** 全部通行密钥，按添加的先后 */
  passkeys(): PasskeyRecord[];
  /** 按凭据 id 找一把；没有时 undefined */
  passkey(id: string): PasskeyRecord | undefined;
  /** 存一把；这个凭据 id 已经有了时不存，回 false */
  addPasskey(record: PasskeyRecord): boolean;
  /** 改名；没有这一把时 undefined */
  renamePasskey(id: string, name: string): PasskeyRecord | undefined;
  /**
   * 删掉一把，连同用它建的登录（一起成败）。返回删掉的那一把和撤掉了几个登录；没有这一把时 undefined
   */
  removePasskey(id: string): { passkey: PasskeyRecord; logins: number } | undefined;
  /** 用它登录了：记下签名计数、最近一次使用 */
  usePasskey(id: string, counter: number, usedAt: Date): void;
};

/** 用户句柄的字节数 */
const userHandleBytes = 32;

/** db 是打开着的 web.db（已经迁移到有这几张表的版本） */
export function createAuthStore(db: DatabaseSync): AuthStore {
  const readPassword = db.prepare('SELECT hash FROM password WHERE id = 1');
  const writePassword = db.prepare(
    `INSERT INTO password (id, hash, updated_at) VALUES (1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET hash = excluded.hash, updated_at = excluded.updated_at`,
  );
  const removeAll = db.prepare('DELETE FROM logins');
  const insertLogin = db.prepare(
    `INSERT INTO logins (token_hash, method, passkey_id, created_at, used_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const loginOf = db.prepare(
    `SELECT token_hash, method, passkey_id, created_at, used_at, ip, user_agent
     FROM logins WHERE token_hash = ?`,
  );
  const touch = db.prepare('UPDATE logins SET used_at = ? WHERE token_hash = ?');
  const removeOne = db.prepare('DELETE FROM logins WHERE token_hash = ?');
  const removeBefore = db.prepare('DELETE FROM logins WHERE used_at < ?');
  const readHandle = db.prepare('SELECT handle FROM passkey_user WHERE id = 1');
  const writeHandle = db.prepare(
    'INSERT INTO passkey_user (id, handle) VALUES (1, ?) ON CONFLICT (id) DO NOTHING',
  );
  const passkeyColumns = 'id, public_key, algorithm, counter, name, created_at, used_at';
  const allPasskeys = db.prepare(
    `SELECT ${passkeyColumns} FROM passkeys ORDER BY created_at, rowid`,
  );
  const passkeyOf = db.prepare(`SELECT ${passkeyColumns} FROM passkeys WHERE id = ?`);
  const insertPasskey = db.prepare(
    `INSERT INTO passkeys (id, public_key, algorithm, counter, name, created_at, used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
  );
  const rename = db.prepare('UPDATE passkeys SET name = ? WHERE id = ?');
  const removePasskey = db.prepare('DELETE FROM passkeys WHERE id = ?');
  const removeLoginsOf = db.prepare('DELETE FROM logins WHERE passkey_id = ?');
  const usePasskey = db.prepare('UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?');

  function insert({
    tokenHash,
    method,
    passkeyId,
    createdAt,
    usedAt,
    ip,
    userAgent,
  }: LoginRecord): void {
    insertLogin.run(
      tokenHash,
      method,
      passkeyId ?? null,
      createdAt.toISOString(),
      usedAt.toISOString(),
      ip,
      userAgent,
    );
  }

  function passkeyFrom(row: Record<string, unknown>): PasskeyRecord {
    return {
      id: String(row.id),
      publicKey: new Uint8Array(row.public_key as Uint8Array),
      algorithm: Number(row.algorithm) as PasskeyAlgorithm,
      counter: Number(row.counter),
      name: String(row.name),
      createdAt: new Date(String(row.created_at)),
      ...(row.used_at === null ? {} : { usedAt: new Date(String(row.used_at)) }),
    };
  }

  function findPasskey(id: string): PasskeyRecord | undefined {
    const row = passkeyOf.get(id);
    return row ? passkeyFrom(row) : undefined;
  }

  return {
    passwordHash() {
      const row = readPassword.get();
      return row ? String(row.hash) : undefined;
    },
    setPassword(hash, now, replacement) {
      db.exec('BEGIN IMMEDIATE');
      try {
        writePassword.run(hash, now.toISOString());
        removeAll.run();
        if (replacement) insert(replacement);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    addLogin: insert,
    login(tokenHash) {
      const row = loginOf.get(tokenHash);
      if (!row) return undefined;
      return {
        tokenHash: String(row.token_hash),
        method: String(row.method) as LoginMethod,
        ...(row.passkey_id === null ? {} : { passkeyId: String(row.passkey_id) }),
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
    userHandle() {
      // 两个进程同时第一次用到时，后写的不写（DO NOTHING），都读先写进去的那一个
      if (!readHandle.get()) writeHandle.run(randomBytes(userHandleBytes));
      return new Uint8Array(readHandle.get()!.handle as Uint8Array);
    },
    passkeys() {
      return allPasskeys.all().map(passkeyFrom);
    },
    passkey: findPasskey,
    addPasskey({ id, publicKey, algorithm, counter, name, createdAt, usedAt }) {
      const result = insertPasskey.run(
        id,
        publicKey,
        algorithm,
        counter,
        name,
        createdAt.toISOString(),
        usedAt?.toISOString() ?? null,
      );
      return Number(result.changes) > 0;
    },
    renamePasskey(id, name) {
      if (Number(rename.run(name, id).changes) === 0) return undefined;
      return findPasskey(id);
    },
    removePasskey(id) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const found = findPasskey(id);
        let logins = 0;
        if (found) {
          removePasskey.run(id);
          logins = Number(removeLoginsOf.run(id).changes);
        }
        db.exec('COMMIT');
        return found && { passkey: found, logins };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    usePasskey(id, counter, usedAt) {
      usePasskey.run(counter, usedAt.toISOString(), id);
    },
  };
}
