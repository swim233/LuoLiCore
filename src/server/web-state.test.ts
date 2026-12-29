import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openWebState } from './web-state.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function tempPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luoli-webdb-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'web.db');
}

/** initial 是第一次建立时全部会话的位置 */
async function open(path: string, initial: Array<[string, number]> = []) {
  let asked = 0;
  const state = await openWebState(path, async () => {
    asked++;
    return initial;
  });
  cleanups.push(async () => state.close());
  return { state, asked: () => asked };
}

describe('网页状态库（web.db）', () => {
  it('再打开已有的文件：不再初始化，已读位置还在', async () => {
    const path = await tempPath();
    const first = await open(path, [['a', 5]]);
    first.state.advanceRead('a', 9);
    first.state.close();

    const second = await open(path, [['a', 100]]);
    expect(second.asked()).toBe(0);
    expect(second.state.readSeq('a')).toBe(9);
  });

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
});
