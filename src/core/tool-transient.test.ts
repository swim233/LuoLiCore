import { createHash } from 'node:crypto';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { messageChars } from './context-size.js';
import {
  createConversation,
  createMemoryFileStore,
  createModel,
  createRequestRecorder,
  createSecrets,
  defineTool,
  installTools,
  openRequestLog,
  TextAndImages,
  type Conversation,
  type ConversationStore,
  type Logger,
  type Message,
  type MessageChunk,
  type NewFile,
  type ToolDefinition,
} from './index.js';
import { createTransientImages } from './tool-content.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 工具结果里只在这一次回复交给模型的部分（transient）、给界面的数据（ui），ADR-0024

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type CallOptions = MockLanguageModelV4['doStreamCalls'][number];

const alice = { id: 'u-alice', name: 'Alice' };
const prompts = testPrompts('你是测试助手');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-30T06:02:00.000Z') });
});
const opened: Array<{ close(): unknown }> = [];
afterEach(async () => {
  for (const item of opened.splice(0)) await item.close();
  vi.useRealTimers();
});

// ---- 图片 ----

const u32be = (value: number) => [
  value >>> 24,
  (value >> 16) & 0xff,
  (value >> 8) & 0xff,
  value & 0xff,
];

/** 一张 PNG 的开头：签名与 IHDR，够认出类型、够读出宽高 */
function png(width: number, height: number, seed = 0): Uint8Array {
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...u32be(13),
    ...[0x49, 0x48, 0x44, 0x52],
    ...u32be(width),
    ...u32be(height),
    ...[8, 6, 0, 0, 0, seed],
  ]);
}
const asPng = (data: Uint8Array): NewFile => ({ data, mediaType: 'image/png' });
const base64 = (data: Uint8Array) => Buffer.from(data).toString('base64');

// ---- 模型的输出 ----

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function finish(reason: 'stop' | 'tool-calls'): StreamPart {
  return { type: 'finish', finishReason: { unified: reason, raw: undefined }, usage };
}

function call(toolName: string, id = `call-${toolName}`): StreamPart[] {
  return [
    { type: 'tool-input-start', id, toolName },
    { type: 'tool-input-delta', id, delta: '{}' },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName, input: '{}' },
  ];
}

const calls = (...parts: StreamPart[][]): StreamPart[] => [...parts.flat(), finish('tool-calls')];
const answer = (text: string): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: text },
  { type: 'text-end', id: 't' },
  finish('stop'),
];
/** 输出一段之后服务端在流里发来错误事件：SDK 按 streamRetries 重新请求这一步 */
const streamError = (): StreamPart[] => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: '半' },
  { type: 'error', error: { message: '服务端过载' } },
];

const rejected = () =>
  new APICallError({
    message: 'image not supported',
    url: 'http://fake.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    isRetryable: false,
  });

/** 可重试的 429；retry-after-ms 为 0，SDK 重试时不等待 */
const overloaded = () =>
  new APICallError({
    message: 'HTTP 429',
    url: 'http://fake.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 429,
    isRetryable: true,
    responseHeaders: { 'retry-after-ms': '0' },
  });

type Attempt = StreamPart[] | Error | ((options: CallOptions) => StreamPart[] | Error);

