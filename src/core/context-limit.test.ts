import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  defineTool,
  installTools,
  runWorker,
  type FailureNotice,
  type MessageChunk,
  type ModelSource,
} from './index.js';
import type { FailureKind } from './failure.js';
import { createRequestMeter } from './request-size.js';
import { createMemoryStore } from './storage/memory.js';
import {
  answer,
  contentFiltered,
  finish,
  fixedSettings,
  httpError,
  logsOf,
  readAll,
  recordingLogger,
  sleep,
  toolCall,
  until,
  usage,
  type CallOptions,
  type StreamPart,
} from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 换来源时各家的上下文上限：每一步之前比，超过的跳过

const alice = { id: 'u1', name: 'Alice' };
type Reply = StreamPart[] | Error;

/** 一家来源，上限是 limit；依次照 replies 回，用完以后一直照最后一种 */
function source(id: string, limit: number | undefined, ...replies: Reply[]) {
  let count = 0;
  const model = new MockLanguageModelV4({
    modelId: `model-${id}`,
    doStream: async () => {
      const reply = replies[Math.min(count++, replies.length - 1)]!;
      if (reply instanceof Error) throw reply;
      return { stream: simulateReadableStream({ chunks: reply }) };
    },
  });
  return {
    id,
    name: `来源${id}`,
    model,
    ...(limit === undefined ? {} : { contextLimit: limit }),
  };
}
type Source = ReturnType<typeof source>;
const requests = (...sources: Source[]) => sources.map(({ model }) => model.doStreamCalls.length);

const used = (input: number | null, output: number | null) => usage({ input, output });
const says = (text: string, input: number | null, output: number | null) =>
  answer(text, used(input, output));
const callsTool = (input: number | null, output: number | null): StreamPart[] => [
  ...toolCall('look'),
  finish('tool-calls', used(input, output)),
];

