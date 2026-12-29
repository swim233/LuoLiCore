import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { messageChars } from './context-size.js';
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
  type Message,
  type ReplyFormatSource,
  type SegmentOptions,
} from './index.js';
import { testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  recordingLogger,
  usage,
  finish,
  textParts,
  toolCall,
  type StreamPart,
} from './test-kit.js';

const alice = { id: 'u-alice', name: 'Alice' };
const bob = { id: 'u-bob', name: 'Bob' };

const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
});

// ---- 模型的输出 ----

/** 这一步用文字回答；input、output 是这一步的用量（output 默认 1） */
function answer(text: string, input: number, output?: number): StreamPart[] {
  return [...textParts(text), finish('stop', usage({ input, output }))];
}

/** 调用 dice 的一步，input 是这一步的输入 token */
function rolls(input: number): StreamPart[] {
  return [...toolCall('dice', { sides: 6 }, 'c1'), finish('tool-calls', usage({ input }))];
}

/** 每次调用依次输出 calls 里的一串段 */
function scripted(...calls: StreamPart[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const chunks = calls[index++];
      if (chunks === undefined) throw new Error('mock 模型没有更多脚本');
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({ sides: z.number() }),
  execute: async () => 4,
});

async function setup({
  calls,
  tools = [],
  segments,
  replyFormat,
}: {
  calls: StreamPart[][];
  tools?: InstalledTool[];
  segments?: SegmentOptions;
  replyFormat?: ReplyFormatSource;
}) {
  const storage = createMemoryStorage();
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  const store = await storage.openConversation(conversationId);
  const { logger, entries } = recordingLogger();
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
  const round = async (text: string) => {
    await say(text);
    return readAll(conversation.reply());
  };
  return { conversation, store, entries, model, say, round };
}

/** 历史里的助手消息的 metadata */
async function assistantMetadata(store: ConversationStore) {
  return (await store.list())
    .filter((message) => message.role === 'assistant')
    .map((message) => message.metadata);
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
  const assistant = (parts: Message['parts']): Message => ({
    id: 'a',
    role: 'assistant',
    metadata: { createdAt: at },
    parts,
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
});