/** 依次处理每次请求；函数可以看着请求决定怎么回。用完后回答「好」 */
function scriptedModel(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      const attempt = attempts[index++] ?? answer('好');
      const next = typeof attempt === 'function' ? attempt(options) : attempt;
      if (next instanceof Error) throw next;
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

function requestOf(model: MockLanguageModelV4, index: number): CallOptions {
  const request = model.doStreamCalls[index];
  if (!request) throw new Error(`没有第 ${index} 次请求`);
  return request;
}

/** 请求里各工具结果交给模型的内容，按 toolCallId */
function toolResultsOf(request: CallOptions): Record<string, unknown> {
  return Object.fromEntries(
    request.prompt.flatMap((message) =>
      message.role === 'tool'
        ? message.content.flatMap((part) =>
            part.type === 'tool-result' ? [[part.toolCallId, part.output]] : [],
          )
        : [],
    ),
  );
}

/** 请求里的工具结果带着这张图片的数据（按内容比） */
const hasImage = (request: CallOptions, data: Uint8Array) =>
  Object.values(toolResultsOf(request)).some(
    (output) =>
      (output as { type: string }).type === 'content' &&
      (output as { value: Array<{ type: string; data?: { data: unknown } }> }).value.some(
        (part) =>
          part.type === 'file' &&
          part.data?.data instanceof Uint8Array &&
          Buffer.from(part.data.data).equals(Buffer.from(data)),
      ),
  );

/** 不带标记的图片部件（以后的回复里的样子） */
const imagePart = (data: Uint8Array) => ({
  type: 'file',
  mediaType: 'image/png',
  data: { type: 'data', data },
});

/** 当次回复里只在这一次回复的图片：带标记，标记是 luoli-transient: 开头 */
const transientPart = (data: Uint8Array) => ({
  type: 'file',
  mediaType: 'image/png',
  data: { type: 'data', data },
  providerOptions: {
    luoli: { freshToolImage: expect.stringMatching(/^luoli-transient:[0-9a-f]{64}$/) },
  },
});

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

type LogEntry = { level: 'info' | 'warn' | 'error'; msg: string; fields: Record<string, unknown> };

function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: LogEntry['level']) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

const logsOf = (entries: LogEntry[], msg: string) => entries.filter((e) => e.msg === msg);

function toolPartsOf(message: Message | undefined) {
  return (message?.parts ?? []).flatMap((part) =>
    part.type.startsWith('tool-')
      ? [part as Extract<Message['parts'][number], { toolCallId: string }>]
      : [],
  );
}

// ---- 测试用的工具 ----

const note = '以下附上已发送的图片。';

/** 发送：常驻的文字和图片，加只在这一次回复的部分、给界面的数据 */
function sendTool({
  text = '已发送 2 个文件',
  images = [],
  transient = { text: note, images: [asPng(png(10, 10, 1)), asPng(png(20, 20, 2))] },
  ui,
  history,
}: {
  text?: string;
  images?: NewFile[];
  transient?: { text?: string; images?: NewFile[] };
  ui?: unknown;
  history?: { maxChars: number };
} = {}): ToolDefinition {
  return defineTool({
    name: 'send',
    description: '发送文件',
    input: z.object({}),
    ...(history === undefined ? {} : { history }),
    execute: async () =>
      new TextAndImages({ text, images, transient, ...(ui === undefined ? {} : { ui }) }),
  });
}

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({}),
  execute: async () => ({ value: 4 }),
});

function setup({
  model,
  definitions,
  store = createMemoryStore({ title: '读书会' }),
  ...options
}: {
  model: Parameters<typeof fixedSettings>[0]['model'];
  definitions: ToolDefinition[];
  store?: ConversationStore;
} & Omit<Parameters<typeof fixedSettings>[0], 'model'>) {
  const { logger, entries } = recordingLogger();
  const fileStore = createMemoryFileStore();
  const conversation: Conversation = createConversation({
    settings: fixedSettings({ model, ...options }),
    prompts,
    logger,
    store,
    fileStore,
    conversationId: 'c1',
    tools: installTools(definitions, {}).tools,
  });
  opened.push(conversation);
  const round = async (userText: string, abortSignal?: AbortSignal) => {
    await conversation.append({ author: alice, text: userText });
    return readAll(conversation.reply({ abortSignal }));
  };
  const lastReply = async () =>
    (await store.list()).findLast((message) => message.role === 'assistant');
  return { conversation, store, fileStore, entries, round, lastReply };
}