function open(
  [first, ...rest]: [Source, ...Source[]],
  {
    result = '',
    description = '看一眼',
    ...options
  }: { result?: string; description?: string } & Partial<Parameters<typeof fixedSettings>[0]> = {},
) {
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const failed: Array<[string, FailureKind]> = [];
  const look = defineTool({
    name: 'look',
    description,
    input: z.object({}),
    execute: () => Promise.resolve(result),
  });
  const tools = installTools([look], {}).tools;
  const conversation = createConversation({
    settings: fixedSettings({
      model: first.model,
      sources: {
        sources: [first, ...rest] as [ModelSource, ...ModelSource[]],
        onFailed: ({ id }, kind) => failed.push([id, kind]),
      },
      maxRetries: 0,
      ...options,
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools,
  });
  const notices: FailureNotice[] = [];
  /** 说一句（minutesAgo 分钟以前发的），给出回复里的字、换来源的提示和报错 */
  const ask = async (text = '看看', minutesAgo = 0) => {
    // 回复要晚于这一段的开始
    await sleep(2);
    const createdAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    await conversation.append({ author: alice, text, createdAt });
    return outline(
      await readAll(conversation.reply({ onFailure: (notice) => notices.push(notice) })),
    );
  };
  return { conversation, store, entries, ask, failed, notices };
}
const outline = (chunks: readonly MessageChunk[]) =>
  chunks.flatMap((chunk) => {
    if (chunk.type === 'data-switch') return [chunk.data.text];
    if (chunk.type === 'text-delta') return [chunk.delta];
    if (chunk.type === 'error') return [`出错：${chunk.errorText}`];
    return [];
  });
const over = (from: string, to: string) => `上下文超过「来源${from}」的上限，已改用「来源${to}」`;

describe('多步里每一步之前重新比', () => {
  it.each([
    ['刚好等于上限', '', false],
    ['多一个字', '多', true],
    ['工具的结果很长', '长'.repeat(50_000), true],
  ])('上一步的输入加输出、再加上工具的结果，%s', async (_name, result, exceeds) => {
    const a = source('a', 1000, callsTool(900, 100), says('没换', 1, 1));
    const b = source('b', undefined, says('换了', 1, 1));
    const { ask, failed, entries } = open([a, b], { result });
    expect(await ask()).toEqual(exceeds ? [over('a', 'b'), '换了'] : ['没换']);
    expect(requests(a, b)).toEqual(exceeds ? [1, 1] : [2, 0]);
    // 跳过的不算失败
    expect(failed).toEqual([]);
    expect(logsOf(entries, 'model.switch').map(({ fields }) => fields)).toEqual(
      exceeds
        ? [
            expect.objectContaining({
              from: 'a',
              to: 'b',
              failure: 'context-limit',
              contextLimit: 1000,
              estimatedTokens: expect.any(Number),
            }),
          ]
        : [],
    );
  });

  it('换过以后不换回来；换到的那家也超过时再往后换，后面没有了就接着用它', async () => {
    const a = source('a', 1000, callsTool(1001, 0));
    const b = source('b', 2000, callsTool(10, 0), callsTool(2001, 0));
    const c = source('c', 3000, callsTool(3001, 0), says('说完了', 4000, 1));
    const { ask } = open([a, b, c]);
    expect(await ask()).toEqual([over('a', 'b'), over('b', 'c'), '说完了']);
    expect(requests(a, b, c)).toEqual([1, 2, 2]);
  });
});

describe('一次回复的开头', () => {
  it('这一段的第一次请求不知道多大，当作没超过；之后照上一次回复的实际大小加上新来的消息', async () => {
    const a = source('a', 1000, says('一', 900, 100), says('又用它', 1, 1));
    const b = source('b', undefined, says('二', 500, 10));
    const { ask } = open([a, b]);
    expect(await ask()).toEqual(['一']);
    expect(await ask()).toEqual([over('a', 'b'), '二']);
    // 这一次的实际大小在上限以内，下一次又用第一家
    expect(await ask()).toEqual(['又用它']);
    expect(requests(a, b)).toEqual([2, 1]);
  });

  it('新来的消息很长时才超过', async () => {
    const a = source('a', 1000, says('一', 500, 10));
    const b = source('b', undefined, says('二', 1, 1));
    const { ask } = open([a, b]);
    await ask();
    expect(await ask('短')).toEqual(['一']);
    expect(await ask('长'.repeat(20_000))).toEqual([over('a', 'b'), '二']);
  });

  it('工具的说明也算字数：说明很长时，新来的几百个字不算多', async () => {
    const a = source('a', 1100, says('一', 1000, 1));
    const b = source('b', undefined, says('二', 1, 1));
    const { ask } = open([a, b], { description: '说明'.repeat(10_000) });
    await ask();
    expect(await ask('长'.repeat(500))).toEqual(['一']);
  });

  it('上一次说的很长时也算进去；报了很多输出、没有说出来的不会再发，不算', async () => {
    const a = source('a', 1000, says('长'.repeat(20_000), 500, 1), says('又用它', 1, 1));
    const b = source('b', undefined, says('二', 1, 1));
    const { ask } = open([a, b]);
    await ask();
    expect(await ask()).toEqual([over('a', 'b'), '二']);

    const quiet = source('a', 1000, says('一', 500, 5000), says('又用它', 1, 1));
    const other = open([quiet, b]);
    await other.ask();
    expect(await other.ask()).toEqual(['又用它']);
  });

  it('上一次回复里工具的结果很长、超过了：这次发的是截短以后的，仍先用第一家', async () => {
    const a = source('a', 10_000, callsTool(1000, 1), says('又用它', 3000, 1));
    const b = source('b', undefined, says('二', 30_000, 1));
    const { ask } = open([a, b], { result: '网页'.repeat(20_000) });
    expect(await ask()).toEqual([over('a', 'b'), '二']);
    expect(await ask()).toEqual(['又用它']);
  });

  it('清空、自动压缩以后又不知道了：原样留下的回复报的是上一段的大小', async () => {
    const a = source('a', 1000, says('一', 2000, 1));
    const b = source('b', undefined, says('二', 2000, 1));
    const { ask, conversation, store } = open([a, b], {
      segments: { compressTokens: 1500, keepMessages: 2 },
    });
    await ask('甲', 30);
    // 第一次回复就超过了阈值，但没有更早的可压缩；第二次才切段
    expect(await ask('乙', 20)).toEqual([over('a', 'b'), '二']);
    await until(async () => (await store.currentSegment()).startReason === 'compress');
    expect((await conversation.messages()).length).toBe(4);
    expect(await ask('丙')).toEqual(['一']);

    await conversation.clear({ by: alice });
    expect(await ask('丁')).toEqual(['一']);
  });
});

describe('自动压缩照第一家的上限', () => {
  /**
   * 一句一句地说，每次回复实际的输入依次是 inputs（谁答的都一样）；第一家的上限 8192，设置的阈值 10 万，留最近 4 条。给出第几次
   * 回复以后切了段、记了几行不照上限。expected 是应该切段的那几次，等到切了为止。restarts 时每次回复之前都重启一次
   */
  async function talk(
    inputs: number[],
    expected: readonly number[],
    { restarts = false, alone = false } = {},
  ) {
    const limit = 8192;
    let replies = 0;
    let summaries = 0;
    const answering = (id: string, contextLimit?: number) => ({
      id,
      name: `来源${id}`,
      ...(contextLimit === undefined ? {} : { contextLimit }),
      model: new MockLanguageModelV4({
        modelId: `model-${id}`,
        doStream: async ({ prompt }) => {
          const summary = JSON.stringify(prompt.at(-1)).includes('请为以上内容写一份摘要');
          if (summary) summaries++;
          const chunks = summary ? says('摘要', 1, 1) : says('好', inputs[replies++]!, 1);
          return { stream: simulateReadableStream({ chunks }) };
        },
      }),
    });
    const a = answering('a', limit);
    const store = createMemoryStore();
    const { logger, entries } = recordingLogger();
    const start = () =>
      createConversation({
        settings: fixedSettings({
          model: a.model,
          sources: { sources: alone ? [a] : [a, answering('b')] },
          segments: {
            compressTokens: 100_000,
            keepMessages: 4,
            ...(alone
              ? {}
              : { contextLimit: { tokens: limit, sourceId: 'a', modelId: 'model-a' } }),
          },
        }),
        prompts: testPrompts('你是测试助手'),
        store,
        conversationId: 'c1',
        logger,
      });
    let conversation = start();
    const cuts: number[] = [];
    let segment = (await store.currentSegment()).startSeq;
    for (let i = 0; i < inputs.length; i++) {
      if (restarts) conversation = start();
      await sleep(2);
      const createdAt = new Date(Date.now() - (inputs.length - i) * 60_000).toISOString();
      await conversation.append({ author: alice, text: `第 ${i} 句`, createdAt });
      await readAll(conversation.reply());
      const current = async () => (await store.currentSegment()).startSeq;
      // 压缩在后台做；它决定不做时没有别的办法知道，等一会儿
      if (expected.includes(i + 1)) await until(async () => (await current()) !== segment);
      else await sleep(25);
      const startSeq = await current();
      if (startSeq !== segment) cuts.push(i + 1);
      segment = startSeq;
    }
    expect(replies).toBe(inputs.length);
    expect(summaries).toBe(cuts.length);
    return { cuts, ignored: logsOf(entries, 'summary.limit_ignored').length, entries };
  }

  it.each<[string, number[], { cuts: number[]; ignored: number }]>([
    [
      '上限报得太小，人设和工具说明就超过它：一次都不压缩',
      [9000, 9100, 9200, 9300, 9400, 9500, 9600],
      { cuts: [], ignored: 1 },
    ],
    [
      '从不超过聊到超过：压缩一次；压缩以后仍超过的，不再压缩',
      [8000, 8100, 8300, 8200, 8400, 8500, 8600],
      { cuts: [3], ignored: 1 },
    ],
    [
      '压缩以后降下来，又聊长了：再压缩一次',
      [8000, 8100, 8300, 5000, 8000, 8200, 5000],
      { cuts: [3, 6], ignored: 0 },
    ],
    [
      '第一次回复因为工具结果很长超过了，之后降下来：照常',
      [20_000, 5000, 8000, 8300, 5000],
      { cuts: [4], ignored: 1 },
    ],
  ])('%s；每次回复前都重启，结果一样', async (_name, inputs, expected) => {
    expect(await talk(inputs, expected.cuts)).toMatchObject(expected);
    const restarted = await talk(inputs, expected.cuts, { restarts: true });
    expect(restarted.cuts).toEqual(expected.cuts);
  });

  it('只有一家时上限不起作用：不压缩、不跳过、不多记日志', async () => {
    const { cuts, ignored, entries } = await talk([8000, 9000, 20_000, 90_000], [], {
      alone: true,
    });
    expect([cuts, ignored]).toEqual([[], 0]);
    expect(logsOf(entries, 'model.switch')).toEqual([]);
  });

  const limited = { contextLimit: { tokens: 1000, sourceId: 'a', modelId: 'model-a' } };
  const compressed = async ({ store }: ReturnType<typeof open>) =>
    (await store.currentSegment()).startReason === 'compress';
  const ignored = ({ entries }: ReturnType<typeof open>) =>
    logsOf(entries, 'summary.limit_ignored').map(({ level, fields }) => ({ level, ...fields }));
  const finished = ({ entries }: ReturnType<typeof open>) =>
    logsOf(entries, 'summary.end').map(({ fields }) => fields);

  it('这一段有过不超过上限的回复：超过了就压缩，日志写明是哪家哪个模型的上限；新的一段一开始就超过时不压缩，只记一行', async () => {
    const inputs = [900, 900, 1001, 1, 1200, 1300, 5001];
    const a = source('a', undefined, ...inputs.map((input) => says('好', input, 1)));
    const b = source('b', undefined, says('不该问到', 1, 1));
    const opened = open([a, b], {
      segments: { compressTokens: 5000, keepMessages: 4, ...limited },
    });
    const { ask, conversation } = opened;
    await ask('甲', 60);
    await ask('乙', 50);
    expect(await compressed(opened)).toBe(false);
    await ask('丙', 40);
    await until(() => compressed(opened));
    expect(finished(opened)).toEqual([
      expect.objectContaining({
        reason: 'compress',
        contextLimit: 1000,
        limitSourceId: 'a',
        limitModelId: 'model-a',
      }),
    ]);
    const { startSeq } = await opened.store.currentSegment();

    // 留下来的回复里有不超过的，但报的是上一段的大小，不算
    await ask('丁', 30);
    await ask('戊', 20);
    // 手动操作会等后台看完要不要压缩
    await conversation.dismiss({ platformMessageId: '没有这条', by: alice });
    expect((await opened.store.currentSegment()).startSeq).toBe(startSeq);
    expect(ignored(opened)).toEqual([
      expect.objectContaining({
        level: 'warn',
        inputTokens: 1200,
        contextLimit: 1000,
        limitSourceId: 'a',
        limitModelId: 'model-a',
        threshold: 5000,
      }),
    ]);

    // 超过设置里的阈值照样压缩，日志同没有上限时
    await ask('己', 10);
    await until(async () => finished(opened).length === 2);
    expect(finished(opened)[1]).not.toHaveProperty('contextLimit');
    expect(finished(opened)[1]).not.toHaveProperty('limitSourceId');
  });

  it('上限比设置里的阈值大时照设置的', async () => {
    const a = source('a', undefined, says('好', 600, 1));
    const opened = open([a], { segments: { compressTokens: 500, keepMessages: 2, ...limited } });
    await opened.ask('甲', 20);
    await opened.ask('乙', 10);
    await until(() => compressed(opened));
    expect(ignored(opened)).toEqual([]);
  });

  it('给人看的阈值是同一个数：每次回复都超过上限以后是设置里的，清空以后又是上限', async () => {
    const a = source('a', undefined, says('好', 900, 1), says('好', 1200, 1));
    const { ask, conversation } = open([a], {
      segments: { compressTokens: 5000, keepMessages: 20, ...limited },
    });
    const shown = async () => {
      const usage = await conversation.contextUsage();
      return usage.kind === 'estimated' ? usage.threshold : undefined;
    };
    await ask();
    expect(await shown()).toBe(1000);
    expect(await conversation.clear({ by: alice })).toMatchObject({ threshold: 1000 });
    await ask();
    expect(await shown()).toBe(5000);
  });
});

describe('都超过，或者别的都失败', () => {
  it('都超过时照发给第一家，不提示；它失败时写出每一家的原因', async () => {
    const a = source('a', 1000, says('一', 5000, 1), says('照发', 5000, 1), httpError(400));
    const b = source('b', 2000, says('不该问到', 1, 1));
    const { ask, notices, failed } = open([a, b]);
    await ask();
    expect(await ask()).toEqual(['照发']);
    expect(await ask()).toEqual(['出错：来源a：请求失败（400）：HTTP 400；来源b：上下文超过上限']);
    expect(notices).toEqual([
      {
        reason: '请求失败（400）',
        detail: 'HTTP 400',
        sources: [
          { name: '来源a', reason: '请求失败（400）', detail: 'HTTP 400' },
          { name: '来源b', reason: '上下文超过上限' },
        ],
      },
    ]);
    expect(failed).toEqual([['a', 'other']]);
    expect(requests(a, b)).toEqual([3, 0]);
  });

  it('换的时候跳过超过上限的，提示只说一句', async () => {
    const a = source('a', undefined, says('一', 5000, 1), httpError(503));
    const b = source('b', 2000, says('不该问到', 1, 1));
    const c = source('c', undefined, httpError(401));
    const { ask } = open([a, b, c]);
    await ask();
    expect(await ask()).toEqual([
      '「来源a」出错（503），已改用「来源c」',
      '出错：来源a：模型服务出错（503）；来源b：上下文超过上限；来源c：API key 无效或无权限',
    ]);
    expect(requests(a, b, c)).toEqual([2, 0, 1]);
  });

  it('后面的都超过时它就是最后一家：内容过滤照只有一家时重试', async () => {
    const a = source('a', undefined, says('一', 5000, 1), contentFiltered());
    const b = source('b', 2000, says('不该问到', 1, 1));
    const { ask } = open([a, b], { maxRetries: 2 });
    await ask();
    expect(await ask()).toEqual(['出错：来源a：内容被模型服务拒绝；来源b：上下文超过上限']);
    expect(requests(a, b)).toEqual([1 + 3, 0]);
  });
});

describe('别的用途', () => {
  it('整理记忆、摘要也比', async () => {
    const a = source('a', 1000, says('一', 1500, 1));
    const b = source('b', undefined, says('整理好了', 1500, 1), says('摘要', 1500, 1));
    const { ask, conversation, entries } = open([a, b], { curateTools: ['look'] });
    await ask();
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(requests(a, b)).toEqual([1, 2]);
    expect(
      logsOf(entries, 'model.switch').map(({ fields }) => [fields.purpose, fields.failure]),
    ).toEqual([
      ['curate', 'context-limit'],
      ['summary', 'context-limit'],
    ]);
  });

  it('摘要的指令也算进去：历史没有超过、加上指令才超过的', async () => {
    // 一个字 1 个 token：这一次的字数照实报
    const chars = (request: CallOptions) =>
      request.prompt.reduce(
        (total, { content }) =>
          total +
          (typeof content === 'string'
            ? content.length
            : content.reduce((sum, part) => sum + ('text' in part ? part.text.length : 0), 0)),
        0,
      );
    const a = source('a', undefined, says('一', 1, 1));
    let sent = 0;
    a.model.doStream = async (request) => {
      sent = chars(request);
      return { stream: simulateReadableStream({ chunks: says('一', sent, 1) }) };
    };
    const b = source('b', undefined, says('摘要', 1, 1));
    const limited = { ...a, contextLimit: 0 };
    const { ask, conversation, entries } = open([limited, b]);
    await ask();
    limited.contextLimit = sent + 50;
    expect((await conversation.compact({ by: alice })).result).toBe('compacted');
    expect(logsOf(entries, 'model.switch').map(({ fields }) => fields.purpose)).toEqual([
      'summary',
    ]);
  });

  it('worker 从第 2 步起比', async () => {
    const a = source('a', 1000, callsTool(1500, 1));
    const b = source('b', undefined, says('结论', 1, 1));
    const look = defineTool({
      name: 'look',
      description: '看一眼',
      input: z.object({}),
      execute: () => Promise.resolve('没什么'),
    });
    const result = await runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store: createMemoryStore(),
      settings: {
        model: a.model,
        sources: { sources: [a, b] },
        maxRetries: 0,
        timeouts: { firstChunkMs: 1000, chunkMs: 1000, toolMs: 1000 },
      },
      prompts: testPrompts('你是测试助手'),
      instructions: '查清楚甲',
      tools: installTools([look], {}).tools,
      timeoutMs: 10_000,
    });
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '结论' });
    expect(requests(a, b)).toEqual([1, 1]);
  });
});

