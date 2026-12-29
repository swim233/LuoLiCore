import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { openWebState } from '../web-state.js';
import { runPasswd } from './passwd.js';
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
});
