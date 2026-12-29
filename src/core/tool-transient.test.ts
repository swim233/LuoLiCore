import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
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
  type Message,
  type NewFile,
  type ToolDefinition,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  until,
  recordingLogger,
  logsOf,
  base64,
  toolCall,
  answer,
  httpError,
  calls,
  type StreamPart,
  type CallOptions,
} from './test-kit.js';
import { createMemoryStore } from './storage/memory.js';

// 工具结果里只在这一次回复交给模型的部分（transient）、给界面的数据（ui），ADR-0024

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

// ---- 模型的输出 ----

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
  const round = async (userText: string) => {
    await conversation.append({ author: alice, text: userText });
    return readAll(conversation.reply());
  };
  const lastReply = async () =>
    (await store.list()).findLast((message) => message.role === 'assistant');
  return { conversation, store, fileStore, entries, round, lastReply };
}

describe('只在这一次回复交给模型的部分', () => {
  it('第 2 步的请求里：常驻的文字和图片在前，然后是这一部分的文字，再是它的图片（带标记）', async () => {
    const kept = png(800, 600);
    const [first, second] = [png(10, 10, 1), png(20, 20, 2)];
    const model = scriptedModel(calls(toolCall('send')), answer('发好了'));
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
    const model = scriptedModel(calls(toolCall('send')), answer('发好了'));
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

  it('请求阶段的重试（429）、流里出错后的重试：重发的请求里内容相同', async () => {
    const model = scriptedModel(
      calls(toolCall('send')),
      httpError(429),
      streamError(),
      answer('好'),
    );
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
      calls(toolCall('send')),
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
});

describe('拒收后换成占位重试', () => {
  const placeholder = { type: 'text', text: '[图片无法读取]' };

  it('第 2 步带着这一部分的图片被拒收：换成占位重试；常驻的图片一起换，只有常驻的记进 unreadableFiles', async () => {
    const kept = png(800, 600);
    const model = scriptedModel(
      calls(toolCall('send')),
      rejected(),
      answer('看不清'),
      answer('好'),
    );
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
});

describe('给界面的数据', () => {
  const ui = { files: [{ kind: 'image', name: 'cat.jpg', bytes: 1234 }], failed: ['UI-MARK'] };

  it('存进历史、出现在回复流里工具结果的那一段；不在任何一次发给模型的请求里，不算结果长度', async () => {
    const model = scriptedModel(
      calls(toolCall('send')),
      answer('好'),
      answer('好'),
      answer('摘要'),
    );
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
});

describe('不存的文字（ADR-0041）', () => {
  /** 查一处：常驻的一句，不存的一段 */
  const secret = '第一行\n第二行';
  const look = defineTool({
    name: 'look',
    description: '查一处',
    input: z.object({}),
    execute: async () => new TextAndImages({ text: '已查询', unsaved: secret }),
  });

  it('当次回复里代替常驻的文字，每一步、重试时都一样；流里、历史里、以后的回复和摘要里只有常驻的', async () => {
    const model = scriptedModel(
      calls(toolCall('look')),
      streamError(),
      calls(toolCall('dice')),
      answer('好'),
    );
    const { round, conversation, lastReply, store } = setup({
      model,
      definitions: [look, dice],
    });
    const chunks = await round('查一下');

    for (const index of [1, 2, 3]) {
      expect(toolResultsOf(requestOf(model, index))['call-look']).toEqual({
        type: 'text',
        value: secret,
      });
    }
    expect(JSON.stringify(chunks)).not.toContain('第二行');
    expect(toolPartsOf(await lastReply())[0]?.output).toEqual({
      type: 'luoli-content',
      parts: [{ type: 'text', text: '已查询' }],
    });
    expect((await store.toolCalls())[0]).toMatchObject({ outputChars: 3 });

    await round('再说一句');
    await conversation.compact({ by: alice });
    for (const index of [4, 5]) {
      expect(toolResultsOf(requestOf(model, index))['call-look']).toEqual({
        type: 'content',
        value: [{ type: 'text', text: '已查询' }],
      });
    }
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
