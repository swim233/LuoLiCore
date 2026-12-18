import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CommandOutcome, PluginCommands } from '../server/plugin-host/commands.js';
import { testPort, testService } from '../server/test-kit.js';
import type { MessagesResponse } from '../server/types.js';
import { createClient, unreachableText, type Fetch } from './client.js';
import { runLines } from './lines.js';
import { createChatSession } from './session.js';

// CLI 里插件的指令（ADR-0030）：对着真的服务接口（app.request，mock 模型，不起端口），插件的指令换成测试里给的

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** 每次都回 text 的模型 */
function replying(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream<StreamPart>({
        chunks: [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: text },
          { type: 'text-end', id: 't' },
          {
            type: 'finish',
            finishReason: { unified: 'stop', raw: undefined },
            usage: {
              inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
          },
        ],
      }),
    }),
  });
}

/** stdout 与 stderr 按写入先后合成一份，stderr 的加 [err] 前缀 */
let output: string[] = [];
const printed = () => output.join('');
beforeEach(() => {
  output = [];
  vi.stubEnv('NO_COLOR', '1');
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    output.push(`[err]${String(chunk)}`);
    return true;
  });
});

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** 测试里的插件指令：/hello 回它拿到的会话和参数，/quiet 不回，/boom 失败，/slow 到时 */
function fakeCommands() {
  const requests: Array<{ name: string; conversationId?: string; args: string; author: string }> =
    [];
  const outcomes: Record<string, (args: string, conversationId?: string) => CommandOutcome> = {
    hello: (args, conversationId) => ({
      ok: true,
      text: `你好，${args}（${conversationId === undefined ? '没有会话' : '有会话'}）`,
    }),
    quiet: () => ({ ok: true }),
    boom: () => ({ ok: false, error: '指令执行失败' }),
    slow: () => ({ ok: false, error: '指令执行超时', timedOut: true }),
    // 核心服务开始退出，中止了它
    gone: () => ({ ok: false, error: '指令执行失败', aborted: true }),
  };
  const commands: PluginCommands = {
    has: (name) => name in outcomes,
    list: () => [],
    async run(name, { conversationId, args, author, platform }) {
      expect(platform).toBe('cli');
      requests.push({
        name,
        ...(conversationId !== undefined ? { conversationId } : {}),
        args,
        author,
      });
      return outcomes[name]!(args, conversationId);
    },
    close: () => {},
  };
  return { commands, requests };
}

async function setup() {
  const { commands, requests } = fakeCommands();
  const model = replying('收到');
  const service = await testService({ model, commands });
  cleanups.push(() => service.sessions!.close(0, 300));
  const net = { down: false };
  const fetch: Fetch = async (url, init = {}) => {
    if (net.down) throw new TypeError('fetch failed');
    // 不带测试的凭证：令牌由 CLI 自己读、自己带
    return service.bare(new URL(url).pathname, init);
  };
  const client = createClient({
    port: testPort,
    fetch,
    tokenPath: 'data/cli-token',
    readToken: async () => service.cliToken,
  });
  const session = createChatSession({ client, author: 'Bob' });
  const history = async (id: string) =>
    (
      (await (
        await service.request(`/api/conversations/${id}/messages`)
      ).json()) as MessagesResponse
    ).messages.map((m) => m.message.parts.find((part) => part.type === 'text')?.text);
  return { session, requests, model, net, history };
}

it('插件的指令：交给服务执行，回的文字打成提示；名字不分大小写；还没有会话时不带会话；不进历史', async () => {
  const { session, requests, model } = await setup();

  expect(await runLines(['/hello 世界', '/HELLO', '/quiet'], session)).toBe(0);

  expect(printed()).toBe('[err]你好，世界（没有会话）\n[err]你好，（没有会话）\n');
  expect(requests).toEqual([
    { name: 'hello', args: '世界', author: 'Bob' },
    { name: 'hello', args: '', author: 'Bob' },
    { name: 'quiet', args: '', author: 'Bob' },
  ]);
  expect(session.conversationId).toBeUndefined();
  expect(model.doStreamCalls).toHaveLength(0);
});

it('发过第一句以后带上会话；出错、到时照内置指令的样子打一句', async () => {
  const { session, requests } = await setup();

  await runLines(['在吗', '/hello', '/boom 参数', '/slow'], session);

  expect(requests[0]).toEqual({
    name: 'hello',
    conversationId: session.conversationId,
    args: '',
    author: 'Bob',
  });
  expect(printed()).toContain(
    '[err]你好，（有会话）\n[err]（指令执行失败）\n[err]（指令执行超时）\n',
  );
});

it('服务没有这条指令：当普通消息发出去；内置的带了参数、后面跟了很长一段（超过指令参数的上限）的也一样', async () => {
  const { session, requests, model, history } = await setup();
  const long = `/nosuch ${'长'.repeat(5000)}`;

  await runLines(['/nosuch 你好', '/compact 重点记住旅行计划', long], session);

  expect(requests).toEqual([]);
  expect(model.doStreamCalls).toHaveLength(3);
  expect(await history(session.conversationId!)).toEqual([
    '/nosuch 你好',
    '收到',
    '/compact 重点记住旅行计划',
    '收到',
    long,
    '收到',
  ]);
});

it('真的指令参数超长：照发消息被拒的样子打；核心服务开始退出中止了的：打「（已中止）」', async () => {
  const { session, requests } = await setup();

  await runLines([`/hello ${'长'.repeat(5000)}`, '/gone'], session);

  expect(printed()).toMatch(/^\[err\]发送失败：请求参数不对：.*\n\[err\]（已中止）\n$/);
  expect(requests.map(({ name }) => name)).toEqual(['gone']);
});

it('连不上服务：打连不上的提示，管道输入不再往下处理', async () => {
  const { session, net, requests } = await setup();
  net.down = true;

  expect(await runLines(['/hello', '/hello'], session)).toBe(1);

  expect(printed()).toBe(`[err]${unreachableText(`127.0.0.1:${testPort}`)}\n`);
  expect(requests).toEqual([]);
});
