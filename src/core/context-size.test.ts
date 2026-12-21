import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { estimateTokens, messageChars, requestChars } from './context-size.js';
import {
  createConversation,
  createMemoryStorage,
  defineTool,
  installTools,
  type ClearOutcome,
  type CompactOutcome,
  type Conversation,
  type ConversationStore,
  type InstalledTool,
  type Logger,
  type Message,
  type MessageChunk,
  type ReplyFormatSource,
  type SegmentOptions,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import { fixedSettings } from './test-kit.js';

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
});

// ---- 模型的输出 ----

/** 用量：input、output 为 null 时是服务端没报；reasoning 是输出里思考的部分（不给时没报） */
function usage(input: number | null, output: number | null = 1, reasoning?: number) {
  const reported = (value: number | null) => value ?? undefined;
  return {
    inputTokens: {
      total: reported(input),
      noCache: reported(input),
      cacheRead: undefined,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: reported(output),
      text: output === null ? undefined : output - (reasoning ?? 0),
      reasoning,
    },
  };
}

/**
 * 这一步用文字回答；input、output 是这一步的用量（null 是没报，output 默认 1），reasoning 是输出里思考的
 * token（不给时没报）
 */
function answer(
  text: string,
  input: number | null,
  output?: number | null,
  reasoning?: number,
): StreamPart[] {
  return [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: usage(input, output, reasoning),
    },
  ];
}

/** 这一步调用一个工具（默认 dice），input 是这一步的输入 token */
function calls(input: number, toolName = 'dice', args: unknown = { sides: 6 }): StreamPart[] {
  const json = JSON.stringify(args);
  return [
    { type: 'tool-input-start', id: 'c1', toolName },
    { type: 'tool-input-delta', id: 'c1', delta: json },
    { type: 'tool-input-end', id: 'c1' },
    { type: 'tool-call', toolCallId: 'c1', toolName, input: json },
    {
      type: 'finish',
      finishReason: { unified: 'tool-calls', raw: undefined },
      usage: usage(input),
    },
  ];
}
const rolls = (input: number) => calls(input);

/**
 * 模型的一次调用：一串段；Error 是请求失败；hang 是输出这些段以后一直等着（中止时像 fetch 一样出错）
 */
type Call = StreamPart[] | Error | { hang: StreamPart[] };

function scripted(...calls: Call[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const call = calls[index++];
      if (call === undefined) throw new Error('mock 模型没有更多脚本');
      if (call instanceof Error) throw call;
      if (Array.isArray(call)) return { stream: simulateReadableStream({ chunks: call }) };
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const part of call.hang) controller.enqueue(part);
            abortSignal?.addEventListener(
              'abort',
              () => controller.error(new DOMException('aborted', 'AbortError')),
              { once: true },
            );
          },
        }),
      };
    },
  });
}

function unauthorized(): APICallError {
  return new APICallError({
    message: 'Unauthorized',
    url: 'https://example.invalid/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 401,
    isRetryable: false,
  });
}

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({ sides: z.number() }),
  execute: async () => 4,
});

/** 查资料：结果是 size 个「资料」 */
const lookup = (size: number) =>
  defineTool({
    name: 'lookup',
    description: '查资料',
    input: z.object({ topic: z.string() }),
    execute: async () => '资料'.repeat(size),
  });

/** 说明很长的工具：工具定义占的字数多 */
const verbose = defineTool({
  name: 'verbose',
  description: '很长的说明'.repeat(400),
  input: z.object({ text: z.string() }),
  execute: async () => 'ok',
});

