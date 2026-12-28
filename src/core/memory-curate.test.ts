import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  installTools,
  ToolError,
  type Conversation,
  type RelatedMemory,
  type SegmentOptions,
  type Storage,
  type ToolContext,
  type ToolDefinition,
} from './index.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  fixedSettings,
  readAll,
  recordingLogger,
  usage,
  finish,
  textParts,
  httpError,
  hangUntilAbort,
  walkTo,
  walkUntil,
  type StreamPart,
} from './test-kit.js';

// 切段时整理记忆（ADR-0026）：空闲切段、自动压缩、手动压缩写摘要之前，核心用和摘要请求相同的前缀另发一次
// 请求，只执行设置里 curateTools 列的工具；整理的内容不进历史，摘要请求带上整理之后的记忆。看的是 mock 模型
// 实际收到的请求。提示词用测试自己的固定副本（fixtures/prompts）

type Call = MockLanguageModelV4['doStreamCalls'][number];

const alice = { id: 'u-alice', name: 'Alice' };
const prompts = testPrompts('你是测试助手');

let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-20T02:00:00.000Z') });
});
/** 从这里起计时器也是假的，用 walkUntil、walkTo 走 */
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() });
const opened: Conversation[] = [];
afterEach(async () => {
  for (const conversation of opened.splice(0)) await conversation.close();
  vi.useRealTimers();
});

// ---- 模型的输出 ----

/** 一步报的用量：输出都是 2（下面断言整理的输出 token 是两步之和 4） */
const used = (input = 1) => usage({ input, output: 2 });

/** 用文字回答的一步；input 是这一步的输入 token */
const answer = (text: string, input = 1): StreamPart[] => [
  ...textParts(text),
  finish('stop', used(input)),
];

/** 调几个工具的一步（每项是工具名和参数） */
function callingTools(...list: Array<[string, unknown]>): StreamPart[] {
  return [
    ...list.flatMap(([toolName, input], index): StreamPart[] => [
      {
        type: 'tool-call',
        toolCallId: `call-${toolName}-${index}`,
        toolName,
        input: JSON.stringify(input),
      },
    ]),
    finish('tool-calls', used()),
  ];
}

/** 一次请求：段数组原样输出；Error 则请求失败；hang 是一直不输出，直到被中止 */
type Attempt = StreamPart[] | Error | 'hang';

/** hanging() 是最近那次请求停住了不输出、还没被中止 */
function scripted(...attempts: Attempt[]): MockLanguageModelV4 & { hanging: () => boolean } {
  let index = 0;
  let hung: AbortSignal | undefined;
  const model = new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const next = attempts[index++];
      if (next === undefined) throw new Error('mock 模型没有更多脚本');
      if (next instanceof Error) throw next;
      if (next === 'hang') {
        hung = abortSignal;
        return { stream: hangUntilAbort([], abortSignal) };
      }
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
  return Object.assign(model, { hanging: () => hung !== undefined && !hung.aborted });
}

/** 一次请求的全部消息（含 system），每条写成「角色: 文字」，工具调用与结果写成一行标记 */
function requestLinesOf(call: Call | undefined): string[] {
  return (call?.prompt ?? []).map((message) => {
    const content =
      typeof message.content === 'string'
        ? message.content
        : message.content
            .map((part) => {
              if (part.type === 'text') return part.text;
              if (part.type === 'tool-call') return `<call ${part.toolName}>`;
              if (part.type === 'tool-result') return `<result ${part.toolName}>`;
              return `<${part.type}>`;
            })
            .join('');
    return `${message.role}: ${content}`;
  });
}

/** 记忆的编号用可控的来源：第 n 条是 b 加 5 位的 n */
function storageWithRefs(shared: boolean): Storage {
  let memories = 0;
  let tasks = 0;
  const pad = (n: number) => String(n).padStart(5, '0');
  return createMemoryStorage({
    sharesMemory: () => shared,
    newRef: (kind) => (kind === 'memory' ? `b${pad(++memories)}` : `a${pad(++tasks)}`),
  });
}

// ---- 工具 ----

