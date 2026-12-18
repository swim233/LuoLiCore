import {
  chmodSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { newToken, writeCliToken } from '../server/auth/cli-token.js';
import { testPort, testService } from '../server/test-kit.js';
import { createClient, ServiceUnreachable, TokenProblem, type Fetch } from './client.js';
import * as notice from './notice.js';
import { createChatSession } from './session.js';

// CLI 的令牌（ADR-0034）：核心服务每次启动写一个新的令牌文件，CLI 每次连接时读，带 Authorization: Bearer

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-token-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 一个服务（不带测试的凭证）和连它的 fetch；down 为真时像服务没在运行 */
async function setup() {
  const service = await testService();
  const net = { down: false };
  const fetch: Fetch = async (url, init = {}) => {
    if (net.down) throw new TypeError('fetch failed');
    return service.bare(new URL(url).pathname, init);
  };
  return { service, net, fetch };
}

describe('核心服务写的令牌文件', () => {
  it('权限 600，内容是令牌；再写一次整个换掉，不留临时文件', async () => {
    const dir = tempDir();
    const path = join(dir, 'cli-token');

    const first = newToken();
    await writeCliToken(path, first);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8').trim()).toBe(first);
    expect(first).toMatch(/^[\w-]{43}$/);

    const second = newToken();
    expect(second).not.toBe(first);
    chmodSync(path, 0o644);
    await writeCliToken(path, second);
    expect(readFileSync(path, 'utf8').trim()).toBe(second);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['cli-token']);
  });
});

describe('CLI 带令牌连接', () => {
  it('每次连接都读一遍令牌文件：服务重启换了令牌，不用重开 CLI', async () => {
    const { service, fetch } = await setup();
    const path = join(tempDir(), 'cli-token');
    writeFileSync(path, 'stale-token\n');
    const client = createClient({ port: testPort, fetch, tokenPath: path });

    await expect(client.healthy()).rejects.toThrow(
      new TokenProblem('令牌无效，请确认 CLI 与核心服务使用同一数据目录'),
    );
    await writeCliToken(path, service.cliToken);
    expect(await client.healthy()).toBe(true);
    expect(await client.latestCliConversation()).toBeUndefined();
  });

  it('读不了令牌文件：权限不足叫人换用户，文件不存在写「文件不存在」，别的写系统的说明；路径写绝对路径', async () => {
    const { fetch } = await setup();
    const denied = createClient({
      port: testPort,
      fetch,
      tokenPath: 'data/cli-token',
      readToken: async () => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', errno: -13 });
      },
    });
    const missing = createClient({
      port: testPort,
      fetch,
      tokenPath: join(tempDir(), 'none', 'cli-token'),
    });
    // 令牌文件的位置是个目录：照用系统的说明
    const directory = tempDir();
    const notFile = createClient({ port: testPort, fetch, tokenPath: directory });

    await expect(denied.healthy()).rejects.toThrow(
      `无法读取令牌文件 ${resolve('data/cli-token')}，请以运行核心服务的用户执行`,
    );
    const error = await missing.healthy().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TokenProblem);
    expect((error as Error).message).toMatch(
      /^无法读取令牌文件 \/.*\/none\/cli-token：文件不存在$/,
    );
    await expect(notFile.healthy()).rejects.toThrow(
      `无法读取令牌文件 ${directory}：illegal operation on a directory`,
    );
  });

  it('真的没有读权限的文件（不以 root 运行时）同样叫人换用户', async () => {
    if (process.getuid?.() === 0) return;
    const { fetch } = await setup();
    const path = join(tempDir(), 'cli-token');
    writeFileSync(path, 'x');
    chmodSync(path, 0o000);
    const client = createClient({ port: testPort, fetch, tokenPath: path });

    await expect(client.healthy()).rejects.toThrow(
      `无法读取令牌文件 ${path}，请以运行核心服务的用户执行`,
    );
  });

  it('服务没在运行时照旧是连不上，不说令牌（令牌文件也读不了时同样）', async () => {
    const { fetch, net } = await setup();
    net.down = true;
    const client = createClient({
      port: testPort,
      fetch,
      tokenPath: join(tempDir(), 'none', 'cli-token'),
    });

    expect(await client.healthy()).toBe(false);
    await expect(client.latestCliConversation()).rejects.toBeInstanceOf(ServiceUnreachable);
  });

  it('对话中途令牌不对：打那一句，当作连不上（管道输入时不再处理后面的行）', async () => {
    const { fetch } = await setup();
    const lines: string[] = [];
    vi.spyOn(notice, 'errorLine').mockImplementation((text) => void lines.push(text));
    const client = createClient({
      port: testPort,
      fetch,
      tokenPath: 'data/cli-token',
      readToken: async () => 'wrong-token',
    });
    const session = createChatSession({ client, author: 'Bob' });

    expect(await session.say('你好')).toBe('unreachable');
    expect(await session.pluginCommand('ping', '', '/ping')).toBe('unreachable');
    expect(lines).toEqual([
      '令牌无效，请确认 CLI 与核心服务使用同一数据目录',
      '令牌无效，请确认 CLI 与核心服务使用同一数据目录',
    ]);
  });
});