describe('只在这一次回复交给模型的部分', () => {
  it('第 2 步的请求里：常驻的文字和图片在前，然后是这一部分的文字，再是它的图片（带标记）', async () => {
    const kept = png(800, 600);
    const [first, second] = [png(10, 10, 1), png(20, 20, 2)];
    const model = scriptedModel(calls(call('send')), answer('发好了'));
    const { round, fileStore } = setup({
      model,
      definitions: [
        sendTool({
          images: [asPng(kept)],
          transient: { text: note, images: [asPng(first), asPng(second)] },
        }),
      ],
    });

    await round('发两张图');

    expect(toolResultsOf(requestOf(model, 1))).toEqual({
      'call-send': {
        type: 'content',
        value: [
          { type: 'text', text: '已发送 2 个文件' },
          {
            ...imagePart(kept),
            providerOptions: { luoli: { freshToolImage: `luoli-file:${fileStore.names()[0]}` } },
          },
          { type: 'text', text: note },
          transientPart(first),
          transientPart(second),
        ],
      },
    });
  });

  it('文件存储里没有写进这些图片；历史里只留描述（媒体类型、宽高、字节数），没有数据、没有地址', async () => {
    const [first, second] = [png(10, 10, 1), png(20, 20, 2)];
    const model = scriptedModel(calls(call('send')), answer('发好了'));
    const { round, fileStore, lastReply } = setup({ model, definitions: [sendTool()] });

    await round('发两张图');

    expect(fileStore.names()).toEqual([]);
    const reply = await lastReply();
    expect(toolPartsOf(reply)[0]?.output).toEqual({
      type: 'luoli-content',
      parts: [{ type: 'text', text: '已发送 2 个文件' }],
      transient: [
        { type: 'text', text: note },
        { type: 'image', mediaType: 'image/png', width: 10, height: 10, bytes: first.length },
        { type: 'image', mediaType: 'image/png', width: 20, height: 20, bytes: second.length },
      ],
    });
    const json = JSON.stringify(reply);
    expect(json).not.toContain(base64(first));
    expect(json).not.toContain('luoli-transient:');
    expect(json).not.toContain('luoli-file:');
  });

  it('同一次回复里后面几步带着同样的内容', async () => {
    const model = scriptedModel(calls(call('send')), calls(call('dice')), answer('好'));
    const { round } = setup({ model, definitions: [sendTool(), dice] });

    await round('发图，再掷个骰子');

    const second = toolResultsOf(requestOf(model, 1))['call-send'];
    const third = toolResultsOf(requestOf(model, 2))['call-send'];
    expect(third).toEqual(second);
    expect(JSON.stringify(third)).toContain(note);
  });

  it('请求阶段的重试（429）、流里出错后的重试：重发的请求里内容相同', async () => {
    const model = scriptedModel(calls(call('send')), overloaded(), streamError(), answer('好'));
    const { round, store } = setup({ model, definitions: [sendTool()] });

    const chunks = await round('发两张图');

    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(model.doStreamCalls).toHaveLength(4);
    const results = [1, 2, 3].map((index) => toolResultsOf(requestOf(model, index)));
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    expect(hasImage(requestOf(model, 3), png(20, 20, 2))).toBe(true);
    expect((await store.calls())[0]).toMatchObject({ outcome: 'completed', attempts: 4 });
  });

  it('下一次回复、摘要里整个不出现：常驻的部分照旧', async () => {
    const kept = png(800, 600);
    const model = scriptedModel(
      calls(call('send')),
      answer('发好了'),
      answer('好'),
      answer('Alice 让洛璃发了图。'),
    );
    const { round, store } = setup({
      model,
      definitions: [sendTool({ images: [asPng(kept)] })],
      segments: { idleMs: 30 },
    });

    await round('发两张图');
    await round('再说说');
    vi.setSystemTime(Date.now() + 60_000);
    await until(async () => (await store.currentSegment()).startReason === 'idle');

    const expected = {
      type: 'content',
      value: [{ type: 'text', text: '已发送 2 个文件' }, imagePart(kept)],
    };
    expect(toolResultsOf(requestOf(model, 2))['call-send']).toEqual(expected);
    expect(toolResultsOf(requestOf(model, 3))['call-send']).toEqual(expected);
    for (const index of [2, 3]) {
      const request = JSON.stringify(requestOf(model, index).prompt);
      expect(request).not.toContain(note);
      expect(hasImage(requestOf(model, index), png(10, 10, 1))).toBe(false);
    }
  });

  it('历史的截短只作用于常驻的文字；不保留（omit）时整个省略', async () => {
    const model = scriptedModel(calls(call('send')), answer('发好了'), answer('好'));
    const { round } = setup({
      model,
      definitions: [sendTool({ text: '一二三四五六七', history: { maxChars: 3 } })],
    });

    await round('发两张图');
    await round('再说说');

    expect(toolResultsOf(requestOf(model, 2))['call-send']).toEqual({
      type: 'content',
      value: [{ type: 'text', text: '一二三…（已截短，原文 7 字符）' }],
    });
  });

  it('工具调用表与 tool.end 的结果长度只算常驻的文字；tool.end 另记这一部分的图片张数', async () => {
    const model = scriptedModel(calls(call('send')), answer('好'));
    const { round, store, entries } = setup({
      model,
      definitions: [sendTool({ text: '五个字符啊' })],
    });

    await round('发两张图');

    expect((await store.toolCalls()).map((row) => row.outputChars)).toEqual([5]);
    expect(logsOf(entries, 'tool.end')[0]!.fields).toMatchObject({
      outcome: 'completed',
      resultLength: 5,
      images: 0,
      transientImages: 2,
    });
  });

  it('不是能交给模型的图片：换成「[图片无法读取]」，记一条 warn（只有类型），调用照常完成', async () => {
    const good = png(10, 10, 1);
    const model = scriptedModel(calls(call('send')), answer('好'));
    const { round, entries, lastReply } = setup({
      model,
      definitions: [
        sendTool({
          transient: {
            text: note,
            images: [
              { data: new TextEncoder().encode('%PDF-1.7'), mediaType: 'application/pdf' },
              { data: new TextEncoder().encode('不是图片'), mediaType: 'image/png' },
              asPng(good),
            ],
          },
        }),
      ],
    });

    await round('发图');

    expect(toolResultsOf(requestOf(model, 1))['call-send']).toEqual({
      type: 'content',
      value: [
        { type: 'text', text: '已发送 2 个文件' },
        { type: 'text', text: note },
        { type: 'text', text: '[图片无法读取]' },
        { type: 'text', text: '[图片无法读取]' },
        transientPart(good),
      ],
    });
    expect(
      logsOf(entries, 'tool.transient_image_invalid').map(({ level, fields }) => [
        level,
        fields.mediaType,
      ]),
    ).toEqual([
      ['warn', 'application/pdf'],
      ['warn', 'image/png'],
    ]);
    expect(toolPartsOf(await lastReply())[0]).toMatchObject({ state: 'output-available' });
  });

  it('被中止：写入的工具结果带着描述，下一次回复里没有这一部分', async () => {
    const controller = new AbortController();
    // 第 1 次请求调工具，第 2 次挂起直到被中止，之后回答「好」
    let requests = 0;
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        requests++;
        if (requests === 2) {
          setTimeout(() => controller.abort(), 10);
          return {
            stream: new ReadableStream<StreamPart>({
              start(stream) {
                stream.enqueue({ type: 'stream-start', warnings: [] });
                options.abortSignal?.addEventListener(
                  'abort',
                  () => stream.error(new DOMException('aborted', 'AbortError')),
                  { once: true },
                );
              },
            }),
          };
        }
        const chunks = requests === 1 ? calls(call('send')) : answer('好');
        return { stream: simulateReadableStream({ chunks }) };
      },
    });
    const { round, lastReply } = setup({ model, definitions: [sendTool()] });

    await round('发两张图', controller.signal);
    const aborted = await lastReply();
    expect(aborted?.metadata).toMatchObject({ aborted: true });
    expect(toolPartsOf(aborted)[0]?.output).toMatchObject({
      transient: [{ type: 'text', text: note }, { type: 'image' }, { type: 'image' }],
    });

    await round('继续');
    expect(toolResultsOf(requestOf(model, 2))['call-send']).toEqual({
      type: 'content',
      value: [{ type: 'text', text: '已发送 2 个文件' }],
    });
  });
});