/**
 * 测试里的三个记忆工具：直接改存储，是谁改的照 ctx.purpose（整理记成 curate，否则 assistant），每次调用记下
 * 拿到的上下文。另有一个不许整理时执行的 lookup
 */
function memoryTools(storage: Storage, conversationId: string) {
  const seen: Array<{ tool: string; ctx: ToolContext }> = [];
  const by = (ctx: ToolContext) => (ctx.purpose === 'curate' ? 'curate' : 'assistant');
  const add = defineTool({
    name: 'add_memory',
    description: '新增一条记忆',
    input: z.object({ content: z.string() }),
    async execute({ content }, ctx) {
      seen.push({ tool: 'add_memory', ctx });
      const memory = await storage.addMemory({ conversationId, content, by: by(ctx) });
      return `已新增记忆 #${memory.ref}。`;
    },
  });
  const update = defineTool({
    name: 'update_memory',
    description: '更新一条记忆',
    input: z.object({ memory: z.string(), content: z.string() }),
    async execute({ memory, content }, ctx) {
      seen.push({ tool: 'update_memory', ctx });
      const ref = memory.replace(/^#/, '');
      const updated = await storage.updateMemory({
        conversationId,
        ref,
        content,
        by: by(ctx),
        backup: true,
      });
      if (!updated) throw new ToolError(`此会话没有记忆 #${ref}`);
      return `已更新记忆 #${ref}。`;
    },
  });
  const remove = defineTool({
    name: 'delete_memory',
    description: '删除记忆',
    // 说明随这一次有哪些工具变的：几种请求给的须是同一份
    describe: (names) => (names.has('lookup') ? '删除记忆，先用 lookup 查' : '删除记忆'),
    input: z.object({ memories: z.array(z.string()) }),
    async execute({ memories }, ctx) {
      seen.push({ tool: 'delete_memory', ctx });
      await storage.deleteMemories({
        conversationId,
        refs: memories.map((ref) => ref.replace(/^#/, '')),
        by: by(ctx),
        backup: true,
      });
      return '已删除';
    },
  });
  const lookup = defineTool({
    name: 'lookup',
    description: '查点什么',
    input: z.object({}),
    async execute(_input, ctx) {
      seen.push({ tool: 'lookup', ctx });
      return '查到了';
    },
  });
  return { definitions: [lookup, add, update, remove] as ToolDefinition[], seen };
}

const curateNames = ['add_memory', 'update_memory', 'delete_memory'];

/**
 * 一个会话（存储里的网页会话，带标题）：先写两条用户消息，再加给的记忆。工具是 lookup 加三个记忆工具，
 * 整理允许执行三个记忆工具（curateTools 可以换掉）
 */
async function setup({
  model,
  memories = [],
  withId = true,
  memory,
  curateTools = curateNames,
  disabledTools,
  segments,
  timeouts,
  shared = false,
  relatedMemories,
}: {
  model: MockLanguageModelV4;
  memories?: string[];
  /** 另附别的会话的几条（ADR-0042） */
  relatedMemories?: () => Promise<RelatedMemory[]>;
  /** 用合并后的那份记忆（ADR-0042）；这时 lookup 的说明换一种 */
  shared?: boolean;
  withId?: boolean;
  memory?: boolean;
  curateTools?: readonly string[];
  disabledTools?: readonly string[];
  segments?: SegmentOptions;
  timeouts?: { firstChunkMs?: number; chunkMs?: number };
}) {
  const storage = storageWithRefs(shared);
  const conversationId = await storage.createConversation({ platform: 'web', title: '读书会' });
  if (shared) await storage.joinMemories({ owner: undefined, by: 'auto' });
  const store = await storage.openConversation(conversationId);
  for (const [index, content] of memories.entries()) {
    await storage.addMemory({
      conversationId,
      content,
      by: 'panel',
      at: new Date(Date.parse('2026-11-19T01:00:00.000Z') + index * 60_000).toISOString(),
    });
  }
  const { logger, entries } = recordingLogger();
  const tools = memoryTools(storage, conversationId);
  const conversation = createConversation({
    settings: fixedSettings({
      model,
      curateTools,
      ...(memory === undefined ? {} : { memory }),
      ...(disabledTools === undefined ? {} : { disabledTools }),
      ...(segments === undefined ? {} : { segments }),
      ...(timeouts === undefined ? {} : { timeouts }),
      maxRetries: 0,
      arrangeTools: (given, { sharedMemory }) =>
        sharedMemory
          ? given.map((tool) => ({
              ...tool,
              definition: { ...tool.definition, description: '各个会话共用的' },
            }))
          : given,
    }),
    prompts,
    store,
    fileStore: createMemoryFileStore(),
    logger,
    ...(withId ? { conversationId } : {}),
    tools: installTools(tools.definitions, {}).tools,
    ...(relatedMemories === undefined ? {} : { relatedMemories }),
  });
  opened.push(conversation);
  for (const [index, line] of ['早上好', '我叫小明，以后叫我明哥'].entries()) {
    await conversation.append({
      author: alice,
      text: line,
      createdAt: new Date(Date.parse('2026-11-20T01:00:00.000Z') + index * 60_000).toISOString(),
    });
  }
  const round = () => readAll(conversation.reply());
  const logs = (msg: string) => entries.filter((entry) => entry.msg === msg);
  return { storage, conversationId, store, conversation, tools, entries, logs, round };
}

/** 测试用的提示词副本里 memory.md 填好的那一块；lines 是各条 */
function block(lines: string[]): string {
  return fixture('memory.md')
    .replace('{{digest}}\n', '')
    .replace('{{count}}', String(lines.length))
    .replace('{{memories}}', lines.join('\n'));
}

/** 测试用的提示词副本里整理的指令，范围是空闲切段、手动压缩的（本段全部） */
const curateIdle = fixture('memory-curate.md').replace(
  '{{scope}}',
  fixture('summary-scope-idle.md'),
);

/** 摘要指令里多的那一句（副本里的） */
const memoryNote = fixture('summary-memory.md');

describe('整理的请求', () => {
  it('前缀和摘要请求相同（system、历史），工具定义和回复相同（全部）；末尾依次是记忆那一块、整理的指令；toolChoice 是 auto', async () => {
    const model = scripted(answer('好的明哥'), answer('完成'), answer('摘要'));
    const s = await setup({ model, memories: ['回答尽量简短'] });
    await s.round();

    expect((await s.conversation.compact({ by: alice })).result).toBe('compacted');

    expect(model.doStreamCalls).toHaveLength(3);
    const [reply, curate, summary] = model.doStreamCalls;
    const curateRequest = requestLinesOf(curate);
    const summaryRequest = requestLinesOf(summary);
    // system 与历史：和摘要请求相同（摘要请求末尾是记忆那一块和摘要指令）
    expect(curateRequest.slice(0, -2)).toEqual(summaryRequest.slice(0, -2));
    expect(curateRequest[0]).toBe(requestLinesOf(reply)[0]);
    // 历史：两条用户消息和那次回复
    expect(curateRequest.slice(1, -2)).toHaveLength(3);
    // 末尾：记忆那一块、整理的指令
    expect(curateRequest.at(-2)).toBe(`user: ${block(['#b00001（2026-11-19）回答尽量简短'])}`);
    expect(curateRequest.at(-1)).toBe(`user: ${curateIdle}`);
    // 工具定义和回复的相同：全部（含不许执行的 lookup），次序不变
    expect(curate!.tools).toEqual(reply!.tools);
    expect(summary!.tools).toEqual(reply!.tools);
    expect(reply!.tools![3]).toMatchObject({ description: '删除记忆，先用 lookup 查' });
    expect(curate!.tools?.map((tool) => tool.name)).toEqual([
      'lookup',
      'add_memory',
      'update_memory',
      'delete_memory',
    ]);
    expect(curate!.toolChoice).toEqual({ type: 'auto' });
    expect(summary!.toolChoice).toEqual({ type: 'auto' });
  });

  it('用合并后的那份记忆的会话：回复、整理、摘要带的那一块和整理的指令另有写法，群聊的那一行空着时整行不出；三次请求的工具定义相同', async () => {
    const model = scripted(answer('好的明哥'), answer('完成'), answer('摘要'));
    const s = await setup({ model, memories: ['回答尽量简短'], shared: true });
    await s.round();
    await s.conversation.compact({ by: alice });

    const memory = fixture('memory-shared.md')
      .replace('{{digest}}\n', '')
      .replace('{{groups}}\n', '')
      .replace('{{count}}', '1')
      .replace('{{memories}}', '#b00001（2026-11-19）回答尽量简短');
    const [reply, curate, summary] = model.doStreamCalls;
    expect(requestLinesOf(reply).at(-1)).toBe(`user: ${memory}`);
    const instruction = fixture('memory-curate-shared.md');
    expect(requestLinesOf(curate).slice(-2)).toEqual([
      `user: ${memory}`,
      `user: ${instruction.replace('{{scope}}', fixture('summary-scope-idle.md'))}`,
    ]);
    expect(requestLinesOf(summary).at(-2)).toBe(`user: ${memory}`);
    expect(reply!.tools?.[0]).toMatchObject({ description: '各个会话共用的' });
    expect(curate!.tools).toEqual(reply!.tools);
    expect(summary!.tools).toEqual(reply!.tools);
  });

  it('另附别的会话的几条时：合并后的那份是空的，整理和摘要也带那一块，摘要指令多那一句；整理期间变了，两次请求仍是同样的几条', async () => {
    const model = scripted(answer('好的明哥'), answer('完成'), answer('摘要'));
    // 每问一次就变一次
    let version = 0;
    const s = await setup({
      model,
      shared: true,
      relatedMemories: async () => [
        {
          title: '桌游',
          updatedAt: '2026-11-19T01:00:00.000Z',
          content: `小明（uid 42）第 ${++version} 版`,
        },
      ],
    });
    await s.round();
    await s.conversation.compact({ by: alice });

    const [reply, curate, summary] = model.doStreamCalls.map(requestLinesOf);
    const block = `user: ${fixture('memory-shared.md')}`
      .replace('{{digest}}\n', '')
      .replace('{{memories}}\n', '')
      .replace('{{count}}', '0')
      .replace('{{groups}}', fixture('memory-groups.md'))
      .replace('{{memories}}', '- 群「桌游」（2026-11-19）小明（uid 42）第 1 版');
    expect(reply!.at(-1)).toBe(block);
    // 压缩之前的大小也问过一次，所以不是第 2 版
    expect(curate!.at(-2)).toMatch(/第 [2-9] 版\n<\/memory>$/);
    expect(curate!.at(-2)!.replace(/第 \d 版/, '第 1 版')).toBe(block);
    expect(summary!.at(-2)).toBe(curate!.at(-2));
    expect(summary!.at(-1)).toContain(memoryNote);
  });

  it('记忆是空的：末尾不带记忆那一块，只有整理的指令', async () => {
    const model = scripted(answer('好'), answer('完成'), answer('摘要'));
    const s = await setup({ model });
    await s.round();
    await s.conversation.compact({ by: alice });

    const curate = requestLinesOf(model.doStreamCalls[1]);
    expect(curate.at(-1)).toBe(`user: ${curateIdle}`);
    expect(curate.at(-2)).toMatch(/^assistant: 好/);
  });

  it('只执行 curateTools 里的工具（ctx.purpose 是 curate、没有触发者）；别的工具以错误结束、不执行、不记工具调用表', async () => {
    const model = scripted(
      answer('好的明哥'),
      callingTools(
        ['lookup', {}],
        ['add_memory', { content: '小明（uid u-alice）希望被称为「明哥」' }],
      ),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({ model });
    await s.round();

    await s.conversation.compact({ by: alice });

    expect(s.tools.seen.map((entry) => entry.tool)).toEqual(['add_memory']);
    const ctx = s.tools.seen[0]!.ctx;
    expect(ctx.purpose).toBe('curate');
    expect(ctx.triggers).toEqual([]);
    expect(ctx.conversation).toEqual({ id: s.conversationId, title: '读书会' });
    // 第二步的请求里：lookup 的结果是那句错误
    const second = model.doStreamCalls[2]!.prompt;
    const results = second.flatMap((message) =>
      message.role === 'tool' ? message.content.filter((part) => part.type === 'tool-result') : [],
    );
    expect(results.find((part) => part.toolName === 'lookup')?.output).toEqual({
      type: 'error-text',
      value: '此请求仅可调用记忆工具',
    });
    // 工具调用表：只有执行了的那一次，回复 id 是这次整理的 id
    const curateCall = (await s.store.calls()).find((call) => call.purpose === 'curate')!;
    const toolCalls = await s.store.toolCalls();
    expect(toolCalls.map((call) => [call.tool, call.replyId, call.step])).toEqual([
      ['add_memory', curateCall.replyId, 1],
    ]);
    expect(ctx.replyId).toBe(curateCall.replyId);
    expect(s.logs('memory_curate.tool_refused').map((entry) => entry.fields.tool)).toEqual([
      'lookup',
    ]);
    // 新增的记忆是整理写的
    expect((await s.store.memories()).map((memory) => [memory.content, memory.createdBy])).toEqual([
      ['小明（uid u-alice）希望被称为「明哥」', 'curate'],
    ]);
  });

  it('回复里执行工具时 ctx.purpose 是 reply', async () => {
    const model = scripted(callingTools(['add_memory', { content: '甲' }]), answer('记下了'));
    const s = await setup({ model });
    await s.round();
    expect(s.tools.seen.map((entry) => entry.ctx.purpose)).toEqual(['reply']);
  });

  it('最多 3 步：第 3 步调的工具照常执行，之后不再请求，接着写摘要', async () => {
    const model = scripted(
      answer('好'),
      callingTools(['add_memory', { content: '一' }]),
      callingTools(['add_memory', { content: '二' }]),
      callingTools(['add_memory', { content: '三' }]),
      answer('摘要'),
    );
    const s = await setup({ model });
    await s.round();

    const done = await s.conversation.compact({ by: alice });

    expect(done.result).toBe('compacted');
    expect(model.doStreamCalls).toHaveLength(5);
    expect(s.tools.seen.map((entry) => entry.tool)).toEqual([
      'add_memory',
      'add_memory',
      'add_memory',
    ]);
    // 第 5 次是摘要请求
    expect(requestLinesOf(model.doStreamCalls[4]).at(-1)).toMatch(/^user: （以下为系统指令/);
    expect(model.doStreamCalls[4]!.toolChoice).toEqual({ type: 'auto' });
    expect(done.result === 'compacted' && done.memory).toEqual({
      added: 3,
      updated: 0,
      deleted: 0,
    });
    const [end] = s.logs('memory_curate.end');
    expect(end?.fields).toMatchObject({
      conversationId: s.conversationId,
      reason: 'manual',
      steps: 3,
      added: 3,
      updated: 0,
      deleted: 0,
    });
  });

  it('整理的内容不进历史；模型调用表多一行 curate（原因、整理的 id、工具调用次数）', async () => {
    const model = scripted(
      answer('好'),
      callingTools(['add_memory', { content: '甲' }]),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({ model });
    await s.round();
    const before = await s.conversation.messages();

    await s.conversation.compact({ by: alice });

    expect(await s.conversation.messages()).toEqual(before);
    const calls_ = await s.store.calls();
    expect(calls_.map((call) => [call.purpose, call.summaryReason, call.outcome])).toEqual([
      ['reply', undefined, 'completed'],
      ['curate', 'manual', 'completed'],
      ['summary', 'manual', 'completed'],
    ]);
    const curate = calls_[1]!;
    expect(curate.replyId).toEqual(expect.any(String));
    expect(curate.replyId).not.toBe(calls_[0]!.replyId);
    expect(curate.steps).toBe(2);
    expect(curate.toolCalls).toBe(1);
    expect(curate.outputTokens).toBe(4);
    // 新段从空开始
    const segment = await s.store.currentSegment();
    expect(segment.startReason).toBe('manual');
    expect(await s.store.list({ from: segment.startSeq })).toEqual([]);
  });

  it('请求出错：记 memory_curate.failed，摘要照常、切段照常，结果里没有 memory', async () => {
    const model = scripted(answer('好'), httpError(500, { retryable: false }), answer('摘要'));
    const s = await setup({ model });
    await s.round();

    const done = await s.conversation.compact({ by: alice });

    expect(done.result).toBe('compacted');
    expect(done).not.toHaveProperty('memory');
    expect(model.doStreamCalls).toHaveLength(3);
    expect((await s.store.currentSegment()).priorSummary).toBe('摘要');
    expect(s.logs('memory_curate.failed')).toHaveLength(1);
    expect(s.logs('memory_curate.failed')[0]!.fields).toMatchObject({
      reason: 'manual',
      errorType: 'APICallError 500',
    });
    expect((await s.store.calls()).map((call) => [call.purpose, call.outcome])).toEqual([
      ['reply', 'completed'],
      ['curate', 'failed'],
      ['summary', 'completed'],
    ]);
  });

  it('2 分钟超时：中止整理，按失败处理，摘要照常', async () => {
    const model = scripted(answer('好'), 'hang', answer('摘要'));
    // 首段超时放宽到整理的时限以外
    const s = await setup({ model, timeouts: { firstChunkMs: 600_000, chunkMs: 600_000 } });
    await s.round();
    fakeTimers();

    const compacting = s.conversation.compact({ by: alice });
    await walkUntil(() => model.doStreamCalls.length === 2);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(model.hanging()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(model.hanging()).toBe(false);

    expect((await walkTo(compacting)).result).toBe('compacted');
    expect(model.doStreamCalls).toHaveLength(3);
    expect(s.logs('memory_curate.failed')[0]!.fields).toMatchObject({ errorType: 'TimeoutError' });
    expect((await s.store.calls()).map((call) => [call.purpose, call.outcome])).toEqual([
      ['reply', 'completed'],
      ['curate', 'failed'],
      ['summary', 'completed'],
    ]);
  });

  it('等第一段输出超时：memory_curate.failed 的错误写明是哪种超时、几秒，摘要照常', async () => {
    const model = scripted(answer('好'), 'hang', answer('摘要'));
    const s = await setup({ model, timeouts: { firstChunkMs: 50_000 } });
    await s.round();
    fakeTimers();

    const compacting = s.conversation.compact({ by: alice });
    expect((await walkTo(compacting, model.hanging)).result).toBe('compacted');

    expect(s.logs('memory_curate.failed')[0]!.fields).toMatchObject({
      errorType: 'TimeoutError',
      error: { type: 'TimeoutError', message: '等待模型输出超时：50 秒内没有收到第一段输出' },
    });
    expect((await s.store.calls()).map((call) => [call.purpose, call.outcome])).toEqual([
      ['reply', 'completed'],
      ['curate', 'failed'],
      ['summary', 'completed'],
    ]);
  });

  it('被中止（手动压缩的中止信号）：摘要也不做、不切段；已经做了的记忆改动不撤回', async () => {
    const model = scripted(answer('好'), callingTools(['add_memory', { content: '甲' }]), 'hang');
    const s = await setup({ model });
    await s.round();
    const controller = new AbortController();

    const compacting = s.conversation.compact({ by: alice, abortSignal: controller.signal });
    await vi.waitFor(() => expect(model.doStreamCalls).toHaveLength(3), { interval: 1 });
    controller.abort();
    const done = await compacting;

    expect(done.result).toBe('aborted');
    expect(model.doStreamCalls).toHaveLength(3);
    expect((await s.store.currentSegment()).startReason).toBe('first');
    expect((await s.store.memories()).map((memory) => memory.content)).toEqual(['甲']);
    expect((await s.store.calls()).map((call) => [call.purpose, call.outcome])).toEqual([
      ['reply', 'completed'],
      ['curate', 'aborted'],
    ]);
    expect(s.logs('memory_curate.aborted')).toHaveLength(1);
    expect(s.logs('summary.aborted')).toHaveLength(1);
  });

  it('空闲切段、自动压缩也整理（原因是 idle、compress）', async () => {
    // 两条用户消息隔一分钟：写第二条时就先切段（这一段只有第一条）
    const idle = scripted(answer('完成'), answer('空闲的摘要'));
    const i = await setup({ model: idle, segments: { idleMs: 30 } });
    await vi.waitFor(async () => expect((await i.store.currentSegment()).startReason).toBe('idle'));
    // 之后第二条也空闲太久、又切一次：只看第一次
    const first = (await i.store.calls()).slice(0, 2);
    expect(first.map((call) => [call.purpose, call.summaryReason])).toEqual([
      ['curate', 'idle'],
      ['summary', 'idle'],
    ]);
    expect(requestLinesOf(idle.doStreamCalls[0]).at(-1)).toBe(`user: ${curateIdle}`);

    const compress = scripted(answer('好', 150), answer('完成'), answer('压缩的摘要'));
    const c = await setup({ model: compress, segments: { compressTokens: 100, keepMessages: 1 } });
    await c.round();
    await vi.waitFor(async () =>
      expect((await c.store.currentSegment()).startReason).toBe('compress'),
    );
    expect((await c.store.calls()).map((call) => [call.purpose, call.summaryReason])).toEqual([
      ['reply', undefined],
      ['curate', 'compress'],
      ['summary', 'compress'],
    ]);
    // 范围同摘要：压缩时是 time 早于某一分钟的
    const scope = fixture('summary-scope-before.md').replaceAll('{{time}}', '2026-11-20 09:01');
    expect(requestLinesOf(compress.doStreamCalls[1]).at(-1)).toBe(
      `user: ${fixture('memory-curate.md').replace('{{scope}}', scope)}`,
    );
  });
});

describe('不整理的情况', () => {
  it('curateTools 是空的、和这次的工具没有交集、记忆的开关关着、会话没有 id：只有回复和摘要两次请求', async () => {
    const cases = [
      { curateTools: [] },
      { curateTools: ['lookup_missing'] },
      // 三个记忆工具这次都不发给模型
      { disabledTools: curateNames },
      { memory: false },
      { withId: false },
    ];
    for (const options of cases) {
      const model = scripted(answer('好'), answer('摘要'));
      const s = await setup({ model, memories: ['回答尽量简短'], ...options });
      await s.round();
      const done = await s.conversation.compact({ by: alice });
      expect(done.result).toBe('compacted');
      expect(done).not.toHaveProperty('memory');
      expect(model.doStreamCalls).toHaveLength(2);
      expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'auto' });
      expect((await s.store.calls()).map((call) => call.purpose)).toEqual(['reply', 'summary']);
    }
  });

  it('只允许其中一个时只执行它：被关掉的记忆工具不发给模型，也不执行', async () => {
    const model = scripted(
      answer('好'),
      callingTools(['add_memory', { content: '甲' }], ['delete_memory', { memories: ['#b00001'] }]),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({
      model,
      memories: ['回答尽量简短'],
      curateTools: ['add_memory', 'delete_memory'],
      disabledTools: ['delete_memory'],
    });
    await s.round();
    await s.conversation.compact({ by: alice });
    // delete_memory 不在发给模型的工具里：SDK 当成不存在的工具，不执行
    expect(s.tools.seen.map((entry) => entry.tool)).toEqual(['add_memory']);
    expect(model.doStreamCalls[1]!.tools?.map((tool) => tool.name)).toEqual([
      'lookup',
      'add_memory',
      'update_memory',
    ]);
  });
});

describe('摘要请求带的记忆', () => {
  it('开关开着、有记忆：摘要指令前面是整理之后的记忆那一块，摘要指令多那一句', async () => {
    const model = scripted(
      answer('好'),
      callingTools(['add_memory', { content: '小明希望被称为「明哥」' }]),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({ model, memories: ['回答尽量简短'] });
    await s.round();
    await s.conversation.compact({ by: alice });

    const summary = requestLinesOf(model.doStreamCalls[3]);
    expect(summary.at(-2)).toBe(
      `user: ${block(['#b00001（2026-11-19）回答尽量简短', '#b00002（2026-11-20）小明希望被称为「明哥」'])}`,
    );
    const instruction = summary.at(-1)!;
    expect(instruction).toContain(`\n${memoryNote}\n`);
    // 那一句在「提到人」那一行的下一行（副本里的写法），不留空行
    const lines = instruction.split('\n');
    expect(lines[lines.indexOf(memoryNote) - 1]).toMatch(/^- 提到人时写显示名/);
    expect(lines[lines.indexOf(memoryNote) + 1]).toBe('- 只记事实，不推测；不确定的不写。');
  });

  it('开关开着、没有记忆：不带记忆那一块，摘要指令没有那一句（和去掉这一行的样子逐字相同）', async () => {
    const model = scripted(answer('好'), answer('完成'), answer('摘要'));
    const s = await setup({ model });
    await s.round();
    await s.conversation.compact({ by: alice });

    const summary = requestLinesOf(model.doStreamCalls[2]);
    const instruction = summary.at(-1)!;
    expect(instruction).not.toContain(memoryNote);
    const expected = fixture('summary.md')
      .replace('{{memoryNote}}\n', '')
      .replace('{{scope}}', fixture('summary-scope-idle.md'))
      .replace('{{maxChars}}', '1500');
    expect(instruction).toBe(`user: ${expected}`);
    expect(summary.at(-2)).toMatch(/^assistant: 好/);
  });

  it('开关关着、有记忆：不带记忆，也不带关闭的说明，摘要指令没有那一句', async () => {
    const model = scripted(answer('好'), answer('摘要'));
    const s = await setup({ model, memories: ['回答尽量简短'], memory: false });
    await s.round();
    await s.conversation.compact({ by: alice });

    const summary = requestLinesOf(model.doStreamCalls[1]);
    expect(summary.at(-1)).not.toContain(memoryNote);
    expect(summary.at(-2)).toMatch(/^assistant: 好/);
    expect(summary.join('\n')).not.toContain('<memory>');
  });

  it('整理失败时摘要照样按此刻的记忆带', async () => {
    const model = scripted(answer('好'), httpError(500, { retryable: false }), answer('摘要'));
    const s = await setup({ model, memories: ['回答尽量简短'] });
    await s.round();
    await s.conversation.compact({ by: alice });

    const summary = requestLinesOf(model.doStreamCalls[2]);
    expect(summary.at(-2)).toBe(`user: ${block(['#b00001（2026-11-19）回答尽量简短'])}`);
    expect(summary.at(-1)).toContain(memoryNote);
  });
});

describe('压缩的结果里整理改了几条', () => {
  it('新增、更新、删除各几条；整理没有改动时三项都是 0', async () => {
    const model = scripted(
      answer('好'),
      callingTools(
        ['add_memory', { content: '丙' }],
        ['update_memory', { memory: '#b00001', content: '甲改' }],
        ['delete_memory', { memories: ['#b00002'] }],
      ),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({ model, memories: ['甲', '乙'] });
    await s.round();

    const done = await s.conversation.compact({ by: alice });

    expect(done.result === 'compacted' && done.memory).toEqual({
      added: 1,
      updated: 1,
      deleted: 1,
    });

    const quiet = scripted(answer('好'), answer('完成'), answer('摘要'));
    const q = await setup({ model: quiet, memories: ['甲'] });
    await q.round();
    const none = await q.conversation.compact({ by: alice });
    expect(none.result === 'compacted' && none.memory).toEqual({
      added: 0,
      updated: 0,
      deleted: 0,
    });
  });

  it('改成和原来一样的内容（只有改动的时间变了）也算更新一条', async () => {
    const model = scripted(
      answer('好'),
      callingTools(['update_memory', { memory: '#b00001', content: '甲' }]),
      answer('完成'),
      answer('摘要'),
    );
    const s = await setup({ model, memories: ['甲'] });
    await s.round();

    const done = await s.conversation.compact({ by: alice });

    expect((await s.store.memories())[0]).toMatchObject({
      content: '甲',
      updatedAt: '2026-11-20T02:00:00.000Z',
    });
    expect(done.result === 'compacted' && done.memory).toEqual({
      added: 0,
      updated: 1,
      deleted: 0,
    });
  });
});