async function readAll(stream: ReadableStream<MessageChunk>): Promise<MessageChunk[]> {
  const chunks: MessageChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

async function setup({
  calls,
  tools = [],
  segments,
  memories = [],
  replyFormat,
}: {
  calls: Call[];
  tools?: InstalledTool[];
  segments?: SegmentOptions;
  /** 这个会话的记忆（内容） */
  memories?: string[];
  replyFormat?: ReplyFormatSource;
}) {
  const storage = createMemoryStorage();
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  for (const content of memories) {
    await storage.addMemory({ conversationId, content, by: 'assistant' });
  }
  const store = await storage.openConversation(conversationId);
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) =>
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  const logger: Logger = { info: record('info'), warn: record('warn'), error: record('error') };
  const model = scripted(...calls);
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      maxRetries: 0,
      ...(segments === undefined ? {} : { segments }),
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    logger,
    conversationId,
    tools,
    ...(replyFormat === undefined ? {} : { replyFormat }),
  });
  opened.push(conversation);
  const say = (text: string) => conversation.append({ author: alice, text });
  const round = async (text: string, options?: Parameters<Conversation['reply']>[0]) => {
    await say(text);
    return readAll(conversation.reply(options));
  };
  return { conversation, store, entries, model, say, round };
}

/** 历史里的助手消息的 metadata */
async function assistantMetadata(store: ConversationStore) {
  return (await store.list())
    .filter((message) => message.role === 'assistant')
    .map((message) => message.metadata);
}

/** 一条带 contextTokens 的助手消息（模拟别处直接写进存储的） */
function assistantMessage(text: string, contextTokens: number): Message {
  return {
    id: `a-${contextTokens}`,
    role: 'assistant',
    metadata: { createdAt: new Date().toISOString(), contextTokens },
    parts: [{ type: 'text', text }],
  };
}

/** 一段长一点的话：之前的上下文明显比摘要长 */
const long = (seed: string) => `${seed}：${'这一章讲的是很长的故事。'.repeat(80)}`;

function compacted(outcome: CompactOutcome) {
  if (outcome.result !== 'compacted') throw new Error(`结果是 ${outcome.result}`);
  return outcome;
}

function cleared(outcome: ClearOutcome) {
  if (outcome.result !== 'cleared') throw new Error(`结果是 ${outcome.result}`);
  return outcome;
}