describe('拒收后换成占位重试', () => {
  const placeholder = { type: 'text', text: '[图片无法读取]' };

  it('第 2 步带着这一部分的图片被拒收：换成占位重试；常驻的图片一起换，只有常驻的记进 unreadableFiles', async () => {
    const kept = png(800, 600);
    const model = scriptedModel(calls(call('send')), rejected(), answer('看不清'), answer('好'));
    const { round, entries, lastReply, fileStore } = setup({
      model,
      definitions: [sendTool({ images: [asPng(kept)] })],
    });

    const chunks = await round('发两张图');

    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(toolResultsOf(requestOf(model, 2))['call-send']).toEqual({
      type: 'content',
      value: [
        { type: 'text', text: '已发送 2 个文件' },
        placeholder,
        { type: 'text', text: note },
        placeholder,
        placeholder,
      ],
    });
    const keptUrl = `luoli-file:${fileStore.names()[0]}`;
    const [fallback] = logsOf(entries, 'reply.tool_image_fallback');
    expect(fallback!.fields.replaced).toBe(3);
    expect((await lastReply())?.metadata?.unreadableFiles).toEqual([keptUrl]);

    await round('再说说');
    expect(toolResultsOf(requestOf(model, 3))['call-send']).toEqual({
      type: 'content',
      value: [{ type: 'text', text: '已发送 2 个文件' }, placeholder],
    });
  });

  it('只有这一部分的图片被拒收：重试成功，助手消息不记 unreadableFiles', async () => {
    const model = scriptedModel(calls(call('send')), rejected(), answer('看不清'));
    const { round, lastReply } = setup({ model, definitions: [sendTool()] });

    const chunks = await round('发两张图');

    expect(chunks.some((chunk) => chunk.type === 'error')).toBe(false);
    expect(toolResultsOf(requestOf(model, 2))['call-send']).toEqual({
      type: 'content',
      value: [
        { type: 'text', text: '已发送 2 个文件' },
        { type: 'text', text: note },
        placeholder,
        placeholder,
      ],
    });
    expect((await lastReply())?.metadata).not.toHaveProperty('unreadableFiles');
  });
});

