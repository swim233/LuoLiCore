import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  installTools,
  openSqliteStorage,
  type Conversation,
  type ConversationStore,
  type Logger,
  type MessageChunk,
  type SegmentOptions,
  type SessionHeaders,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// session id：一段一个，发给模型的请求带上它（经创建会话时给的 sessionHeaders 换成请求头）。回复带读历史时的当前段的，
// 摘要、整理记忆带被总结的那一段的；开新的一段（空闲切段、自动压缩、手动压缩、清空）、清空改写当前段时换新的。
// 看的是 mock 模型每次 doStream 收到的请求头

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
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

function advance(ms: number): void {
  vi.setSystemTime(Date.now() + ms);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error('等待超时');
    await sleep(5);
  }
}

// ---- 模型 ----

function finish(reason: 'stop' | 'tool-calls', input = 1): StreamPart {
  return {
    type: 'finish',
    finishReason: { unified: reason, raw: undefined },
    usage: {
      inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 1, text: 1, reasoning: undefined },
    },
  };
}

const answer = (text: string, input = 1): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish('stop', input),
];

const callTool = (toolName: string): StreamPart[] => [
  { type: 'tool-call', toolCallId: `call-${toolName}`, toolName, input: '{}' },
  finish('tool-calls'),
];

function httpError(statusCode: number): APICallError {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseHeaders: { 'retry-after-ms': '0' },
  });
}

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

/** 请求里最后一条消息的文字（看是哪一种请求：回复、摘要、整理） */
function lastTextOf(call: Call | undefined): string {
  const last = call?.prompt.at(-1);
  if (!last) return '';
  return typeof last.content === 'string'
    ? last.content
    : last.content.map((part) => (part.type === 'text' ? part.text : `<${part.type}>`)).join('');
}

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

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
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  const logger: Logger = { info: record('info'), warn: record('warn'), error: record('error') };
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

  it('拒收图片后重发的那次带同一个 session id', async () => {
    const png = {
      data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
      mediaType: 'image/png',
    };
    const model = scripted(httpError(400), answer('看不清'));
    const { conversation, current, logs } = setup({ model });
    await conversation.append({ author: alice, text: '看图', files: [png] });

    await readAll(conversation.reply());

    expect(logs('reply.image_fallback')).toHaveLength(1);
    const id = await current();
    expect(idsOf(model)).toEqual([id, id]);
  });

  it('任务、监听触发的回复（先记一条事件）同样带当前段的 session id', async () => {
    const model = scripted();
    const { conversation, current } = setup({ model });
    await conversation.append({ event: { type: 'task', taskId: 7 }, text: '提醒交周报' });
    await readAll(conversation.reply());
    await conversation.append({ event: { type: 'monitor', taskId: 9 }, text: '下雨了' });
    await readAll(conversation.reply());

    const id = await current();
    expect(idsOf(model)).toEqual([id, id]);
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

  it('自动压缩：摘要请求带被总结的那一段的，压缩完以后的回复带新的一段的', async () => {
    const model = scripted(
      answer('答1', 50),
      answer('答2', 150),
      answer('压缩后的摘要'),
      answer('答3', 10),
    );
    const { round, store, current } = setup({
      model,
      segments: { compressTokens: 100, keepMessages: 1 },
    });
    const first = await current();
    await round('第1句');
    advance(60_000);
    await round('第2句');
    await until(async () => (await store.currentSegment()).startReason === 'compress');
    const second = await current();
    expect(second).not.toBe(first);
    await round('第3句');

    expect(lastTextOf(model.doStreamCalls[2])).toContain('摘要');
    expect(idsOf(model)).toEqual([first, first, first, second]);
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

describe('存在库里', () => {
  it('重新打开存储以后同一段的 session id 照旧', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
    const path = join(dir, 'luoli.db');
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const storage = openSqliteStorage(path);
    const id = await storage.createConversation({ platform: 'cli' });
    const model = scripted();
    const before = setup({ model, store: await storage.openConversation(id), conversationId: id });
    await before.round('你好');
    await before.conversation.close();
    storage.close();

    const reopened = openSqliteStorage(path);
    cleanups.push(async () => reopened.close());
    const after = setup({ model, store: await reopened.openConversation(id), conversationId: id });
    await after.round('又见面了');

    const [first, second] = idsOf(model);
    expect(first).toMatch(uuidV4);
    expect(second).toBe(first);
  });

  it('另一个进程已经切过（这个序号已有一段）：以库里的那一段为准，之后的回复带它的 session id', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luolicore-db-'));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    const other = openSqliteStorage(path);
    cleanups.push(async () => {
      storage.close();
      other.close();
      await rm(dir, { recursive: true, force: true });
    });
    const id = await storage.createConversation({ platform: 'cli' });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const model = new MockLanguageModelV4({
      doStream: async () => {
        // 第 2 次是空闲切段的摘要：等另一个进程先切完
        if (model.doStreamCalls.length === 2) await gate;
        return { stream: simulateReadableStream({ chunks: answer('好') }) };
      },
    });
    const { round, logs } = setup({
      model,
      store: await storage.openConversation(id),
      conversationId: id,
      segments: { idleMs: 30 },
    });
    await round('早上好');
    advance(60_000);
    await until(() => model.doStreamCalls.length === 2);
    const theirs = await other.openConversation(id);
    await theirs.addSegment({ startSeq: 3, startReason: 'idle', priorSummary: '另一个进程的摘要' });
    const winner = (await theirs.currentSegment()).sessionId;
    release();
    await until(() => logs('summary.duplicate').length === 1);

    await round('又来了');
    expect(sessionIdOf(model.doStreamCalls[2])).toBe(winner);
    expect(sessionIdOf(model.doStreamCalls[1])).toBe(sessionIdOf(model.doStreamCalls[0]));
    expect(winner).not.toBe(sessionIdOf(model.doStreamCalls[0]));
  });
});
