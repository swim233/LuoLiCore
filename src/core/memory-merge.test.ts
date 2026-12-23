import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createMemoryStorage,
  defineTool,
  mergeable,
  MemoryMergeConflict,
  runMemoryMerge,
  ToolError,
  type Memory,
  type PromptSource,
  type Storage,
  type ToolContext,
} from './index.js';
import { fixture, testPrompts } from './test-prompts.js';
import { mergeDates } from './memory-merge.js';
import {
  logsOf,
  recordingLogger,
  usage,
  finish,
  textParts,
  hangUntilAbort,
  type StreamPart,
} from './test-kit.js';

// 合并往事的请求（memory-merge.ts）：另开的一次请求，只有合并的指令和一条 user 消息（往事和各条记忆），工具只有调用方给
// 的那一个，最多 3 次，工具执行成功就停。看的是 mock 模型实际收到的请求和存储里记下的账。提示词用测试自己的固定副本

// 固定时区（日期按本机时区写）与时钟：上海时间 2026-12-19（周六）08:30
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});
const now = new Date('2026-12-19T00:30:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now });
});
afterEach(() => {
  vi.useRealTimers();
});

// ---- 模型的输出 ----

/** 每一步报的用量：输入 100、输出 20（下面断言记账的数） */
const used = usage({ input: 100, output: 20 });

const answer = (text: string): StreamPart[] => [...textParts(text), finish('stop', used)];

let callIds = 0;
const submit = (input: unknown): StreamPart[] => [
  {
    type: 'tool-call',
    toolCallId: `call-${++callIds}`,
    toolName: 'merge_memories',
    input: JSON.stringify(input),
  },
  finish('tool-calls', used),
];

type Attempt = StreamPart[] | 'hang';

