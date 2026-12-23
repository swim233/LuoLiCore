import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../core/index.js';
import { lastSeqs, openWebState, type WebState } from './web-state.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luoli-webdb-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'web.db');
}

/** initial 是第一次建立时全部会话的位置；web 是升级时只问网页会话的，默认没有 */
async function open(
  path: string,
  initial: Array<[string, number]> = [],
  web: Array<[string, number]> = [],
) {
  let asked = 0;
  const state = await openWebState(path, async (platform) => {
    if (platform !== undefined) return web;
    asked++;
    return initial;
  });
  cleanups.push(async () => state.close());
  return { state, asked: () => asked };
}

/** 把关掉的文件退回第 version 版：只留那一版有的表（tables），以后加的都去掉 */
function rollBack(path: string, version: number, tables: readonly string[]): void {
  const raw = new DatabaseSync(path);
  for (const { name } of raw.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
    if (!tables.includes(String(name))) raw.exec(`DROP TABLE ${String(name)}`);
  }
  raw.exec(`PRAGMA user_version = ${version}`);
  raw.close();
}

const sixthTables = [
  'read_marks',
  'titles',
  'avatars',
  'password',
  'logins',
  'passkeys',
  'passkey_user',
];

describe('网页状态库（web.db）', () => {
  it('第一次建立时用现有会话初始化已读位置；没记过的会话为 0', async () => {
    const { state, asked } = await open(await tempPath(), [
      ['a', 12],
      ['b', 3],
    ]);

    expect(asked()).toBe(1);
    expect(state.readSeq('a')).toBe(12);
    expect(state.readSeq('b')).toBe(3);
    expect(state.readSeq('new')).toBe(0);
  });

  it('再打开已有的文件：不再初始化，已读位置还在', async () => {
    const path = await tempPath();
    const first = await open(path, [['a', 5]]);
    first.state.advanceRead('a', 9);
    first.state.close();

    const second = await open(path, [['a', 100]]);
    expect(second.asked()).toBe(0);
    expect(second.state.readSeq('a')).toBe(9);
  });

  it('已读位置只往前走', async () => {
    const { state } = await open(await tempPath(), [['a', 5]]);

    expect(state.advanceRead('a', 8)).toBe(8);
    expect(state.advanceRead('a', 6)).toBe(8);
    expect(state.advanceRead('a', 8)).toBe(8);
    expect(state.advanceRead('new', 2)).toBe(2);
    expect(state.readSeq('a')).toBe(8);
  });

  it('标题：记下、覆盖、再打开还在；没记过的为 undefined', async () => {
    const path = await tempPath();
    const first = await open(path);
    expect(first.state.title('w1')).toBeUndefined();
    first.state.setTitle('w1', '今天天气怎么样');
    first.state.setTitle('w2', '图片');
    first.state.setTitle('w2', '改过的');
    first.state.close();

    const second = await open(path);
    expect(second.state.title('w1')).toBe('今天天气怎么样');
    expect(second.state.title('w2')).toBe('改过的');
  });

  it('生成标题还能试几次：新会话 3 次，没生成出来减一、减到 0 为止，生成好了归零；没记过标题的为 0', async () => {
    const { state } = await open(await tempPath());
    expect(state.titleTries('a')).toBe(0);
    state.missTitle('a');
    state.finishTitle('a', '不该有的');
    expect(state.title('a')).toBeUndefined();

    state.setTitle('a', '第一句');
    const left = [state.titleTries('a')];
    for (let n = 0; n < 4; n++) {
      state.missTitle('a');
      left.push(state.titleTries('a'));
    }
    expect(left).toEqual([3, 2, 1, 0, 0]);
    expect(state.title('a')).toBe('第一句');

    state.setTitle('b', '第一句');
    state.finishTitle('b', '生成的');
    expect([state.title('b'), state.titleTries('b')]).toEqual(['生成的', 0]);
  });

  it('第一版的旧文件（只有已读位置）：升级加上标题表，已读位置照旧、不再初始化', async () => {
    const path = await tempPath();
    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TABLE read_marks (
      conversation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, updated_at TEXT NOT NULL)`);
    raw.exec("INSERT INTO read_marks VALUES ('a', 7, '2026-11-08T00:00:00.000Z')");
    raw.exec('PRAGMA user_version = 1');
    raw.close();

    const { state, asked } = await open(path, [['a', 100]]);
    expect(asked()).toBe(0);
    expect(state.readSeq('a')).toBe(7);
    state.setTitle('w', '新对话的标题');
    expect(state.title('w')).toBe('新对话的标题');
  });

  it('头像的记录：按平台和 id 记，整行覆盖；再打开还在；列出的只有有头像的', async () => {
    const path = await tempPath();
    const first = await open(path);
    expect(first.state.avatar('telegram', '-1001')).toBeUndefined();
    first.state.putAvatar({
      platform: 'telegram',
      id: '-1001',
      kind: 'group',
      file: 'luoli-file:a.jpg',
      key: 'u1',
      checkedAt: '2026-12-01T00:00:00.000Z',
      failed: false,
    });
    first.state.putAvatar({
      platform: 'telegram',
      id: '11',
      kind: 'person',
      checkedAt: '2026-12-01T00:00:00.000Z',
      failed: false,
    });
    // 同一个 id、别的平台是另一条
    first.state.putAvatar({
      platform: 'other',
      id: '11',
      kind: 'person',
      file: 'luoli-file:b.jpg',
      key: 'u2',
      checkedAt: '2026-12-01T00:00:00.000Z',
      failed: false,
    });
    // 覆盖：失败了，旧图留着
    first.state.putAvatar({
      platform: 'telegram',
      id: '-1001',
      kind: 'group',
      file: 'luoli-file:a.jpg',
      key: 'u1',
      checkedAt: '2026-12-02T00:00:00.000Z',
      failed: true,
    });
    first.state.close();

    const second = await open(path);
    expect(second.state.avatar('telegram', '-1001')).toEqual({
      platform: 'telegram',
      id: '-1001',
      kind: 'group',
      file: 'luoli-file:a.jpg',
      key: 'u1',
      checkedAt: '2026-12-02T00:00:00.000Z',
      failed: true,
    });
    expect(second.state.avatar('telegram', '11')).toEqual({
      platform: 'telegram',
      id: '11',
      kind: 'person',
      checkedAt: '2026-12-01T00:00:00.000Z',
      failed: false,
    });
    expect(second.state.avatars().map(({ platform, id }) => `${platform}:${id}`)).toEqual([
      'other:11',
      'telegram:-1001',
    ]);
  });

  it('第二版的旧文件（已读位置和标题）：升级加上头像表，原来的照旧，旧会话的标题不再生成', async () => {
    const path = await tempPath();
    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TABLE read_marks (
      conversation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, updated_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE titles (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL)`);
    raw.exec("INSERT INTO read_marks VALUES ('a', 7, '2026-11-08T00:00:00.000Z')");
    raw.exec("INSERT INTO titles VALUES ('w', '旧标题', '2026-11-08T00:00:00.000Z')");
    raw.exec('PRAGMA user_version = 2');
    raw.close();

    const { state, asked } = await open(path, [['a', 100]]);
    expect(asked()).toBe(0);
    expect(state.readSeq('a')).toBe(7);
    expect(state.title('w')).toBe('旧标题');
    expect(state.titleTries('w')).toBe(0);
    expect(state.avatars()).toEqual([]);
  });

  it('第三版的旧文件（加了头像）：升级加上密码和登录的表，原来的照旧，没有密码、没有登录', async () => {
    const path = await tempPath();
    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TABLE read_marks (
      conversation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, updated_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE titles (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE avatars (
      platform TEXT NOT NULL, subject_id TEXT NOT NULL, kind TEXT NOT NULL, file TEXT, file_key TEXT,
      checked_at TEXT NOT NULL, failed INTEGER NOT NULL, PRIMARY KEY (platform, subject_id))`);
    raw.exec("INSERT INTO read_marks VALUES ('a', 7, '2026-11-08T00:00:00.000Z')");
    raw.exec('PRAGMA user_version = 3');
    raw.close();

    const { state, asked } = await open(path, [['a', 100]]);
    expect(asked()).toBe(0);
    expect(state.readSeq('a')).toBe(7);
    expect(state.auth.passwordHash()).toBeUndefined();
    expect(state.auth.login('x')).toBeUndefined();

    const at = new Date('2026-12-18T08:00:00.000Z');
    state.auth.setPassword('scrypt$N=1024,r=8,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5a2V5', at);
    state.auth.addLogin({
      tokenHash: 'h1',
      method: 'password',
      createdAt: at,
      usedAt: at,
      ip: '203.0.113.5',
      userAgent: 'UA',
    });
    state.close();
    const again = await open(path);
    expect(again.state.auth.passwordHash()).toMatch(/^scrypt\$/);
    expect(again.state.auth.login('h1')).toEqual({
      tokenHash: 'h1',
      method: 'password',
      createdAt: at,
      usedAt: at,
      ip: '203.0.113.5',
      userAgent: 'UA',
    });
  });

  it('第四版的旧文件（加了登录）：升级加上通行密钥的表，原来的登录照旧（不是用通行密钥登录的）', async () => {
    const path = await tempPath();
    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TABLE read_marks (
      conversation_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, updated_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE titles (
      conversation_id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE avatars (
      platform TEXT NOT NULL, subject_id TEXT NOT NULL, kind TEXT NOT NULL, file TEXT, file_key TEXT,
      checked_at TEXT NOT NULL, failed INTEGER NOT NULL, PRIMARY KEY (platform, subject_id))`);
    raw.exec(`CREATE TABLE password (
      id INTEGER PRIMARY KEY CHECK (id = 1), hash TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    raw.exec(`CREATE TABLE logins (
      token_hash TEXT PRIMARY KEY, method TEXT NOT NULL, created_at TEXT NOT NULL, used_at TEXT NOT NULL,
      ip TEXT NOT NULL, user_agent TEXT NOT NULL)`);
    raw.exec(
      "INSERT INTO logins VALUES ('h1', 'password', '2026-12-18T08:00:00.000Z', '2026-12-18T08:00:00.000Z', '203.0.113.5', 'UA')",
    );
    raw.exec('PRAGMA user_version = 4');
    raw.close();

    const { state } = await open(path);
    const at = new Date('2026-12-18T08:00:00.000Z');
    expect(state.auth.login('h1')).toEqual({
      tokenHash: 'h1',
      method: 'password',
      createdAt: at,
      usedAt: at,
      ip: '203.0.113.5',
      userAgent: 'UA',
    });
    expect(state.auth.passkeys()).toEqual([]);
    state.auth.addLogin({
      tokenHash: 'h2',
      method: 'passkey',
      passkeyId: 'cred-1',
      createdAt: at,
      usedAt: at,
      ip: '203.0.113.6',
      userAgent: 'UA2',
    });
    expect(state.auth.login('h2')).toMatchObject({ method: 'passkey', passkeyId: 'cred-1' });
  });

  it('第六版的旧文件（加了标题的次数）：升级加上白名单外的人和群的表，原来的照旧', async () => {
    const path = await tempPath();
    const first = await open(path, [['a', 7]]);
    first.state.setTitle('w', '标题');
    first.state.putAvatar({
      platform: 'telegram',
      id: '11',
      kind: 'person',
      file: 'luoli-file:a.jpg',
      key: 'u1',
      checkedAt: '2026-12-01T00:00:00.000Z',
      failed: false,
    });
    first.state.close();
    rollBack(path, 6, sixthTables);

    const { state, asked } = await open(path, [['a', 100]]);
    expect(asked()).toBe(0);
    expect(state.readSeq('a')).toBe(7);
    expect([state.title('w'), state.titleTries('w')]).toEqual(['标题', 3]);
    expect(state.avatar('telegram', '11')?.file).toBe('luoli-file:a.jpg');
    expect(state.contacts.all()).toEqual([]);
    const record = {
      kind: 'person' as const,
      id: '21',
      name: '小明',
      firstAt: '2026-12-01T00:00:00.000Z',
      lastAt: '2026-12-02T00:00:00.000Z',
      gone: false,
    };
    state.contacts.save({ put: [record], remove: [] });
    expect(state.contacts.all()).toEqual([record]);
  });

  it('网页会话以前不算未读的旧文件：升级时现有的网页会话都算看到最后一条，别的会话的位置不动；只做这一次', async () => {
    const storage = createMemoryStorage();
    let messages = 0;
    const say = async (id: string, count: number) => {
      const store = await storage.openConversation(id);
      for (let n = 0; n < count; n++) {
        await store.add({
          id: `m${++messages}`,
          role: 'assistant',
          metadata: { createdAt: '2026-12-01T00:00:00.000Z' },
          parts: [{ type: 'text', text: '一句' }],
        });
      }
    };
    const create = async (platform: string, count: number) => {
      const id = await storage.createConversation({ platform });
      await say(id, count);
      return id;
    };
    const behind = await create('web', 4);
    const never = await create('web', 3);
    const empty = await create('web', 0);
    const group = await create('telegram', 5);
    const cli = await create('cli', 2);
    const path = await tempPath();
    const old = await openWebState(path, async () => [
      [behind, 1],
      [group, 2],
    ]);
    old.close();
    rollBack(path, 6, sixthTables);

    const reads = async () => {
      const state = await openWebState(path, (platform) => lastSeqs(storage, platform));
      const seqs = [behind, never, empty, group, cli].map((id) => state.readSeq(id));
      state.close();
      return seqs;
    };
    expect(await reads()).toEqual([4, 3, 0, 2, 0]);
    await say(behind, 2);
    expect(await reads()).toEqual([4, 3, 0, 2, 0]);
  });

  it.each([
    [7, '网页会话算看到最后一条', 5],
    [8, '网页会话的位置不再动', 2],
  ])(
    '第 %i 版的旧文件（还没有标题和摘要的表）：升级加上，原来的照旧，%s',
    async (version, _, webSeq) => {
      const path = await tempPath();
      const at = new Date('2026-12-18T08:00:00.000Z');
      const first = await open(path, [
        ['a', 7],
        ['w', 2],
      ]);
      first.state.setTitle('w', '标题');
      first.state.putAvatar({
        platform: 'telegram',
        id: '11',
        kind: 'person',
        file: 'luoli-file:a.jpg',
        checkedAt: at.toISOString(),
        failed: false,
      });
      first.state.auth.setPassword(
        'scrypt$N=1024,r=8,p=1$c2FsdHNhbHQ$a2V5a2V5a2V5a2V5a2V5a2V5',
        at,
      );
      first.state.auth.addLogin({
        tokenHash: 'h1',
        method: 'password',
        createdAt: at,
        usedAt: at,
        ip: '203.0.113.5',
        userAgent: 'UA',
      });
      const contact = {
        kind: 'person' as const,
        id: '21',
        name: '小明',
        firstAt: at.toISOString(),
        lastAt: at.toISOString(),
        gone: false,
      };
      first.state.contacts.save({ put: [contact], remove: [] });
      first.state.close();
      rollBack(path, version, [...sixthTables, 'telegram_contacts']);

      const { state, asked } = await open(path, [['a', 100]], [['w', 5]]);
      expect(asked()).toBe(0);
      expect([state.readSeq('a'), state.readSeq('w')]).toEqual([7, webSeq]);
      expect([state.title('w'), state.titleTries('w')]).toEqual(['标题', 3]);
      expect(state.avatar('telegram', '11')?.file).toBe('luoli-file:a.jpg');
      expect(state.auth.passwordHash()).toMatch(/^scrypt\$/);
      expect(state.auth.login('h1')).toMatchObject({ method: 'password' });
      expect(state.contacts.all()).toEqual([contact]);
      expect(state.gists.pending()).toEqual([]);
      const key = { kind: 'task-title' as const, id: '1' };
      expect(state.gists.begin(key, '原文')).toBe(3);
      expect(state.gists.finish(key, '原文', '标题')).toBe(true);
      expect(state.gists.text(key, '原文')).toBe('标题');
    },
  );

  it('通行密钥：按添加的先后列出，凭据 id 不重复，改名、记下使用、删除（连同用它建的登录）；用户句柄生成一次以后不变', async () => {
    const path = await tempPath();
    const { state } = await open(path);
    const key = (id: string, createdAt: string) => ({
      id,
      publicKey: new Uint8Array([1, 2, 3]),
      algorithm: -7 as const,
      counter: 0,
      name: `钥匙 ${id}`,
      createdAt: new Date(createdAt),
    });

    expect(state.auth.addPasskey(key('b', '2026-12-18T09:00:00.000Z'))).toBe(true);
    expect(state.auth.addPasskey(key('a', '2026-12-18T08:00:00.000Z'))).toBe(true);
    expect(state.auth.addPasskey(key('a', '2026-12-18T10:00:00.000Z'))).toBe(false);
    expect(state.auth.passkeys().map((record) => record.id)).toEqual(['a', 'b']);
    expect(state.auth.passkey('a')).toEqual(key('a', '2026-12-18T08:00:00.000Z'));

    expect(state.auth.renamePasskey('a', '新名字')?.name).toBe('新名字');
    expect(state.auth.renamePasskey('none', 'x')).toBeUndefined();
    const used = new Date('2026-12-19T08:00:00.000Z');
    state.auth.usePasskey('a', 7, used);
    expect(state.auth.passkey('a')).toMatchObject({ counter: 7, usedAt: used });
    const login = (tokenHash: string, passkeyId?: string) =>
      state.auth.addLogin({
        tokenHash,
        method: passkeyId ? 'passkey' : 'password',
        ...(passkeyId ? { passkeyId } : {}),
        createdAt: used,
        usedAt: used,
        ip: '203.0.113.5',
        userAgent: 'UA',
      });
    login('with-b-1', 'b');
    login('with-b-2', 'b');
    login('with-a', 'a');
    login('password');
    // 删掉一把：用它建的登录一起撤掉，别的不动
    const removed = state.auth.removePasskey('b');
    expect(removed?.passkey.name).toBe('钥匙 b');
    expect(removed?.logins).toBe(2);
    expect(state.auth.login('with-b-1')).toBeUndefined();
    expect(state.auth.login('with-b-2')).toBeUndefined();
    expect(state.auth.login('with-a')).toBeDefined();
    expect(state.auth.login('password')).toBeDefined();
    expect(state.auth.removePasskey('b')).toBeUndefined();

    const handle = state.auth.userHandle();
    expect(handle).toHaveLength(32);
    expect(state.auth.userHandle()).toEqual(handle);
    state.close();
    const again = await open(path);
    expect(again.state.auth.userHandle()).toEqual(handle);
    expect(again.state.auth.passkeys().map((record) => record.name)).toEqual(['新名字']);
  });

  it('文件的版本比程序新时报错，不动文件', async () => {
    const path = await tempPath();
    const raw = new DatabaseSync(path);
    raw.exec('PRAGMA user_version = 99');
    raw.close();

    await expect(openWebState(path, async () => [])).rejects.toThrow('版本比程序新');
  });

  it('初始化出错时不留下半截：下次打开重新初始化', async () => {
    const path = await tempPath();
    await expect(
      openWebState(path, async () => {
        throw new Error('读不了会话');
      }),
    ).rejects.toThrow('读不了会话');

    const { state, asked } = await open(path, [['a', 4]]);
    expect(asked()).toBe(1);
    expect(state.readSeq('a')).toBe(4);
  });

  it('关闭后可以再关闭', async () => {
    const { state } = await open(await tempPath());
    state.close();
    expect(() => (state as WebState).close()).not.toThrow();
  });
});
