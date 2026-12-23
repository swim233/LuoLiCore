import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type Message } from '../../core/index.js';
import { openWebState } from '../web-state.js';
import { tokenHashOf } from './cli-token.js';
import { runPasswd, savePassword } from './passwd.js';
import { verifyPassword } from './password.js';

// pnpm passwd（ADR-0034）：stdin 不是终端时读一行当密码。照核心服务的规矩找 web.db、第一次时建库

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-passwd-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 跑一次：stdin 是给的文字（不是终端），返回退出码和两路输出 */
async function run(env: Record<string, string>, input: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runPasswd({
    env,
    stdin: Readable.from([input]),
    stdout: { write: (text: string) => stdout.push(text) },
    stderr: { write: (text: string) => stderr.push(text) },
  });
  return { code, stdout: stdout.join(''), stderr: stderr.join('') };
}

async function storedHash(path: string): Promise<string | undefined> {
  const state = await openWebState(path, async () => []);
  try {
    return state.auth.passwordHash();
  } finally {
    state.close();
  }
}

const message = (id: string, text: string): Message => ({
  id,
  role: 'user',
  metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
  parts: [{ type: 'text', text }],
});

describe('pnpm passwd', () => {
  it('读一行当密码（去掉行尾的换行），存成哈希，打「密码已设置，所有设备已退出登录」', async () => {
    const dir = tempDir();
    const env = { LUOLI_DB: join(dir, 'luoli.db') };

    const result = await run(env, 'correct horse battery\r\nsecond line\n');

    expect(result).toEqual({ code: 0, stdout: '密码已设置，所有设备已退出登录\n', stderr: '' });
    const hash = (await storedHash(join(dir, 'web.db')))!;
    expect(await verifyPassword('correct horse battery', hash)).toBe(true);
    expect(await verifyPassword('second line', hash)).toBe(false);
  });

  it('照核心服务的规矩找 web.db：LUOLI_WEB_DB 优先，空的按没设', async () => {
    const dir = tempDir();

    await run(
      { LUOLI_DB: join(dir, 'a', 'luoli.db'), LUOLI_WEB_DB: join(dir, 'b', 'panel.db') },
      'correct horse battery\n',
    );
    await run(
      { LUOLI_DB: join(dir, 'c', 'luoli.db'), LUOLI_WEB_DB: '' },
      'correct horse battery\n',
    );

    expect(existsSync(join(dir, 'b', 'panel.db'))).toBe(true);
    expect(existsSync(join(dir, 'a', 'web.db'))).toBe(false);
    expect(existsSync(join(dir, 'c', 'web.db'))).toBe(true);
  });

  it('太短（按码点数不到 12 个，含空输入）：打「密码至少 12 个字符」，退出码 1，不建库', async () => {
    const dir = tempDir();
    const env = { LUOLI_DB: join(dir, 'luoli.db') };

    for (const input of ['short pass1\n', '', '\n', '😀'.repeat(11)]) {
      expect(await run(env, input)).toEqual({
        code: 1,
        stdout: '',
        stderr: '密码至少 12 个字符\n',
      });
    }
    expect(existsSync(join(dir, 'web.db'))).toBe(false);
  });

  it('web.db 不存在时照核心服务第一次建库的规矩建：现有会话都算已读；旧版本的只把网页会话算已读；主库不存在时不建主库', async () => {
    const dir = tempDir();
    const dbPath = join(dir, 'luoli.db');
    const storage = openSqliteStorage(dbPath);
    const id = await storage.createConversation({ platform: 'cli' });
    const store = await storage.openConversation(id);
    await store.add(message('m1', '一'));
    await store.add(message('m2', '二'));
    const web = await storage.createConversation({ platform: 'web' });
    await (await storage.openConversation(web)).add(message('m3', '三'));
    storage.close();

    expect((await run({ LUOLI_DB: dbPath }, 'correct horse battery\n')).code).toBe(0);

    const state = await openWebState(join(dir, 'web.db'), async () => {
      throw new Error('不会再初始化');
    });
    expect(state.readSeq(id)).toBe(2);
    state.close();

    // 第一版的文件，只有已读位置：CLI 会话看到第 1 条，网页会话没记过
    const oldPath = join(dir, 'old.db');
    const raw = new DatabaseSync(oldPath);
    raw.exec(`
      CREATE TABLE read_marks (
        conversation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, updated_at TEXT NOT NULL
      );
      INSERT INTO read_marks VALUES ('${id}', 1, '2026-12-01T10:00:00.000Z');
      PRAGMA user_version = 1;
    `);
    raw.close();
    await savePassword({ LUOLI_DB: dbPath, LUOLI_WEB_DB: oldPath }, 'correct horse battery');
    const upgraded = await openWebState(oldPath, async () => []);
    expect([id, web].map((each) => upgraded.readSeq(each))).toEqual([1, 1]);
    upgraded.close();

    const empty = tempDir();
    expect((await run({ LUOLI_DB: join(empty, 'luoli.db') }, 'correct horse battery\n')).code).toBe(
      0,
    );
    expect(existsSync(join(empty, 'luoli.db'))).toBe(false);
  });

  it('全部登录作废；核心服务开着 web.db 时也能运行', async () => {
    const dir = tempDir();
    const webDb = join(dir, 'web.db');
    // 核心服务那一边：开着库，有两个登录
    const service = await openWebState(webDb, async () => []);
    cleanups.push(() => service.close());
    const at = new Date();
    for (const token of ['a', 'b']) {
      service.auth.addLogin({
        tokenHash: tokenHashOf(token),
        method: 'password',
        createdAt: at,
        usedAt: at,
        ip: '127.0.0.1',
        userAgent: '',
      });
    }

    await savePassword({ LUOLI_DB: join(dir, 'luoli.db') }, 'correct horse battery');

    expect(service.auth.login(tokenHashOf('a'))).toBeUndefined();
    expect(service.auth.login(tokenHashOf('b'))).toBeUndefined();
    expect(await verifyPassword('correct horse battery', service.auth.passwordHash()!)).toBe(true);
  });
});