describe('估算的纯函数', () => {
  const at = '2026-11-20T01:00:00.000Z';
  const user = (text: string): Message => ({
    id: 'u',
    role: 'user',
    metadata: { createdAt: at },
    parts: [{ type: 'text', text }],
  });
  const assistant = (parts: Message['parts']): Message => ({
    id: 'a',
    role: 'assistant',
    metadata: { createdAt: at },
    parts,
  });

  it('请求的字数：system、消息的正文、末尾那几段、工具定义（名字、说明、参数的 JSON Schema）', () => {
    const history = [user('你好'), assistant([{ type: 'text', text: '在' }])];
    const tools = [{ name: 'dice', description: '掷骰子', inputSchema: { type: 'object' } }];
    expect(requestChars({ system: '人设', history, tail: [], tools: [] })).toBe(2 + 2 + 1);
    expect(requestChars({ system: '人设', history, tail: ['记忆一', '记'], tools })).toBe(
      2 + 2 + 1 + 3 + 1 + 4 + 3 + JSON.stringify({ type: 'object' }).length,
    );
  });

  it('消息的正文：文字、思考、工具调用的参数（JSON）、工具的结果（文字原样，别的是值的 JSON）、出错的说明', () => {
    const tool = (rest: object) =>
      ({ type: 'tool-dice', toolCallId: 'c1', input: { sides: 6 }, ...rest }) as never;
    const input = JSON.stringify({ sides: 6 }).length;
    expect(
      messageChars(
        assistant([
          { type: 'step-start' },
          { type: 'reasoning', text: '想一想', state: 'done' },
          { type: 'text', text: '掷一下', state: 'done' },
          tool({ state: 'output-available', output: '四点' }),
        ]),
      ),
    ).toBe(3 + 3 + input + 2);
    expect(
      messageChars(assistant([tool({ state: 'output-available', output: { points: 4 } })])),
    ).toBe(input + JSON.stringify({ points: 4 }).length);
    expect(messageChars(assistant([tool({ state: 'output-error', errorText: '掷不了' })]))).toBe(
      input + 3,
    );
  });

  it('只数正文：同样的文字，结构多一层（拆成几段、几条消息、多出 step-start）不改变字数', () => {
    const one = requestChars({
      system: '',
      history: [user('第一句第二句')],
      tail: [],
      tools: [],
    });
    const split = requestChars({
      system: '',
      history: [
        assistant([
          { type: 'step-start' },
          { type: 'text', text: '第一句' },
          { type: 'step-start' },
          { type: 'text', text: '第二句' },
        ]),
      ],
      tail: [],
      tools: [],
    });
    const two = requestChars({
      system: '',
      history: [user('第一句'), user('第二句')],
      tail: [],
      tools: [],
    });
    expect(split).toBe(one);
    expect(two).toBe(one);
  });

  it('图片、文件不算字数：用户发的图、工具结果里的图，大小都不影响', () => {
    const withImage = (url: string): Message[] => [
      {
        ...user('看图'),
        parts: [
          { type: 'text', text: '看图' },
          { type: 'file', mediaType: 'image/png', url },
        ],
      },
      assistant([
        {
          type: 'tool-fetch',
          toolCallId: 'c1',
          state: 'output-available',
          input: {},
          output: {
            type: 'luoli-content',
            parts: [
              { type: 'text', text: '网页' },
              { type: 'image', url, mediaType: 'image/png', width: 8, height: 8, bytes: 4 },
            ],
          },
        } as never,
      ]),
    ];
    const big = requestChars({
      system: '',
      history: withImage(`data:image/png;base64,${'A'.repeat(100_000)}`),
      tail: [],
      tools: [],
    });
    const ref = requestChars({
      system: '',
      history: withImage('luoli-file:abc'),
      tail: [],
      tools: [],
    });
    expect(big).toBe(ref);
    expect(big).toBe(2 + JSON.stringify({}).length + 2);
  });

  it('按字数比例估算、四舍五入；之前的字数是 0 时算不出', () => {
    expect(
      estimateTokens({ beforeTokens: 182_000, beforeChars: 400_000, afterChars: 20_000 }),
    ).toBe(9100);
    expect(estimateTokens({ beforeTokens: 10, beforeChars: 3, afterChars: 1 })).toBe(3);
    expect(estimateTokens({ beforeTokens: 10, beforeChars: 3, afterChars: 2 })).toBe(7);
    expect(estimateTokens({ beforeTokens: 1, beforeChars: 2, afterChars: 1 })).toBe(1);
    expect(estimateTokens({ beforeTokens: 0, beforeChars: 5, afterChars: 3 })).toBe(0);
    expect(estimateTokens({ beforeTokens: 100, beforeChars: 0, afterChars: 3 })).toBeUndefined();
  });
});

describe('助手消息的 contextTokens', () => {
  it('正常完成的回复写 contextTokens，值是最后一步的输入；多步时取最后一步', async () => {
    const { store, round } = await setup({
      calls: [answer('好', 80), rolls(100), answer('掷出了 4', 250)],
      tools: installTools([dice], {}).tools,
    });
    await round('在吗');
    await round('掷个骰子');

    expect((await assistantMetadata(store)).map((metadata) => metadata?.contextTokens)).toEqual([
      80, 250,
    ]);
  });

  it('正常结束、没有文字但执行过工具的回复（照样写入历史）同样写', async () => {
    const { store, round } = await setup({
      calls: [rolls(100), answer('', 120)],
      tools: installTools([dice], {}).tools,
    });
    await round('掷个骰子');

    expect((await assistantMetadata(store))[0]).toMatchObject({ contextTokens: 120 });
  });

  it('服务端没报输入时不写', async () => {
    const { store, round } = await setup({ calls: [answer('好', null)] });
    await round('在吗');

    const [metadata] = await assistantMetadata(store);
    expect(metadata).toBeDefined();
    expect(metadata).not.toHaveProperty('contextTokens');
  });

  it('出错、中止的回复不写（已完成的那一步报了输入也不写）；丢掉的回复不写入历史', async () => {
    const abort = new AbortController();
    const { store, round } = await setup({
      calls: [
        rolls(100),
        unauthorized(),
        rolls(200),
        {
          hang: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '半截' },
          ],
        },
        answer('[不回复]', 300),
      ],
      tools: installTools([dice], {}).tools,
    });
    await round('掷个骰子');
    const aborting = round('再掷一次', { abortSignal: abort.signal });
    // 第二步开始输出以后再中止
    await new Promise((resolve) => setTimeout(resolve, 50));
    abort.abort();
    await aborting;
    await round('不用回', { discard: () => true });

    const metadata = await assistantMetadata(store);
    expect(metadata).toHaveLength(2);
    expect(metadata[0]).toMatchObject({ failed: true });
    expect(metadata[1]).toMatchObject({ aborted: true });
    for (const item of metadata) expect(item).not.toHaveProperty('contextTokens');
  });
});

