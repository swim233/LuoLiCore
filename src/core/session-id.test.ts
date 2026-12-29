import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  type Conversation,
  type ConversationStore,
  type SegmentOptions,
  type SessionHeaders,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  until,
  advance,
  recordingLogger,
  finish,
  answer,
  httpError,
  type StreamPart,
} from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// session id：一段一个，发给模型的请求带上它（经创建会话时给的 sessionHeaders 换成请求头）。回复带读历史时的当前段的，
// 摘要、整理记忆带被总结的那一段的；开新的一段（空闲切段、自动压缩、手动压缩、清空）、清空改写当前段时换新的。
// 看的是 mock 模型每次 doStream 收到的请求头

type Call = MockLanguageModelV4['doStreamCalls'][number];

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };
const prompts = testPrompts('你是测试助手');
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 测试里的会话请求头：照核心服务的写法 */
const sessionHeaders: SessionHeaders = (sessionId) => ({ 'X-Session-Id': sessionId });

const start = '2026-12-16T02:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(start) });
});
const opened: Conversation[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

// ---- 模型 ----

const callTool = (toolName: string): StreamPart[] => [
  { type: 'tool-call', toolCallId: `call-${toolName}`, toolName, input: '{}' },
  finish('tool-calls'),
];

/** 一次请求：段数组原样输出，Error 则请求失败；函数按这次请求现给 */
type Attempt = StreamPart[] | Error | ((call: Call) => StreamPart[] | Error);

/** 按顺序回应每次请求（回复、摘要、整理都算）；脚本用完以后回答「好」 */
function scripted(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  const model: MockLanguageModelV4 = new MockLanguageModelV4({
    doStream: async () => {
      const scriptedNext = attempts[index++] ?? answer('好');
      const next =
        typeof scriptedNext === 'function'
          ? scriptedNext(model.doStreamCalls.at(-1)!)
          : scriptedNext;
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
  return model;
}

/** 一次请求带的 session id（请求头名称不分大小写）；没带时 undefined */
function sessionIdOf(call: Call | undefined): string | undefined {
  const entry = Object.entries(call?.headers ?? {}).find(
    ([name]) => name.toLowerCase() === 'x-session-id',
  );
  return entry?.[1];
}

const idsOf = (model: MockLanguageModelV4) => model.doStreamCalls.map(sessionIdOf);

// ---- 会话 ----

/** 一个什么都不做的工具：多步的回复、整理记忆用它 */
const note = defineTool({
  name: 'note',
  description: '记一笔',
  input: z.object({}),
  async execute() {
    return '记下了';
  },
});

function setup({
  model,
  store = createMemoryStore({ title: '读书会' }),
  headers = sessionHeaders,
  segments,
  curate = false,
  conversationId = 'c1',
}: {
  model: MockLanguageModelV4;
  store?: ConversationStore;
  /** null：不给 sessionHeaders */
  headers?: SessionHeaders | null;
  segments?: SegmentOptions;
  /** 切段时整理记忆（允许执行 note） */
  curate?: boolean;
  conversationId?: string;
}) {
  const { logger, entries } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      ...(curate ? { curateTools: ['note'] } : {}),
      ...(headers ? { sessionHeaders: headers } : {}),
      ...(segments ? { segments } : {}),
    }),
    prompts,
    store,
    fileStore: createMemoryFileStore(),
    logger,
    conversationId,
    tools: installTools([note], {}).tools,
  });
  opened.push(conversation);
  const round = async (text: string) => {
    await conversation.append({ author: alice, text });
    return readAll(conversation.reply());
  };
  const current = async () => (await store.currentSegment()).sessionId;
  const logs = (msg: string) => entries.filter((entry) => entry.msg === msg);
  return { conversation, store, entries, logs, round, current };
}