describe('给界面的数据', () => {
  const ui = { files: [{ kind: 'image', name: 'cat.jpg', bytes: 1234 }], failed: ['UI-MARK'] };

  it('存进历史、出现在回复流里工具结果的那一段；不在任何一次发给模型的请求里，不算结果长度', async () => {
    const model = scriptedModel(calls(call('send')), answer('好'), answer('好'), answer('摘要'));
    const { round, store } = setup({
      model,
      definitions: [sendTool({ text: '已发送', transient: {}, ui })],
      segments: { idleMs: 30 },
    });

    const chunks = await round('发图');
    await round('再说说');
    vi.setSystemTime(Date.now() + 60_000);
    await until(async () => (await store.currentSegment()).startReason === 'idle');

    expect(toolPartsOf((await store.list())[1])[0]?.output).toEqual({
      type: 'luoli-content',
      parts: [{ type: 'text', text: '已发送' }],
      ui,
    });
    const output = chunks.find((chunk) => chunk.type === 'tool-output-available');
    expect(output).toMatchObject({ toolCallId: 'call-send', output: { ui } });
    expect(model.doStreamCalls).toHaveLength(4);
    for (const request of model.doStreamCalls) {
      expect(JSON.stringify(request.prompt)).not.toContain('UI-MARK');
    }
    expect((await store.toolCalls()).map((row) => row.outputChars)).toEqual([3]);
  });

  it('经过一遍 JSON：存下的是转出来的值（undefined 的字段去掉，Date 变成字符串）', async () => {
    const model = scriptedModel(calls(call('send')), answer('好'));
    const { round, lastReply } = setup({
      model,
      definitions: [
        sendTool({
          text: '已发送',
          transient: {},
          ui: { at: new Date('2026-10-30T06:02:00.000Z'), missing: undefined, n: 1 },
        }),
      ],
    });

    await round('发图');

    expect(toolPartsOf(await lastReply())[0]?.output).toMatchObject({
      ui: { at: '2026-10-30T06:02:00.000Z', n: 1 },
    });
    expect((toolPartsOf(await lastReply())[0]?.output as { ui: object }).ui).not.toHaveProperty(
      'missing',
    );
  });

  it('转不了 JSON：这次调用失败，模型看到说明；常驻的图片没有存', async () => {
    const model = scriptedModel(calls(call('send')), answer('好'));
    const { round, lastReply, fileStore, entries } = setup({
      model,
      definitions: [sendTool({ images: [asPng(png(8, 8))], ui: { size: 10n } })],
    });

    await round('发图');

    const [part] = toolPartsOf(await lastReply());
    expect(part).toMatchObject({ state: 'output-error' });
    expect((part as { errorText: string }).errorText).toMatch(/^工具的结果无法转成 JSON：/);
    expect(fileStore.names()).toEqual([]);
    expect(logsOf(entries, 'tool.end')[0]!.fields).toMatchObject({ outcome: 'failed' });
  });

  it('工具调用出错时没有这份数据', async () => {
    const model = scriptedModel(calls(call('broken')), answer('好'));
    const { round, lastReply } = setup({
      model,
      definitions: [
        defineTool({
          name: 'broken',
          description: '总是出错',
          input: z.object({}),
          execute: async () => {
            throw new Error('坏了');
          },
        }),
      ],
    });

    await round('试试');

    const [part] = toolPartsOf(await lastReply());
    expect(part).toMatchObject({ state: 'output-error', errorText: 'Error: 坏了' });
    expect((part as { output?: unknown }).output).toBeUndefined();
  });
});