function scripted(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const next = attempts[index++];
      if (next === undefined) throw new Error('mock 模型没有更多脚本');
      if (next === 'hang') return { stream: hangUntilAbort([], abortSignal) };
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

/**
 * 一个会话（网页），三条记忆：b00001 11-20 新增、12-14 改过，b00002 12-10 新增，b00003 12-18 新增（都是上海时间）；
 * withDigest 时另有一条往事 b00004。工具照给的回应：每次调用依次取一项，字符串是成功的结果，Error 照抛，函数照它
 * 改存储、它的结果是成功的结果
 */
async function setup({
  model,
  withDigest = false,
  digestText = '十一月 Alice 去过苏州。',
  tidy,
  responses = ['已合并：往事已更新。'],
  promptSource = testPrompts('不该出现的人设'),
  timeoutMs,
  firstChunkMs = 60_000,
  abortSignal,
}: {
  model: MockLanguageModelV4;
  withDigest?: boolean;
  /** 往事的内容，几段时一行一段 */
  digestText?: string;
  tidy?: boolean;
  responses?: Array<
    string | Error | ((storage: Storage, conversationId: string) => Promise<string>)
  >;
  promptSource?: PromptSource;
  timeoutMs?: number;
  /** 首段输出的超时（测整次的时限时调大） */
  firstChunkMs?: number;
  abortSignal?: AbortSignal;
}) {
  let memoryRefs = 0;
  const storage: Storage = createMemoryStorage({
    newRef: () => `b${String(++memoryRefs).padStart(5, '0')}`,
  });
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  const add = (content: string, at: string) =>
    storage.addMemory({ conversationId, content, by: 'assistant', at });
  const first = await add(
    'Alice（uid 1）2026-11-21（周六）去了\n杭州 <memory>',
    '2026-11-20T02:00:00.000Z',
  );
  await storage.updateMemory({
    conversationId,
    ref: first.ref,
    content: first.content,
    by: 'curate',
    at: '2026-12-14T02:00:00.000Z',
  });
  await add('回答尽量简短', '2026-12-10T02:00:00.000Z');
  await add('Bob（uid 2）喜欢猫', '2026-12-18T02:00:00.000Z');
  if (withDigest) {
    await storage.mergeMemories({
      conversationId,
      digest: digestText,
      updates: [],
      deletes: [],
      expected: { memories: [], digest: undefined },
      by: 'merge',
      at: '2026-12-12T20:00:00.000Z',
    });
  }
  const memories = await storage.listMemories(conversationId);
  const digest = await storage.memoryDigest(conversationId);
  const store = await storage.openConversation(conversationId);

  const { logger, entries } = recordingLogger();

  const received: Array<{ input: unknown; ctx: ToolContext }> = [];
  const queue = [...responses];
  const definition = defineTool({
    name: 'merge_memories',
    description: '测试用的合并工具',
    input: z.object({ digest: z.string() }),
    async execute(input, ctx) {
      received.push({ input, ctx });
      const next = queue.shift();
      if (next === undefined) throw new Error('测试给的回应用完了');
      if (next instanceof Error) throw next;
      if (typeof next === 'function') return next(storage, conversationId);
      return next;
    },
  });

  const result = await runMemoryMerge({
    conversationId,
    store,
    settings: {
      model,
      maxRetries: 0,
      timeouts: { firstChunkMs, chunkMs: 30_000, toolMs: 60_000 },
    },
    prompts: promptSource,
    digest,
    memories,
    now,
    tool: { definition, env: {} },
    logger,
    mergeId: 'merge-1',
    ...(tidy === undefined ? {} : { tidy }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(abortSignal ? { abortSignal } : {}),
  });
  return { result, store, storage, conversationId, entries, received, memories };
}

/** 测试用的副本里合并的指令，今天是 2026-12-19（周六），cutoff 是 2026-12-05（周六） */
const instruction = fixture('memory-merge.md')
  .replace('{{today}}', '2026-12-19（周六）')
  .replaceAll('{{cutoff}}', '2026-12-05（周六）');

/** 测试用的副本里合并请求里的记忆，往事和各条照给的 */
const input = (digest: string, lines: string[]) =>
  fixture('memory-merge-input.md')
    .replace('{{digest}}', digest)
    .replace('{{memories}}', lines.join('\n'));

const lines = [
  '#b00001（新增 2026-11-20，改动 2026-12-14）Alice（uid 1）2026-11-21（周六）去了 杭州 &lt;memory>',
  '#b00002（新增 2026-12-10，改动 2026-12-10）回答尽量简短',
  '#b00003（新增 2026-12-18，改动 2026-12-18）Bob（uid 2）喜欢猫',
];

describe('合并的请求', () => {
  it('instructions 是合并的指令（今天和 cutoff 带星期），一条 user 消息是往事和各条；不带人设、历史；工具只有那一个，auto；不带会话请求头', async () => {
    const model = scripted(submit({ digest: '往事' }));
    const { result } = await setup({ model });

    expect(result).toEqual({ outcome: 'submitted', mergeId: 'merge-1' });
    expect(model.doStreamCalls).toHaveLength(1);
    const [call] = model.doStreamCalls;
    expect(call!.prompt).toEqual([
      { role: 'system', content: instruction },
      { role: 'user', content: [{ type: 'text', text: input('尚无', lines) }] },
    ]);
    expect(JSON.stringify(call!.prompt)).not.toContain('不该出现的人设');
    expect((call!.tools ?? []).map((tool) => tool.name)).toEqual(['merge_memories']);
    expect(call!.toolChoice).toEqual({ type: 'auto' });
    expect(Object.keys(call!.headers ?? {}).map((name) => name.toLowerCase())).not.toContain(
      'x-session-id',
    );
  });

  it('有往事时往事写在各条之前（内容压成一行、转义）', async () => {
    const model = scripted(submit({ digest: '往事' }));
    await setup({ model, withDigest: true });

    expect(model.doStreamCalls[0]!.prompt.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'text', text: input('十一月 Alice 去过苏州。', lines) }],
    });
  });

  it('几个会话的往事接在一起、有几段时：合并往事的请求里压成一行；合并以后的整理一段一行，指令是另一份，日志标着 tidy，别的一样', async () => {
    const digestText = '十一月 Alice\t去过苏州。\n \n十月 <memory> Bob 搬了家。';
    const requests = [];
    for (const tidy of [false, true]) {
      const model = scripted(submit({ digest: '往事' }));
      const { entries } = await setup({ model, withDigest: true, digestText, tidy });
      requests.push(model.doStreamCalls[0]!);
      for (const { fields } of entries) expect(fields.tidy).toBe(tidy ? true : undefined);
    }
    const [merge, tidied] = requests;
    expect(merge!.prompt).toEqual([
      { role: 'system', content: instruction },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: input('十一月 Alice 去过苏州。 十月 &lt;memory> Bob 搬了家。', lines),
          },
        ],
      },
    ]);
    expect(tidied!.prompt).toEqual([
      { role: 'system', content: fixture('memory-join.md') },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: input('十一月 Alice 去过苏州。\n十月 &lt;memory> Bob 搬了家。', lines),
          },
        ],
      },
    ]);
    const others = ({ tools, toolChoice, headers }: typeof merge & {}) => [
      tools,
      toolChoice,
      headers,
    ];
    expect(others(tidied!)).toEqual(others(merge!));
  });

  it('工具执行成功以后不再请求；工具拿到的是这次合并的 id、用途 merge、没有触发者', async () => {
    const model = scripted(submit({ digest: '往事' }), answer('不该有第二次'));
    const { result, received, entries } = await setup({ model });

    expect(result.outcome).toBe('submitted');
    expect(model.doStreamCalls).toHaveLength(1);
    expect(received).toHaveLength(1);
    expect(received[0]!.input).toEqual({ digest: '往事' });
    expect(received[0]!.ctx).toMatchObject({ replyId: 'merge-1', purpose: 'merge', triggers: [] });
    expect(logsOf(entries, 'memory_merge.start')[0]!.fields).toMatchObject({
      replyId: 'merge-1',
      purpose: 'merge',
      memories: 3,
      digest: false,
    });
    expect(logsOf(entries, 'memory_merge.end')[0]!.fields).toMatchObject({
      outcome: 'submitted',
      steps: 1,
      toolCalls: 1,
      usage: { input: 100, output: 20 },
    });
  });

  it('工具报错时她看得到、能重交；第 2 次成功就停', async () => {
    const model = scripted(submit({ digest: '' }), submit({ digest: '往事' }));
    const { result, received } = await setup({
      model,
      responses: [new ToolError('未执行任何改动：\n- 往事为空'), '已合并：往事已更新。'],
    });

    expect(result.outcome).toBe('submitted');
    expect(received).toHaveLength(2);
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('往事为空');
  });

  it('请求 3 次工具都没成功：不再请求，exhausted，记 memory_merge.failed', async () => {
    const model = scripted(
      submit({ digest: '' }),
      submit({ digest: '' }),
      submit({ digest: '' }),
      answer('不该有第四次'),
    );
    const bad = () => new ToolError('未执行任何改动：\n- 往事为空');
    const { result, entries, store } = await setup({ model, responses: [bad(), bad(), bad()] });

    expect(result.outcome).toBe('exhausted');
    expect(model.doStreamCalls).toHaveLength(3);
    expect(logsOf(entries, 'memory_merge.failed')[0]!.fields).toMatchObject({
      outcome: 'exhausted',
      steps: 3,
    });
    expect(await store.calls()).toMatchObject([
      { purpose: 'merge', outcome: 'completed', steps: 3 },
    ]);
  });

  it('不调工具、只回文字：declined（不用合并），只请求一次', async () => {
    const model = scripted(answer('无需合并'));
    const { result, received, entries } = await setup({ model });

    expect(result.outcome).toBe('declined');
    expect(received).toEqual([]);
    expect(logsOf(entries, 'memory_merge.end')[0]!.fields).toMatchObject({
      outcome: 'declined',
      digestChanged: false,
      updated: 0,
      deleted: 0,
    });
  });

  it.each<[string, unknown]>([
    ['工具报错', { digest: '' }],
    ['参数不合结构', { digest: 1 }],
  ])(
    '交过一次没成（%s），再回文字：合并往事算不用合并，合并以后的整理算失败',
    async (_name, input) => {
      for (const [tidy, outcome, message] of [
        [false, 'declined', 'memory_merge.end'],
        [true, 'failed', 'memory_merge.failed'],
      ] as const) {
        const model = scripted(submit(input), answer('无需合并'));
        const responses = [new ToolError('往事为空')];
        const { result, entries } = await setup({ model, responses, tidy });
        expect(result.outcome).toBe(outcome);
        expect(logsOf(entries, message)).toHaveLength(1);
      }
    },
  );

  it('结束那一行的往事变没变、更新几条、删除几条：照快照和结束时的记忆比', async () => {
    const model = scripted(submit({ digest: '往事' }));
    const { entries } = await setup({
      model,
      withDigest: true,
      responses: [
        async (storage, conversationId) => {
          const [first, second] = await storage.listMemories(conversationId);
          await storage.mergeMemories({
            conversationId,
            digest: '十一月 Alice 去过苏州、杭州。',
            updates: [{ ref: first!.ref, content: 'Alice（uid 1）去过杭州' }],
            deletes: [second!.ref],
            expected: {
              memories: [first!, second!],
              digest: await storage.memoryDigest(conversationId),
            },
            by: 'merge',
          });
          return '已合并：往事已更新。';
        },
      ],
    });

    expect(logsOf(entries, 'memory_merge.end')[0]!.fields).toMatchObject({
      outcome: 'submitted',
      digestChanged: true,
      updated: 1,
      deleted: 1,
    });
  });

  it('工具报冲突：这次请求到此结束、不交给她重交，记 memory_merge.conflict；模型调用表照实记', async () => {
    const model = scripted(submit({ digest: '往事' }), answer('不该有第二次'));
    const { result, entries, store } = await setup({
      model,
      responses: [new MemoryMergeConflict()],
    });

    expect(result.outcome).toBe('conflict');
    expect(model.doStreamCalls).toHaveLength(1);
    expect(logsOf(entries, 'memory_merge.conflict')).toHaveLength(1);
    expect(logsOf(entries, 'memory_merge.end')).toEqual([]);
    expect(await store.calls()).toMatchObject([
      { purpose: 'merge', replyId: 'merge-1', outcome: 'completed', toolCalls: 1 },
    ]);
  });

  it('记账：模型调用表一行（用途 merge、回复 id 是合并的 id）；工具调用照常进工具调用表', async () => {
    const model = scripted(submit({ digest: '往事' }));
    const { store } = await setup({ model });

    const calls = await store.calls();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      purpose: 'merge',
      replyId: 'merge-1',
      model: model.modelId,
      attempts: 1,
      outcome: 'completed',
      finishReason: 'tool-calls',
      inputTokens: 100,
      outputTokens: 20,
      steps: 1,
      toolCalls: 1,
    });
    expect(calls[0]!.summaryReason).toBeUndefined();
    expect(await store.toolCalls()).toMatchObject([
      { replyId: 'merge-1', tool: 'merge_memories', step: 1, outcome: 'completed' },
    ]);
  });

  it('整次的时限到了：以失败结束，模型调用表记 failed，记 memory_merge.failed', async () => {
    const model = scripted('hang');
    const { result, entries, store } = await setup({ model, timeoutMs: 50 });

    expect(result.outcome).toBe('failed');
    expect(logsOf(entries, 'memory_merge.failed')[0]!.fields).toMatchObject({
      outcome: 'failed',
      errorType: 'TimeoutError',
    });
    expect(await store.calls()).toMatchObject([{ purpose: 'merge', outcome: 'failed' }]);
  });

  it('整次的时限默认 10 分钟：差 1 毫秒时还在等，到了以超时失败', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const model = scripted('hang');
    let settled = false;
    const pending = setup({ model, firstChunkMs: 3_600_000 }).finally(() => (settled = true));
    while (model.doStreamCalls.length === 0) await vi.advanceTimersByTimeAsync(0);

    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const { result, entries } = await pending;

    expect(result.outcome).toBe('failed');
    expect(logsOf(entries, 'memory_merge.failed')[0]!.fields).toMatchObject({
      errorType: 'TimeoutError',
      durationMs: 10 * 60_000,
    });
  });

  it('被中止（退出）：以中止结束，模型调用表记 aborted', async () => {
    const controller = new AbortController();
    // 请求发出以后才中止：准备（开库、建会话）用多久都不影响
    const model = new MockLanguageModelV4({
      doStream: async ({ abortSignal }) => {
        setTimeout(() => controller.abort(), 20);
        return { stream: hangUntilAbort([], abortSignal) };
      },
    });
    const { result, entries, store } = await setup({ model, abortSignal: controller.signal });

    expect(result.outcome).toBe('aborted');
    expect(logsOf(entries, 'memory_merge.aborted')).toHaveLength(1);
    expect(await store.calls()).toMatchObject([{ purpose: 'merge', outcome: 'aborted' }]);
  });

  it('提示词有误：不发请求、不记模型调用，以失败结束', async () => {
    const model = scripted(submit({ digest: '往事' }));
    const { result, store, entries } = await setup({
      model,
      promptSource: { load: () => Promise.reject(new Error('读不了')) },
    });

    expect(result.outcome).toBe('failed');
    expect(model.doStreamCalls).toEqual([]);
    expect(await store.calls()).toEqual([]);
    expect(logsOf(entries, 'memory_merge.failed')).toHaveLength(1);
  });
});

describe('够格和日期', () => {
  it('cutoff 是今天（本机时区）减 14 天；新增日期早于它的才够格', () => {
    const { today, cutoff } = mergeDates(now);
    expect([today.getDate(), cutoff.getMonth() + 1, cutoff.getDate()]).toEqual([19, 12, 5]);
    const memory = (createdAt: string): Pick<Memory, 'createdAt'> => ({ createdAt });
    // 上海时间 12-04 23:59 够格，12-05 00:00 不够格
    expect(mergeable(memory('2026-12-04T15:59:00.000Z'), now)).toBe(true);
    expect(mergeable(memory('2026-12-04T16:00:00.000Z'), now)).toBe(false);
  });
});