describe('回复带当前段的 session id', () => {
  it('同一次回复的多步、重试都带同一个 session id，就是读历史时的当前段的；同一段里的下一次回复也是它', async () => {
    const model = scripted(httpError(500), callTool('note'), httpError(503), answer('好了'));
    const { round, current, logs } = setup({ model });
    const id = await current();
    expect(id).toMatch(uuidV4);

    await round('帮我记一下');
    // 第 1 步失败重试一次、第 2 步失败重试一次
    expect(model.doStreamCalls).toHaveLength(4);
    expect(idsOf(model)).toEqual([id, id, id, id]);

    await round('再说一句');
    expect(idsOf(model)).toEqual([id, id, id, id, id]);
    expect(logs('reply.end').map((entry) => entry.fields.sessionId)).toEqual([id, id]);
  });

  it('不给 sessionHeaders、给出 undefined 时请求不带 session id', async () => {
    const without = scripted();
    await setup({ model: without, headers: null }).round('你好');
    const empty = scripted();
    await setup({ model: empty, headers: () => undefined }).round('你好');

    expect(idsOf(without)).toEqual([undefined]);
    expect(idsOf(empty)).toEqual([undefined]);
  });
});

describe('开新的一段换新的 session id', () => {
  it('空闲切段：摘要请求带被总结的那一段的，之后的回复带新的一段的', async () => {
    const model = scripted(answer('早'), answer('摘要一'));
    const { round, store, current, logs } = setup({ model, segments: { idleMs: 30 } });
    const first = await current();
    await round('早上好');
    advance(60_000);
    await until(async () => (await store.currentSegment()).startReason === 'idle');

    const second = await current();
    expect(second).toMatch(uuidV4);
    expect(second).not.toBe(first);
    await round('又来了');

    expect(idsOf(model)).toEqual([first, first, second]);
    expect(logs('summary.end')[0]?.fields).toMatchObject({ reason: 'idle', sessionId: first });
  });

  it('手动压缩：整理记忆、摘要请求都带被总结的那一段的，之后的回复带新的一段的；日志带上 session id', async () => {
    const model = scripted(answer('早'), callTool('note'), answer('整理完了'), answer('摘要'));
    const { conversation, round, current, logs } = setup({ model, curate: true });
    const first = await current();
    await round('早上好');

    expect((await conversation.compact({ by: bob })).result).toBe('compacted');
    const second = await current();
    expect(second).not.toBe(first);
    await round('压缩以后');

    // 回复、整理两步、摘要、回复
    expect(model.doStreamCalls).toHaveLength(5);
    expect(idsOf(model)).toEqual([first, first, first, first, second]);
    expect(logs('memory_curate.end')[0]?.fields).toMatchObject({
      reason: 'manual',
      sessionId: first,
    });
    expect(logs('summary.end')[0]?.fields).toMatchObject({ reason: 'manual', sessionId: first });
    expect(logs('reply.end').map((entry) => entry.fields.sessionId)).toEqual([first, second]);
  });

  it('清空：当前段有消息时新开的一段带新的 session id；之后什么都没说又清空（改写这一段）时也换新的', async () => {
    const model = scripted(answer('早'), answer('摘要'));
    const { conversation, round, store, current } = setup({ model });
    const first = await current();
    await round('早上好');

    expect((await conversation.clear({ by: bob })).result).toBe('cleared');
    const second = await current();
    expect(second).toMatch(uuidV4);
    expect(second).not.toBe(first);
    await round('清空以后');
    expect(idsOf(model)).toEqual([first, second]);

    // 手动压缩以后当前段只有摘要、没有消息：清空改写这一段，session id 也换掉
    expect((await conversation.compact({ by: bob })).result).toBe('compacted');
    const third = await current();
    const segments = (await store.segments()).length;
    expect((await conversation.clear({ by: bob })).result).toBe('cleared');
    expect((await store.segments()).length).toBe(segments);
    const fourth = await current();
    expect(fourth).toMatch(uuidV4);
    expect(new Set([first, second, third, fourth]).size).toBe(4);
    await round('再清空以后');
    expect(sessionIdOf(model.doStreamCalls.at(-1))).toBe(fourth);
  });
});