describe('手动压缩的结果', () => {
  it('compacted 带条数（人说的、助手回的、事件都算）、摘要的 token、压缩前（最近一条回复的 contextTokens）、压缩后、阈值', async () => {
    const { conversation, round } = await setup({
      calls: [answer('答1', 700), answer('答2', 900), answer('读书会的摘要', 5000, 321)],
      segments: { compressTokens: 120_000 },
    });
    await round(long('第1句'));
    await round(long('第2句'));
    await conversation.append({ event: { type: 'task', taskId: 1 }, text: '任务触发：提醒' });
    await conversation.append({ author: alice, text: long('第3句') });

    const outcome = compacted(await conversation.compact({ by: bob }));

    // 压缩前不是摘要请求报的输入（5000），是最近一条回复最后一步的输入
    expect(outcome).toEqual({
      result: 'compacted',
      messages: 6,
      summaryTokens: 321,
      context: { before: 900, after: expect.any(Number) },
      threshold: 120_000,
    });
    // 新的一段只有 system（带着短的摘要），比整段原文短得多
    expect(outcome.context!.after).toBeGreaterThan(0);
    expect(outcome.context!.after).toBeLessThan(900);
  });

  it('摘要的 token：服务端报了思考时减去思考', async () => {
    const { conversation, round } = await setup({
      calls: [answer('答1', 900), answer('读书会的摘要', 5000, 500, 120)],
    });
    await round('第1句');

    expect(compacted(await conversation.compact({ by: bob })).summaryTokens).toBe(380);
  });

  it('段里没有带 contextTokens 的助手消息：不给前后（不退回摘要请求的输入），条数、阈值照给；没报输出：没有摘要的 token', async () => {
    const noContext = await setup({ calls: [answer('答1', null), answer('摘要', 5000, 40)] });
    await noContext.round('第1句');
    expect(await noContext.conversation.compact({ by: bob })).toEqual({
      result: 'compacted',
      messages: 2,
      summaryTokens: 40,
      threshold: 300_000,
    });

    const noOutput = await setup({ calls: [answer('答1', 900), answer('摘要', 700, null)] });
    await noOutput.round('第1句');
    const outcome = compacted(await noOutput.conversation.compact({ by: bob }));
    expect(outcome).not.toHaveProperty('summaryTokens');
    expect(outcome.context?.before).toBe(900);
  });

  it('界线之后写入的助手消息不算：压缩前取的是调用那一刻之前的', async () => {
    const { conversation, store, round } = await setup({
      calls: [answer('答1', 2000), answer('摘要', 5000, 20)],
    });
    await round(long('第1句'));

    const compacting = conversation.compact({ by: bob });
    await store.add(assistantMessage('界线之后', 99_999));
    const outcome = compacted(await compacting);

    expect(outcome.messages).toBe(2);
    expect(outcome.context?.before).toBe(2000);
  });

  it('压缩后按字数比例估算：同样的内容，压缩前翻倍，压缩后也翻倍', async () => {
    async function afterOf(before: number) {
      const { conversation, round } = await setup({
        calls: [answer('答1', before), answer('读书会的摘要', 5000, 50)],
      });
      await round(long('第1句'));
      return compacted(await conversation.compact({ by: bob })).context!.after;
    }
    const once = await afterOf(4000);
    const twice = await afterOf(8000);
    expect(Math.abs(twice - 2 * once)).toBeLessThanOrEqual(1);
  });

  it('压缩后算的是下一次回复的前缀：摘要越长越大；工具定义、请求末尾的记忆也算进去', async () => {
    async function afterOf({
      summary = '摘要',
      tools = [],
      memories = [],
    }: {
      summary?: string;
      tools?: InstalledTool[];
      memories?: string[];
    }) {
      const { conversation, round } = await setup({
        calls: [answer('答1', 6000), answer(summary, 6000, 50)],
        tools,
        memories,
      });
      await round(long('第1句'));
      return compacted(await conversation.compact({ by: bob })).context!.after;
    }
    const plain = await afterOf({});
    expect(await afterOf({ summary: '很长的摘要'.repeat(100) })).toBeGreaterThan(plain);
    expect(await afterOf({ tools: installTools([verbose], {}).tools })).toBeGreaterThan(plain);
    expect(await afterOf({ memories: ['小明喜欢科幻小说'.repeat(10)] })).toBeGreaterThan(plain);
  });

  it('最后一条回复是多步的：中间的工具结果（不截短）算进压缩前的字数，结果越长，压缩后越小', async () => {
    async function afterOf(size: number) {
      const { conversation, round } = await setup({
        calls: [
          calls(3000, 'lookup', { topic: '第三章' }),
          answer('查到了', 6000),
          answer('摘要', 1, 20),
        ],
        tools: installTools([lookup(size)], {}).tools,
      });
      await round('查一下第三章');
      return compacted(await conversation.compact({ by: bob })).context!.after;
    }
    // 结果 4000 字、40000 字：都超过历史里截短的长度（2000），循环里看到的是全文
    const short = await afterOf(2000);
    const long = await afterOf(20_000);
    expect(long).toBeLessThan(short);
    expect(long * 5).toBeLessThan(short);
  });

  it('估算出错：记一行 warn（context.estimate_failed），这次没有前后，压缩照样成功', async () => {
    let formats = 0;
    const { conversation, store, entries, round } = await setup({
      calls: [answer('答1', 900), answer('读书会的摘要', 5000, 30)],
      // 第 3 次取排版说明（回复、摘要之后，估算的时候）出错
      replyFormat: () => {
        if (++formats >= 3) throw new Error('读不到排版说明');
        return undefined;
      },
    });
    await round('第1句');

    expect(await conversation.compact({ by: bob })).toEqual({
      result: 'compacted',
      messages: 2,
      summaryTokens: 30,
      threshold: 300_000,
    });
    expect((await store.currentSegment()).priorSummary).toBe('读书会的摘要');
    expect(entries.filter((entry) => entry.msg === 'context.estimate_failed')).toEqual([
      {
        level: 'warn',
        msg: 'context.estimate_failed',
        fields: expect.objectContaining({ command: 'compact' }),
      },
    ]);
  });

  it('没有可压缩的内容、被中止：只有结果', async () => {
    const { conversation } = await setup({ calls: [] });
    expect(await conversation.compact({ by: bob })).toEqual({ result: 'nothing-to-compact' });
    expect(await conversation.compact({ by: bob, abortSignal: AbortSignal.abort() })).toEqual({
      result: 'aborted',
    });
  });
});