describe('发出的请求（openai-compatible）', () => {
  /** 第一次回一个 send 的调用，之后回「好」；记下每次请求的正文 */
  function fakeServer() {
    const bodies: string[] = [];
    const chunk = (delta: object, finishReason: string | null) => ({
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'm',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(String(init?.body));
      const events =
        bodies.length % 2 === 1
          ? [
              chunk(
                {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-send',
                      type: 'function',
                      function: { name: 'send', arguments: '{}' },
                    },
                  ],
                },
                null,
              ),
              chunk({}, 'tool_calls'),
            ]
          : [chunk({ role: 'assistant', content: '好' }, null), chunk({}, 'stop')];
      const body = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`;
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    };
    return { fetch, bodies };
  }

  it('这一部分的文字和图片接在常驻的后面：文字、image_url 部件', async () => {
    const [first, second] = [png(10, 10, 1), png(20, 20, 2)];
    const server = fakeServer();
    const { round } = setup({
      model: createModel({ baseURL: 'http://fake.test/v1', modelId: 'm', fetch: server.fetch }),
      definitions: [sendTool({ transient: { text: note, images: [asPng(first), asPng(second)] } })],
    });

    await round('发两张图');

    const tool = (
      JSON.parse(server.bodies[1]!) as { messages: Array<{ role: string }> }
    ).messages.find((message) => message.role === 'tool');
    expect(tool).toEqual({
      role: 'tool',
      tool_call_id: 'call-send',
      content: [
        { type: 'text', text: '已发送 2 个文件' },
        { type: 'text', text: note },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64(first)}` } },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64(second)}` } },
      ],
    });
  });

  it('带不带给界面的数据，发出的请求逐字节相同', async () => {
    const bodiesOf = async (ui: unknown) => {
      const server = fakeServer();
      const { round } = setup({
        model: createModel({ baseURL: 'http://fake.test/v1', modelId: 'm', fetch: server.fetch }),
        definitions: [
          sendTool({ images: [asPng(png(8, 8))], transient: {}, ...(ui ? { ui } : {}) }),
        ],
      });
      await round('发图');
      await round('再说说');
      return server.bodies;
    };

    const without = await bodiesOf(undefined);
    const withUi = await bodiesOf({ files: ['UI-MARK'] });

    expect(withUi).toEqual(without);
    expect(withUi.join('')).not.toContain('UI-MARK');
  });
});

describe('请求记录', () => {
  it('这一部分的图片换成不含数据的标记（媒体类型；字节数），导出时也拼不回；常驻的图片照旧是地址', async () => {
    const kept = png(800, 600);
    const [first, second] = [png(10, 10, 1), png(20, 20, 2)];
    const fileStore = createMemoryFileStore();
    const requestLog = openRequestLog({ path: ':memory:', fileStore, retentionDays: 0 });
    opened.push(requestLog);
    const { logger } = recordingLogger();
    const chunk = (delta: object, finishReason: string | null) => ({
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'm',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });
    let requests = 0;
    const fetch = async () => {
      requests++;
      const events =
        requests === 1
          ? [
              chunk(
                {
                  role: 'assistant',
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call-send',
                      type: 'function',
                      function: { name: 'send', arguments: '{}' },
                    },
                  ],
                },
                null,
              ),
              chunk({}, 'tool_calls'),
            ]
          : [chunk({ role: 'assistant', content: '好' }, null), chunk({}, 'stop')];
      return new Response(
        `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`,
        { headers: { 'content-type': 'text/event-stream' } },
      );
    };
    const recorder = createRequestRecorder({
      log: requestLog,
      logger,
      secrets: createSecrets([]),
      fetch,
    });
    const conversation = createConversation({
      settings: fixedSettings({
        model: createModel({ baseURL: 'http://fake.test/v1', modelId: 'm', fetch: recorder.fetch }),
      }),
      prompts,
      store: createMemoryStore(),
      fileStore,
      logger,
      conversationId: 'c1',
      tools: installTools(
        [
          sendTool({
            images: [asPng(kept)],
            transient: { text: note, images: [asPng(first), asPng(second)] },
          }),
        ],
        {},
      ).tools,
    });
    opened.push(conversation);

    await conversation.append({ author: alice, text: '发两张图' });
    await readAll(conversation.reply());
    await recorder.flush();

    const keptUrl = `luoli-file:${fileStore.names()[0]}`;
    for (const embedImages of [false, true]) {
      const records = await requestLog.list({}, { embedImages });
      const body = JSON.stringify(records[1]!.body);
      expect(body).not.toContain(base64(first));
      expect(body).not.toContain(base64(second));
      expect(body).toContain(`"luoli-unsaved:image/png;${first.length}"`);
      expect(body).toContain(`"luoli-unsaved:image/png;${second.length}"`);
      expect(body).toContain(embedImages ? base64(kept) : `"${keptUrl}"`);
      expect(records[1]!.missingImages).toBeUndefined();
    }
  });
});

describe('请求记录：原样存的请求体', () => {
  it('不是紧凑的 JSON 时整串原样存，这一部分的图片同样换成标记（斜杠被转义的写法也认），别的图片不动', async () => {
    const requestLog = openRequestLog({
      path: ':memory:',
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    opened.push(requestLog);
    const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    const first = png(10, 10, 1);
    // base64 里有斜杠：0xff 0xff 0xff 编成「////」
    const second = Uint8Array.from([...png(20, 20, 2), 0xff, 0xff, 0xff]);
    const other = png(30, 30, 3);
    const url = (data: Uint8Array) => `data:image/png;base64,${base64(data)}`;
    const escaped = (data: Uint8Array) => url(data).replaceAll('/', '\\/');
    expect(base64(second)).toContain('/');
    // 多了空格（JSON.stringify 的缩进），不是紧凑的 JSON
    const body = JSON.stringify(
      {
        messages: [
          { role: 'tool', content: [{ type: 'image_url', image_url: { url: url(first) } }] },
          { role: 'tool', content: [{ type: 'image_url', image_url: { url: 'ESCAPED' } }] },
          { role: 'user', content: [{ type: 'image_url', image_url: { url: url(other) } }] },
        ],
      },
      null,
      2,
    ).replace('ESCAPED', escaped(second));

    await requestLog.record({
      conversationId: 'c1',
      purpose: 'reply',
      replyId: 'r1',
      step: 1,
      attempt: 1,
      startedAt: '2026-10-30T06:02:00.000Z',
      durationMs: 1,
      outcome: 'completed',
      body,
      response: { status: 200 },
      unsavedImages: new Set([sha256(first), sha256(second)]),
    });
    const [record] = await requestLog.list({}, { embedImages: true });

    expect(typeof record!.body).toBe('string');
    const stored = record!.body as string;
    expect(stored).toContain(`"luoli-unsaved:image/png;${first.length}"`);
    expect(stored).toContain(`"luoli-unsaved:image/png;${second.length}"`);
    expect(stored).not.toContain(base64(first));
    expect(stored).not.toContain(escaped(second).slice('data:image'.length));
    expect(stored).toContain(url(other));
  });

  it('请求体里有一张 12 MB 的图（斜杠转义和不转义各一次）：记录照样写得进，这一部分的图片换成标记，那张大图原样在', async () => {
    const requestLog = openRequestLog({
      path: ':memory:',
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    opened.push(requestLog);
    const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
    const small = png(10, 10, 1);
    // 每个字节值轮着来：base64 里有很多斜杠
    const big = Uint8Array.from({ length: 12 * 1024 * 1024 }, (_, index) => index % 256);
    const url = (data: Uint8Array) => `data:image/png;base64,${base64(data)}`;
    const variants = [url(big), url(big).replaceAll('/', '\\/')];
    expect(variants[1]).toContain('\\/');

    for (const [index, bigUrl] of variants.entries()) {
      const body = JSON.stringify(
        {
          messages: [
            { role: 'tool', content: [{ type: 'image_url', image_url: { url: url(small) } }] },
            { role: 'user', content: [{ type: 'image_url', image_url: { url: 'BIG' } }] },
          ],
        },
        null,
        2,
      ).replace('BIG', bigUrl);
      await requestLog.record({
        conversationId: 'c1',
        purpose: 'reply',
        replyId: `r${index}`,
        step: 1,
        attempt: 1,
        startedAt: `2026-10-30T06:0${index}:00.000Z`,
        durationMs: 1,
        outcome: 'completed',
        body,
        response: { status: 200 },
        unsavedImages: new Set([sha256(small)]),
      });
    }
    const records = await requestLog.list({}, { embedImages: true });

    expect(records).toHaveLength(2);
    for (const [index, bigUrl] of variants.entries()) {
      const stored = records.find((record) => record.replyId === `r${index}`)!.body as string;
      expect(typeof stored).toBe('string');
      expect(stored).toContain(`"luoli-unsaved:image/png;${small.length}"`);
      expect(stored).not.toContain(base64(small));
      expect(stored).toContain(`"${bigUrl}"`);
    }
  });
});

describe('图片数据的去留', () => {
  it('release 以后取不到数据；内容的 SHA-256 照旧记着', () => {
    const images = createTransientImages();
    images.put('call-1', [asPng(png(1, 1))]);

    expect(images.get('call-1')).toHaveLength(1);
    expect(images.digests.size).toBe(1);
    images.release();
    expect(images.get('call-1')).toBeUndefined();
    expect(images.digests.size).toBe(1);
  });
});

describe('上下文大小的估算', () => {
  const message = (output: unknown): Message => ({
    id: 'a',
    role: 'assistant',
    parts: [
      {
        type: 'tool-send',
        toolCallId: 'c',
        state: 'output-available',
        input: {},
        output,
      } as Message['parts'][number],
    ],
  });

  it('没经过呈现的结果：这一部分的文字也数；给界面的数据不数', () => {
    const plain = { type: 'luoli-content', parts: [{ type: 'text', text: '已发送' }] };

    const base = messageChars(message(plain));
    expect(messageChars(message({ ...plain, transient: [{ type: 'text', text: '附上' }] }))).toBe(
      base + 2,
    );
    expect(messageChars(message({ ...plain, ui: { name: '很长很长的名字' } }))).toBe(base);
  });
});

/** 用真实时间轮询，直到 check 成立 */
async function until(check: () => Promise<boolean>, timeoutMs = 2000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