describe('估一次请求多大', () => {
  const user = (text: string) => ({
    role: 'user' as const,
    content: [{ type: 'text' as const, text }],
  });
  const said = (text: string) => ({
    role: 'assistant' as const,
    content: [
      { type: 'reasoning' as const, text },
      { type: 'tool-call' as const, toolCallId: 'x', toolName: 'look', input: {} },
    ],
  });

  it('知道的那次的输入、输出照报的，后面新添的按那次每个字多少 token 估；图片不算', () => {
    const meter = createRequestMeter();
    const first = [user('十个字十个字十个字十')];
    expect(meter.estimate(first)).toBeUndefined();
    meter.measured({ prompt: first }, { input: 20, output: 7 });
    expect(meter.estimate(first)).toBe(20);
    expect(meter.estimate([...first, said('很长的思考不看它')])).toBe(27);
    const image = {
      role: 'user' as const,
      content: [
        {
          type: 'file' as const,
          mediaType: 'image/png',
          data: { type: 'data' as const, data: 'AAAA' },
        },
      ],
    };
    expect(meter.estimate([...first, said('不看'), user('三个字'), image])).toBe(27 + 6);
    // 工具的名字、说明和参数也是字数：这里一共 20 个字
    const look = { name: 'look', description: '看一眼吗', inputSchema: {} };
    meter.measured(
      { prompt: first, tools: [{ type: 'function', ...look }] },
      { input: 20, output: 7 },
    );
    expect(meter.estimate([...first, said('不看'), user('三个字')])).toBe(27 + 3);
  });

  it('调用方给的大小从那次请求算起；没有报用量的一步照字数估', () => {
    const meter = createRequestMeter();
    meter.begin({ tokens: 100, perChar: 2 });
    const first = [user('一'), user('二')];
    expect(meter.estimate(first)).toBe(100);
    // 调用的参数「{}」也是两个字
    expect(meter.estimate([...first, said('三个字')])).toBe(100 + 5 * 2);
    // 没报输入的那一步不算，仍从上一次知道的估起，那以后的都是新添的
    const second = [...first, said('三个字')];
    meter.measured({ prompt: second }, { input: undefined, output: 3 });
    expect(meter.estimate([...second, user('四'), said('五')])).toBe(100 + 9 * 2);
  });
});