describe('清空的结果', () => {
  it('cleared 带条数、清空前（这一段最近一条带 contextTokens 的助手消息）、清空后、阈值', async () => {
    const { conversation, say, round } = await setup({
      calls: [answer('答1', 1000), answer('答2', 3000)],
      segments: { compressTokens: 120_000 },
    });
    await round(long('第1句'));
    await round(long('第2句'));
    await say('第3句');

    const outcome = cleared(await conversation.clear({ by: bob }));

    expect(outcome).toEqual({
      result: 'cleared',
      messages: 5,
      context: { before: 3000, after: expect.any(Number) },
      threshold: 120_000,
    });
    expect(outcome.context!.after).toBeGreaterThan(0);
    expect(outcome.context!.after).toBeLessThan(3000);
  });

  it('清空后按字数比例估算：同样的内容，清空前翻倍，清空后也翻倍', async () => {
    async function afterOf(before: number) {
      const { conversation, round } = await setup({ calls: [answer('答1', before)] });
      await round(long('第1句'));
      return cleared(await conversation.clear({ by: bob })).context!.after;
    }
    const once = await afterOf(4000);
    const twice = await afterOf(8000);
    expect(Math.abs(twice - 2 * once)).toBeLessThanOrEqual(1);
  });

  it('界线之后写入的助手消息不算：清空前取的是调用那一刻之前的', async () => {
    const { conversation, store, round } = await setup({ calls: [answer('答1', 2000)] });
    await round(long('第1句'));

    const clearing = conversation.clear({ by: bob });
    await store.add(assistantMessage('界线之后', 99_999));
    const outcome = cleared(await clearing);

    expect(outcome.messages).toBe(2);
    expect(outcome.context?.before).toBe(2000);
  });

  it('之前的段里的不算：压缩以后的一段里没有带 contextTokens 的助手消息时，不给前后', async () => {
    const { conversation, say, round } = await setup({
      calls: [answer('答1', 2000), answer('摘要', 2500, 20)],
    });
    await round(long('第1句'));
    await conversation.compact({ by: bob });
    await say('压缩之后的话');

    expect(await conversation.clear({ by: bob })).toEqual({
      result: 'cleared',
      messages: 1,
      threshold: 300_000,
    });
  });

  it('段里的助手消息没有 contextTokens（服务端没报、以前写入的）：不给前后', async () => {
    const { conversation, round } = await setup({ calls: [answer('答1', null)] });
    await round('第1句');

    expect(await conversation.clear({ by: bob })).toEqual({
      result: 'cleared',
      messages: 2,
      threshold: 300_000,
    });
  });

  it('只有摘要、没有消息的一段被改写：条数是 0，不给前后', async () => {
    const { conversation, round } = await setup({
      calls: [answer('答1', 2000), answer('摘要', 2500, 20)],
    });
    await round('第1句');
    await conversation.compact({ by: bob });

    expect(await conversation.clear({ by: bob })).toEqual({
      result: 'cleared',
      messages: 0,
      threshold: 300_000,
    });
  });

  it('最后一条回复是多步的：中间的工具结果（不截短）算进清空前的字数，结果越长，清空后越小', async () => {
    async function afterOf(size: number) {
      const { conversation, round } = await setup({
        calls: [calls(3000, 'lookup', { topic: '第三章' }), answer('查到了', 6000)],
        tools: installTools([lookup(size)], {}).tools,
      });
      await round('查一下第三章');
      return cleared(await conversation.clear({ by: bob })).context!.after;
    }
    const short = await afterOf(2000);
    const long = await afterOf(20_000);
    expect(long).toBeLessThan(short);
    expect(long * 5).toBeLessThan(short);
  });

  it('取记忆出错：记一行 context.memory_failed，记忆那一块不算，照样估算', async () => {
    const { conversation, store, entries, round } = await setup({
      calls: [answer('答1', 2000)],
      memories: ['小明喜欢科幻小说'],
    });
    await round(long('第1句'));
    store.memories = async () => {
      throw new Error('读不到记忆');
    };

    expect(cleared(await conversation.clear({ by: bob })).context?.before).toBe(2000);
    expect(entries.map((entry) => entry.msg)).toContain('context.memory_failed');
    expect(entries.map((entry) => entry.msg)).not.toContain('reply.memory_failed');
  });

  it('估算出错：记一行 warn，这次没有前后，清空照样成功', async () => {
    let formats = 0;
    const { conversation, store, entries, round } = await setup({
      calls: [answer('答1', 2000)],
      // 第 2 次取排版说明（回复之后，估算的时候）出错
      replyFormat: () => {
        if (++formats >= 2) throw new Error('读不到排版说明');
        return undefined;
      },
    });
    await round('第1句');

    expect(await conversation.clear({ by: bob })).toEqual({
      result: 'cleared',
      messages: 2,
      threshold: 300_000,
    });
    expect((await store.currentSegment()).startReason).toBe('clear');
    expect(entries.filter((entry) => entry.msg === 'context.estimate_failed')).toEqual([
      {
        level: 'warn',
        msg: 'context.estimate_failed',
        fields: expect.objectContaining({ command: 'clear' }),
      },
    ]);
  });

  it('已经是空的：只有结果', async () => {
    const { conversation } = await setup({ calls: [] });
    expect(await conversation.clear({ by: bob })).toEqual({ result: 'already-empty' });
  });
});
