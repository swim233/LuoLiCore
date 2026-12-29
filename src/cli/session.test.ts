import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { testPort, testService } from '../server/test-kit.js';
import type { ConversationsResponse, MessagesResponse } from '../server/types.js';
import { unreachableText } from './client.js';
import { runLines } from './lines.js';
import { createChatSession } from './session.js';
import { captureOutput, serviceClient, serviceFetch } from './test-kit.js';

// CLI 连洛璃服务：会话、客户端对着真的服务接口（app.request，mock 模型，不起端口）

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type Item = StreamPart | { gate: Promise<void> };

const usage = {
  inputTokens: { total: 10, noCache: 2, cacheRead: 8, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};
const finish = (): StreamPart => ({
  type: 'finish',
  finishReason: { unified: 'stop', raw: undefined },
  usage,
});
const text = (...deltas: string[]): Item[] => [
  { type: 'text-start', id: 't' },
  ...deltas.map((delta): Item => ({ type: 'text-delta', id: 't', delta })),
  { type: 'text-end', id: 't' },
];
const answer = (...deltas: string[]): Item[] => [...text(...deltas), finish()];

function scripted(...steps: Item[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const items = [...(steps[index++] ?? [])];
      return {
        stream: new ReadableStream<StreamPart>(
          {
            async pull(controller) {
              for (let item = items.shift(); item !== undefined; item = items.shift()) {
                if ('gate' in item) {
                  await new Promise<void>((resolve, reject) => {
                    void item.gate.then(resolve);
                    abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), {
                      once: true,
                    });
                  });
                } else {
                  controller.enqueue(item);
                  return;
                }
              }
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      };
    },
  });
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

/** stdout 与 stderr 按写入先后合成一份，stderr 的加 [err] 前缀 */
const output = captureOutput();
const printed = () => output.join('');

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 一个服务、连它的客户端和网络的开关（见 serviceFetch） */
async function setup(model: MockLanguageModelV4) {
  const service = await testService({ model });
  cleanups.push(() => service.sessions!.close(0, 300));
  const { fetch, net } = serviceFetch(service);
  const client = serviceClient(service, testPort, fetch);
  const history = async (id: string) =>
    (
      (await (
        await service.request(`/api/conversations/${id}/messages`)
      ).json()) as MessagesResponse
    ).messages;
  /** 各段的起点、原因、执行人 */
  const segments = async (id: string) =>
    (await (await service.storage.openConversation(id)).segments()).map((segment) => [
      segment.startSeq,
      segment.startReason,
      segment.startedBy?.name,
    ]);
  return { ...service, net, client, history, segments };
}

const unreachable = unreachableText(`127.0.0.1:${testPort}`);

describe('CLI 的会话：发消息', () => {
  it('发第一句时才建会话（平台 cli，发言人是 CLI 的名字）；之后接着用；打印回复与用量行', async () => {
    const { client, history, request } = await setup(scripted(answer('你好'), answer('还在')));
    const session = createChatSession({ client, author: 'Bob' });
    expect(session.conversationId).toBeUndefined();
    const before = (await (await request('/api/conversations')).json()) as ConversationsResponse;
    expect(before.conversations).toEqual([]);

    await session.say('在吗');
    const id = session.conversationId!;
    expect(id).toBeDefined();
    await session.say('还在吗');

    expect(session.conversationId).toBe(id);
    const messages = await history(id);
    expect(messages.map((m) => m.message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(messages[0]!.message.metadata?.author).toEqual({ name: 'Bob' });
    const { conversations } = (await (
      await request('/api/conversations')
    ).json()) as ConversationsResponse;
    expect(conversations).toEqual([expect.objectContaining({ id, platform: 'cli' })]);
    expect(printed()).toBe(
      [
        '你好',
        '[err]tokens 输入 10（缓存 8）· 输出 2',
        '还在',
        '[err]tokens 输入 10（缓存 8）· 输出 2',
        '',
      ].join('\n'),
    );
  });

  it('服务没在运行：打印提示，不抛错、不退出，这句话没发出去；服务起来后照常用', async () => {
    const { client, net, request } = await setup(scripted(answer('来了')));
    const session = createChatSession({ client, author: 'Bob' });
    net.down = true;
    expect(await session.say('在吗')).toBe('unreachable');

    expect(printed()).toBe(`[err]${unreachable}\n`);
    expect(session.conversationId).toBeUndefined();
    const { conversations } = (await (
      await request('/api/conversations')
    ).json()) as ConversationsResponse;
    expect(conversations).toEqual([]);

    net.down = false;
    output.length = 0;
    expect(await session.say('现在呢')).toBe('done');
    expect(printed()).toContain('来了');
  });
});

describe('CLI 的会话：Ctrl+C', () => {
  it('回复进行中：请服务中止，等到 abort 段，打「（已中止）」；半截写进历史', async () => {
    const hold = gate();
    const { client, history } = await setup(
      scripted([...text('说到'), { gate: hold.promise }, finish()]),
    );
    const session = createChatSession({ client, author: 'Bob' });
    const ctrlC = new AbortController();
    const said = session.say('在吗', ctrlC.signal);
    await waitUntil(() => printed().includes('说到'));
    ctrlC.abort();
    await said;
    hold.open();

    expect(printed()).toBe('说到\n[err]（已中止）\n');
    const messages = await history(session.conversationId!);
    expect(messages.at(-1)!.message.metadata?.aborted).toBe(true);
  });

  it('服务没理会中止：等到时限就断开请求，服务把断开当作中止；照样打「（已中止）」', async () => {
    const hold = gate();
    const { client, net, history, chats } = await setup(
      scripted([...text('说到'), { gate: hold.promise }, finish()]),
    );
    const session = createChatSession({ client, author: 'Bob', abortWait: 50 });
    const ctrlC = new AbortController();
    const said = session.say('在吗', ctrlC.signal);
    await waitUntil(() => printed().includes('说到'));
    net.ignoreAbort = true;
    ctrlC.abort();
    await said;
    await waitUntil(() => !chats!.busy(session.conversationId!));
    hold.open();

    expect(printed()).toBe('说到\n[err]（已中止）\n');
    expect((await history(session.conversationId!)).at(-1)!.message.metadata?.aborted).toBe(true);
  });
});

describe('CLI 的会话：两个终端开着同一个会话', () => {
  it('后发的排队；再排进来一条时，前一个马上打「（会和后面的消息一起回复）」，最后一个收到回复', async () => {
    const hold = gate();
    const model = scripted([...text('说到'), { gate: hold.promise }, finish()], answer('一起回复'));
    const { client, chats } = await setup(model);
    const a = createChatSession({ client, author: 'A' });
    const saidA = a.say('第一句');
    await waitUntil(() => printed().includes('说到'));
    const id = a.conversationId!;
    const b = createChatSession({ client, author: 'B', conversationId: id });
    const c = createChatSession({ client, author: 'C', conversationId: id });
    const saidB = b.say('第二句');
    await waitUntil(() => printed().includes('排队中'));
    const saidC = c.say('第三句');
    // C 排进来时 B 马上结束（一个会话最多只有一个排队的请求连着）
    await saidB;
    expect(printed()).toContain('[err]（会和后面的消息一起回复）\n');
    hold.open();
    await saidA;
    await saidC;
    await waitUntil(() => !chats!.busy(id));

    expect(printed()).toContain('一起回复');
    const prompt = JSON.stringify(model.doStreamCalls[1]!.prompt);
    expect(prompt).toContain('第二句');
    expect(prompt).toContain('第三句');
  });
});

describe('CLI 的指令', () => {
  it('会话空着：各种结果各打一句，都写在 stderr；执行人是 CLI 的发言人名字', async () => {
    const { client, segments } = await setup(
      scripted(answer('好'), answer('Bob 打了招呼。'), answer('又好')),
    );
    const session = createChatSession({ client, author: 'Bob' });
    await session.say('第一句');
    const id = session.conversationId!;
    output.length = 0;

    expect(await session.command('compact')).toBe('done');
    expect(printed()).toBe('[err]（压缩中…）\n[err]（已压缩）\n');
    output.length = 0;
    await session.command('compact');
    expect(printed()).toBe('[err]（压缩中…）\n[err]（没有可压缩的内容）\n');

    await session.say('第二句');
    output.length = 0;
    expect(await session.command('clear')).toBe('done');
    expect(printed()).toBe('[err]（已清空上下文）\n');
    output.length = 0;
    await session.command('clear');
    expect(printed()).toBe('[err]（上下文已经是空的）\n');

    expect(await segments(id)).toEqual([
      [1, 'first', undefined],
      [3, 'manual', 'Bob'],
      [5, 'clear', 'Bob'],
    ]);
  });
});

describe('CLI 的管道输入', () => {
  it('「一句话、/clear、一句话」：按顺序处理，中间那行走指令的接口，不当消息发出去；后面跟了字的当消息', async () => {
    const model = scripted(answer('一'), answer('二'), answer('三'));
    const { client, history, segments } = await setup(model);
    const session = createChatSession({ client, author: 'Bob' });

    const code = await runLines(
      ['第一句', '  /CLEAR  ', '第二句', '/compact 记住旅行计划'],
      session,
    );

    expect(code).toBe(0);
    const id = session.conversationId!;
    expect((await history(id)).map((m) => [m.seq, m.message.role])).toEqual([
      [1, 'user'],
      [2, 'assistant'],
      [3, 'user'],
      [4, 'assistant'],
      [5, 'user'],
      [6, 'assistant'],
    ]);
    const texts = (await history(id)).map((m) =>
      m.message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join(''),
    );
    expect(texts[4]).toBe('/compact 记住旅行计划');
    expect(await segments(id)).toEqual([
      [1, 'first', undefined],
      [3, 'clear', 'Bob'],
    ]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(printed()).toContain('[err]（已清空上下文）\n');
  });
});
