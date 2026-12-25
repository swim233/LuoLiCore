import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  defineTool,
  installTools,
  runWorker,
  TextAndImages,
  ToolError,
  type PromptSource,
  type ToolContext,
  type ToolDefinition,
  type Trigger,
  type WorkerAttempt,
  type WorkerOverflow,
  type WorkerWatcher,
} from './index.js';
import { PromptFileError } from './prompt-files.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  answer as answerWith,
  fixedSettings,
  gate,
  hangUntilAbort,
  contentFiltered,
  filteredInStream,
  httpError,
  logsOf,
  promptOf,
  readAll,
  recordingLogger,
  textParts,
  toolCall,
  finish,
  unauthorized,
  until,
  usage,
  type StreamPart,
} from './test-kit.js';

// worker（worker.ts）：另开的一次多步请求，做完只交回结论。看的是 mock 模型实际收到的请求、交回的结果、存储里记下的账。
// 提示词用测试自己的固定副本；工具是测试里的假工具

// 固定时区（时间按本机时区写）与时钟：上海时间 2026-12-22（周二）16:40
let originalTz: string | undefined;
beforeAll(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});
const now = new Date('2026-12-22T08:40:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now });
});
afterEach(() => {
  vi.useRealTimers();
});

const minute = 60_000;
const persona = '不该出现的人设';
const triggers: readonly Trigger[] = [{ author: { id: '7', name: 'Alice' }, messageId: 'm1' }];

// ---- 模型的输出 ----

/** 每一步报的用量：输入 100（命中 60）、输出 20（下面断言记账的数） */
const used = usage({ input: 100, output: 20, cacheRead: 60 });
const answer = (text: string) => answerWith(text, used);
const calls = (...parts: StreamPart[][]): StreamPart[] => [
  ...parts.flat(),
  finish('tool-calls', used),
];

/** 一次请求的结果：正常输出这些段；请求就报错；什么都不输出直到被中止；输出这些段以后不再输出，或者连接断开 */
type Attempt = StreamPart[] | Error | 'hang' | { parts: StreamPart[]; then: 'hang' | Error };

/** 依次处理每次请求 */
function scripted(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const next = attempts[index++];
      if (next === undefined) throw new Error('mock 模型没有更多脚本');
      if (next instanceof Error) throw next;
      if (next === 'hang') return { stream: hangUntilAbort([], abortSignal) };
      if (Array.isArray(next)) return { stream: simulateReadableStream({ chunks: next }) };
      const { parts, then } = next;
      if (then === 'hang') return { stream: hangUntilAbort(parts, abortSignal) };
      let sent = 0;
      const stream = new ReadableStream<StreamPart>({
        pull(controller) {
          if (sent < parts.length) controller.enqueue(parts[sent++]!);
          else controller.error(then);
        },
      });
      return { stream };
    },
  });
}

/**
 * 用假时钟时，等到 check 成立：一毫秒一毫秒地走（mock 模型吐每一段都要一个定时器）。之后再用 clockTo 拨到时限。
 * 拨之前要等的那件事已经发生：等工具时等它真的开始执行，模型收到请求还不够，机器忙时工具开始得晚
 */
async function walkUntil(check: () => boolean): Promise<void> {
  while (!check()) {
    await vi.advanceTimersByTimeAsync(1);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** 等到模型收到第 count 次请求（等输出的定时器在那之前就定好了） */
const requested = (model: MockLanguageModelV4, count: number) =>
  walkUntil(() => model.doStreamCalls.length >= count);

/** 把假时钟拨到开始以后 ms 毫秒。时限的定时器可能晚定下几毫秒，前后留出一秒，不卡在正好的那一刻 */
const clockTo = (ms: number) => vi.advanceTimersByTimeAsync(now.getTime() + ms - Date.now());
const second = 1000;

// ---- 测试用的工具 ----

/** 一个工具：记下每次拿到的参数和上下文，结果由 run 给（默认是「名字 的结果」） */
function tool(
  name: string,
  run: (ctx: ToolContext) => unknown = () => `${name} 的结果`,
): { definition: ToolDefinition; received: ToolContext[] } {
  const received: ToolContext[] = [];
  const definition = defineTool({
    name,
    description: `工具 ${name}`,
    input: z.object({ q: z.string().optional() }),
    async execute(_input, ctx) {
      received.push(ctx);
      return run(ctx);
    },
  });
  return { definition, received };
}

/** 带一张图片的结果 */
const picture = () =>
  new TextAndImages({
    text: '一张图',
    images: [
      {
        data: new Uint8Array([
          ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
          ...[0, 0, 0, 9, 0, 0, 0, 9, 8, 6, 0, 0, 0],
        ]),
        mediaType: 'image/png',
      },
    ],
  });

/**
 * 旁听一个 worker，记下各步写回给模型的那几次请求里收到的：思考、文字、调用各一行，调用后面是它的结果（没有做完时没有）
 */
function listener(): {
  watcher: WorkerWatcher;
  heard: Array<[step: number, ...lines: string[]]>;
  begun: number[];
} {
  const begun: number[] = [];
  const heard: Array<[step: number, ...lines: string[]]> = [];
  const linesOf = new Map<WorkerAttempt, Map<string, string>>();
  const watcher: WorkerWatcher = {
    begin: (step) => void begun.push(step),
    attempt() {
      const lines = new Map<string, string>();
      const attempt: WorkerAttempt = (chunk) => {
        if (chunk.type === 'text-delta') lines.set('文字', chunk.delta);
        if (chunk.type === 'reasoning-delta') lines.set('思考', chunk.delta);
        if (chunk.type === 'tool-input-available' || chunk.type === 'tool-input-error') {
          lines.set(chunk.toolCallId, chunk.toolName);
        }
        if (chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error') {
          const result = 'output' in chunk ? JSON.stringify(chunk.output) : chunk.errorText;
          const name = lines.get(chunk.toolCallId)!.split('：')[0];
          lines.set(chunk.toolCallId, `${name}：${result}`);
        }
      };
      linesOf.set(attempt, lines);
      return attempt;
    },
    done(step, kept) {
      heard.push([step, ...kept.flatMap((attempt) => [...linesOf.get(attempt)!.values()])]);
    },
  };
  return { watcher, heard, begun };
}

async function setup({
  model,
  tools = [],
  instructions = '查清楚甲',
  timeoutMs = 10 * minute,
  timeouts = {},
  maxRetries = 0,
  promptSource = testPrompts(persona),
  abortSignal,
  overflow,
  watcher,
}: {
  model: Parameters<typeof fixedSettings>[0]['model'];
  tools?: ToolDefinition[];
  instructions?: string;
  timeoutMs?: number;
  timeouts?: { firstChunkMs?: number; chunkMs?: number; toolMs?: number };
  maxRetries?: number;
  promptSource?: PromptSource;
  abortSignal?: AbortSignal;
  overflow?: WorkerOverflow;
  watcher?: WorkerWatcher;
}) {
  const listening = listener();
  const storage = createMemoryStorage();
  const id = await storage.createConversation({ platform: 'web', title: '不该出现的标题' });
  await storage.addMemory({
    conversationId: id,
    content: '不该出现的记忆',
    by: 'panel',
    at: '2026-12-01T00:00:00.000Z',
  });
  const store = await storage.openConversation(id);
  const { logger, entries } = recordingLogger();
  const worker = runWorker({
    conversation: { id, title: '不该出现的标题' },
    replyId: 'reply-1',
    triggers,
    store,
    settings: {
      model,
      maxRetries,
      timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, toolMs: 60_000, ...timeouts },
    },
    prompts: promptSource,
    instructions,
    tools: installTools(tools, {}).tools,
    timeoutMs,
    now,
    fileStore: createMemoryFileStore(),
    logger,
    workerId: 'worker-1',
    ...(abortSignal ? { abortSignal } : {}),
    ...(overflow ? { overflow } : {}),
    watcher: watcher ?? listening.watcher,
  });
  const { heard, begun } = listening;
  return { worker, store, entries, conversationId: id, heard, begun };
}

const systemText = fixture('worker.md').replace('{{maxChars}}', '2000');
const inputText = (instructions: string) =>
  fixture('worker-input.md')
    .replace('{{time}}', '2026-12-22 16:40（周二）')
    .replace('{{instructions}}', instructions);

describe('worker 的请求', () => {
  it('instructions 是 worker 的指令，一条 user 消息是现在的时间和工作说明（原样）；不带人设、记忆、标题、会话请求头；工具照给的次序，auto', async () => {
    const model = scripted(answer('甲是乙'));
    const instructions = '查清楚甲。\n<message>原样</message> {{time}}';
    const { worker } = await setup({
      model,
      tools: [tool('beta').definition, tool('alpha').definition],
      instructions,
    });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'completed',
      conclusion: '甲是乙',
      usage: { input: 100, output: 20, total: 120, cacheRead: 60 },
    });
    expect(model.doStreamCalls).toHaveLength(1);
    const [call] = model.doStreamCalls;
    expect(call!.prompt).toEqual([
      { role: 'system', content: systemText },
      { role: 'user', content: [{ type: 'text', text: inputText(instructions) }] },
    ]);
    expect(JSON.stringify(call!.prompt)).not.toContain('不该出现');
    expect((call!.tools ?? []).map(({ name }) => name)).toEqual(['beta', 'alpha']);
    expect(call!.toolChoice).toEqual({ type: 'auto' });
    expect(Object.keys(call!.headers ?? {}).map((name) => name.toLowerCase())).not.toContain(
      'x-session-id',
    );
  });

  it('多步：同一步的几个工具同时执行，结果带进下一次请求；结论是最后一步的文字，前面几步的不算', async () => {
    const both = gate();
    let running = 0;
    const wait = async () => {
      if (++running === 2) both.open();
      await both.wait();
      return `第 ${running} 个`;
    };
    const [alpha, beta] = [tool('alpha', wait), tool('beta', wait)];
    const model = scripted(
      calls(textParts('先查一下'), toolCall('alpha'), toolCall('beta')),
      answer('  结论\n'),
    );
    const { worker } = await setup({ model, tools: [alpha.definition, beta.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '结论' });
    expect(promptOf(model, 1).map(({ role }) => role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ]);
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('第 2 个');
  });

  it('工具拿到的是派它的那次回复的 id、会话、触发者，用途是 worker；工具报错时她看得到、接着做', async () => {
    const alpha = tool('alpha', () => {
      throw new ToolError('查不到');
    });
    const model = scripted(calls(toolCall('alpha')), answer('没有查到'));
    const { worker, conversationId } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '没有查到' });
    expect(alpha.received[0]).toMatchObject({
      replyId: 'reply-1',
      conversation: { id: conversationId, title: '不该出现的标题' },
      triggers,
      purpose: 'worker',
    });
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('查不到');
  });
});

describe('上限', () => {
  it('第 100 步是收尾步：不许调用工具，末尾加一句；之后不再请求，结论照常', async () => {
    const alpha = tool('alpha');
    const model = scripted(
      ...Array.from({ length: 99 }, (_, i) => calls(toolCall('alpha', {}, `call-${i}`))),
      answer('只查到一半'),
    );
    const { worker, store, entries } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只查到一半' });
    expect(model.doStreamCalls).toHaveLength(100);
    expect(model.doStreamCalls[98]!.toolChoice).toEqual({ type: 'auto' });
    expect(promptOf(model, 98).at(-1)!.role).toBe('tool');
    expect(model.doStreamCalls[99]!.toolChoice).toEqual({ type: 'none' });
    expect(
      promptOf(model, 99)
        .slice(-2)
        .map(({ role }) => role),
    ).toEqual(['tool', 'user']);
    expect((model.doStreamCalls[99]!.tools ?? []).map(({ name }) => name)).toEqual(['alpha']);
    expect(await store.calls()).toMatchObject([{ steps: 100, toolCalls: 99 }]);
    expect(logsOf(entries, 'worker.limit').map(({ fields }) => fields)).toMatchObject([
      { reason: 'steps', step: 100 },
    ]);
  });

  it('过了总时限：下一步是收尾步', async () => {
    const alpha = tool('alpha', () => {
      vi.setSystemTime(now.getTime() + 10 * minute);
      return '很慢的结果';
    });
    const model = scripted(calls(toolCall('alpha')), answer('只查到一半'));
    const { worker, entries } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只查到一半' });
    expect(model.doStreamCalls[0]!.toolChoice).toEqual({ type: 'auto' });
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'none' });
    expect(
      promptOf(model, 1)
        .slice(-2)
        .map(({ role }) => role),
    ).toEqual(['tool', 'user']);
    expect(logsOf(entries, 'worker.limit')[0]!.fields).toMatchObject({ reason: 'time', step: 2 });
  });

  it('过了总时限再加 2 分钟还没结束：中止执行中的工具，按失败算；差一点时还在做', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const alpha = tool('alpha', () => new Promise(() => {}));
    const model = scripted(calls(toolCall('alpha')));
    const { worker, store } = await setup({
      model,
      tools: [alpha.definition],
      timeouts: { toolMs: 60 * minute },
    });
    let settled = false;
    void worker.then(() => (settled = true));
    await walkUntil(() => alpha.received.length === 1);

    await clockTo(12 * minute - second);
    expect(alpha.received[0]!.abortSignal.aborted).toBe(false);
    expect(settled).toBe(false);
    await clockTo(12 * minute + second);

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'failed',
      reason: '执行超过 12 分钟的时限',
    });
    expect(alpha.received[0]!.abortSignal.aborted).toBe(true);
    expect(await store.calls()).toMatchObject([{ purpose: 'worker', outcome: 'failed' }]);
  });
});

describe('超长的结论', () => {
  const long = '长'.repeat(2001);

  it('请它改短一次就合格：接着前面的消息请求，末尾一条写着共多少字、上限是多少；记账只有一行，用量是两次之和', async () => {
    const alpha = tool('alpha');
    const model = scripted(calls(toolCall('alpha')), answer(long), answer('短'));
    const { worker, store, heard } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'completed',
      conclusion: '短',
      usage: { input: 300, output: 60, total: 360, cacheRead: 180 },
    });
    expect(heard).toEqual([
      [1, 'alpha："alpha 的结果"'],
      [2, long],
      [3, '短'],
    ]);
    const before = promptOf(model, 1);
    expect(promptOf(model, 2)).toEqual([
      ...before,
      { role: 'assistant', text: long },
      { role: 'user', text: expect.stringMatching(/2001.*2000/) as string },
    ]);
    expect(await store.calls()).toMatchObject([
      {
        purpose: 'worker',
        replyId: 'worker-1',
        outcome: 'completed',
        steps: 3,
        toolCalls: 1,
        inputTokens: 300,
        cacheReadTokens: 180,
        outputTokens: 60,
      },
    ]);
  });

  it('改了两次仍超长：不再请求，留前 2000 字并注明；不从网址中间切开', async () => {
    const url = 'https://vite.dev/blog/announcing-vite8';
    const kept = `${'长'.repeat(1990)}（见 `;
    const model = scripted(
      answer(long),
      answer(long),
      answer(`${kept}${url}/a-very-long-path-that-does-not-fit-in-what-is-left）${long}`),
    );
    const { worker, store } = await setup({ model });

    const result = await worker;
    expect(result.outcome).toBe('completed');
    const conclusion = result.outcome === 'completed' ? result.conclusion : '';
    expect(conclusion.split('\n')).toEqual([kept.trimEnd(), expect.stringMatching(/^（.+）$/)]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(await store.calls()).toHaveLength(1);
  });

  it.each([
    ['正好 2000 个汉字', '长'.repeat(2000)],
    [
      '大段英文原句和网址，字符数是上限的四倍多',
      '原文：“Vite 8 ships with Rolldown as its single bundler.”（https://vite.dev/blog/announcing-vite8）\n'.repeat(
        90,
      ),
    ],
  ])('不算超长：%s', async (_name, whole) => {
    const text = whole.trim();
    const model = scripted(answer(text));
    const { worker } = await setup({ model });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: text });
  });

  it('一整串没有空格的字符也有上限：超过 2 万个字符算超长，截断时从中间切', async () => {
    const blob = 'x'.repeat(20_001);
    const model = scripted(answer(blob), answer(blob), answer(blob));
    const { worker } = await setup({ model });

    const result = await worker;
    expect(promptOf(model, 1).at(-1)!.text).toMatch(/2001.*2000/);
    expect(result).toMatchObject({
      outcome: 'completed',
      conclusion: expect.stringMatching(/^x{20000}\n（.+）$/) as string,
    });
  });

  it('改短时已经到了上限：不许调用工具，末尾仍是请它缩短的那一句，不再加收尾的', async () => {
    const model = scripted(answer(long), answer('短'));
    const original = model.doStream.bind(model);
    let requests = 0;
    model.doStream = async (options) => {
      if (++requests === 1) vi.setSystemTime(now.getTime() + 10 * minute);
      return original(options);
    };
    const { worker } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '短' });
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'none' });
    expect(promptOf(model, 1).map(({ role }) => role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(promptOf(model, 1).at(-1)!.text).toContain('2001');
  });
});

describe('放不下的内容能存到别处', () => {
  const long = (character: string) => character.repeat(2001);
  const cut = () => httpError(200, { retryable: false });
  /** 存的那几份记在 saved 里；run 是存的时候做的 */
  function elsewhere(run: () => void = () => {}) {
    const saved: string[] = [];
    const overflow: WorkerOverflow = {
      note: '- 放不下的存起来。',
      shorten: '放不下的先存',
      save: async (conclusion) => (saved.push(conclusion), run(), '全文在甲处'),
    };
    return { saved, overflow };
  }

  it('指令末尾接一句，请它改短时多说半句；改短了的不存', async () => {
    const { saved, overflow } = elsewhere();
    const model = scripted(answer(long('一')), answer('短'));
    const { worker } = await setup({ model, tools: [tool('alpha').definition], overflow });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '短' });
    expect(promptOf(model, 0)[0]!.text).toBe(`${systemText}\n- 放不下的存起来。`);
    expect(promptOf(model, 1).at(-1)!.text).toMatch(/2001.*请缩短后重新输出全文；放不下的先存。$/);
    expect(saved).toEqual([]);
  });

  it.each<[string, Attempt[], string]>([
    ['改了两次仍超长', [answer(long('二')), answer(long('三'))], '三'],
    ['改短没做成', [answer(long('二')), cut(), cut(), cut()], '二'],
  ])('%s：存手里完整的那份，不多请求；末尾写明在哪里', async (_name, attempts, character) => {
    const { saved, overflow } = elsewhere();
    const model = scripted(answer(long('一')), ...attempts, answer('不该请求'));
    const { worker } = await setup({ model, tools: [tool('alpha').definition], overflow });

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: `${character.repeat(2000)}\n（结论过长，后文已省略，全文在甲处）`,
    });
    expect(saved).toEqual([long(character)]);
    expect(model.doStreamCalls).toHaveLength(1 + attempts.length);
  });

  it('改短时到了硬时限：照样存，算完成', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const { saved, overflow } = elsewhere();
    const model = scripted(answer(long('一')), 'hang', answer('不该请求'));
    const { worker } = await setup({
      model,
      tools: [tool('alpha').definition],
      timeouts: { firstChunkMs: 60 * minute },
      overflow,
    });
    await requested(model, 2);
    await clockTo(12 * minute + second);

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: expect.stringContaining('全文在甲处') as string,
    });
    expect(saved).toEqual([long('一')]);
    expect(model.doStreamCalls).toHaveLength(2);
  });

  it('存的时候出错：只截断，仍算完成；日志有一行', async () => {
    const { overflow } = elsewhere(() => {
      throw new Error('磁盘满了');
    });
    const model = scripted(...['一', '二', '三'].map((character) => answer(long(character))));
    const { worker, entries } = await setup({ model, overflow });

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: `${'三'.repeat(2000)}\n（结论过长，后文已省略）`,
    });
    expect(logsOf(entries, 'worker.overflow_failed')).toMatchObject([
      { level: 'warn', fields: { replyId: 'worker-1', errorType: 'Error' } },
    ]);
  });

  it('请它改短的这一次不许调用工具（过了总时限、到了最后一步）：不说那半句', async () => {
    const { overflow } = elsewhere();
    const alpha = tool('alpha');
    const late = scripted(answer(long('一')), answer('短'));
    const original = late.doStream.bind(late);
    late.doStream = async (options) => {
      if (late.doStreamCalls.length === 0) vi.setSystemTime(now.getTime() + 10 * minute);
      return original(options);
    };
    await (
      await setup({ model: late, tools: [alpha.definition], overflow })
    ).worker;
    vi.setSystemTime(now);
    const steps = scripted(
      ...Array.from({ length: 98 }, () => calls(toolCall('alpha'))),
      answer(long('一')),
      answer('短'),
    );
    await (
      await setup({ model: steps, tools: [alpha.definition], overflow })
    ).worker;

    for (const model of [late, steps]) {
      const last = model.doStreamCalls.length - 1;
      expect(model.doStreamCalls[last]!.toolChoice).toEqual({ type: 'none' });
      expect(promptOf(model, last).at(-1)!.text).toMatch(/2001.*请缩短后重新输出全文。$/);
    }
  });
});

describe('没做成', () => {
  it('模型接口报错：失败，原因只有状态码，不带服务端说的话；记账一行', async () => {
    const model = scripted(
      new APICallError({
        message: '服务端说的话 sk-secret',
        url: 'https://example.invalid/v1',
        requestBodyValues: {},
        statusCode: 403,
        isRetryable: false,
      }),
    );
    const { worker, store, entries } = await setup({ model });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'failed',
      reason: '请求模型失败（状态码 403）',
    });
    expect(await store.calls()).toMatchObject([{ purpose: 'worker', outcome: 'failed' }]);
    expect(logsOf(entries, 'worker.failed')).toHaveLength(1);
  });

  it('开始返回以后连接断了：原因不写成功的状态码', async () => {
    // 真的 provider：吐一段以后响应体出错，抛的错误带着 200
    const chunk = {
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'm',
      choices: [{ index: 0, delta: { role: 'assistant', content: '半截' }, finish_reason: null }],
    };
    const model = createModel({
      baseURL: 'http://mock.test/v1',
      apiKey: 'sk-test',
      modelId: 'm',
      fetch: async () => {
        let sent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent) return controller.error(new TypeError('terminated'));
            sent = true;
            controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const { worker, entries } = await setup({ model, maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'failed', reason: '请求模型失败' });
    // 详情在日志里照旧有
    expect(logsOf(entries, 'worker.failed')[0]!.fields).toMatchObject({
      error: { statusCode: 200 },
    });
  });

  it('输出途中一直出错、重试用完：错误带着成功的状态码时同样不写', async () => {
    const broken = (): StreamPart[] => [
      ...textParts('半截'),
      { type: 'error', error: httpError(200, { retryable: true }) },
    ];
    const { worker, store } = await setup({
      model: scripted(...Array.from({ length: 6 }, broken)),
      maxRetries: 1,
    });

    expect(await worker).toMatchObject({ outcome: 'failed', reason: '请求模型失败' });
    expect(await store.calls()).toMatchObject([{ outcome: 'failed', attempts: 6 }]);
  });

  it('连不上的可以重试：重试次数照设置，成功了照常；一行记账里写着请求了几次', async () => {
    const model = scripted(httpError(503), answer('好了'));
    const { worker, store } = await setup({ model, maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '好了' });
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', attempts: 2 }]);
  });

  it('等第一段超时：失败，原因写明', async () => {
    const model = scripted('hang', 'hang', 'hang');
    const { worker, store } = await setup({ model, timeouts: { firstChunkMs: 20 } });

    const result = await worker;
    expect(result).toMatchObject({ outcome: 'failed', reason: expect.stringContaining('超时') });
    expect(await store.calls()).toMatchObject([{ outcome: 'failed' }]);
  });

  it('最后一步没有文字：失败，原因是「未给出结论」', async () => {
    const model = scripted([finish('stop', used)]);
    const { worker, store, entries } = await setup({ model });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'failed',
      reason: '未给出结论',
    });
    expect(await store.calls()).toMatchObject([{ outcome: 'empty', inputTokens: 100 }]);
    expect(logsOf(entries, 'worker.failed')[0]!.fields).toMatchObject({ empty: true });
  });

  it('提示词文件有误：不发请求，不记模型调用', async () => {
    const model = scripted();
    const { worker, store } = await setup({
      model,
      promptSource: {
        load: async () => {
          throw new PromptFileError([{ file: 'worker.md', problems: ['文件不存在'] }]);
        },
      },
    });

    expect(await worker).toMatchObject({ outcome: 'failed', reason: '提示词文件有误' });
    expect(model.doStreamCalls).toHaveLength(0);
    expect(await store.calls()).toEqual([]);
  });

  it('中止：执行中的工具收到中止，结果是 aborted，记账和日志都是中止', async () => {
    const controller = new AbortController();
    const alpha = tool('alpha', () => new Promise(() => {}));
    const model = scripted(calls(toolCall('alpha')));
    const { worker, store, entries, heard } = await setup({
      model,
      tools: [alpha.definition],
      abortSignal: controller.signal,
    });
    await until(() => alpha.received.length === 1);
    controller.abort();

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'aborted' });
    expect(heard).toEqual([[1, 'alpha']]);
    expect(alpha.received[0]!.abortSignal.aborted).toBe(true);
    expect(await store.calls()).toMatchObject([{ purpose: 'worker', outcome: 'aborted' }]);
    expect(logsOf(entries, 'worker.aborted')).toHaveLength(1);
    expect(logsOf(entries, 'worker.failed')).toHaveLength(0);
  });

  it('开始前就中止了：不发请求', async () => {
    const model = scripted();
    const { worker } = await setup({ model, abortSignal: AbortSignal.abort() });

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'aborted' });
    expect(model.doStreamCalls).toHaveLength(0);
  });
});

it.each<[string, () => WorkerWatcher]>([
  [
    '每一步、每一次请求开始时',
    () => ({
      begin: () => {
        throw new Error('思考里的私密内容');
      },
      attempt: () => {
        throw new Error('思考里的私密内容');
      },
      done: () => {},
    }),
  ],
  [
    '收到一段、走完一步',
    () => ({
      begin: () => {},
      attempt: () => () => {
        throw new Error('思考里的私密内容');
      },
      done: () => {
        throw new Error('思考里的私密内容');
      },
    }),
  ],
])('旁听出错（%s）：照常做完；只记一行日志，不带内容', async (_name, watcher) => {
  const alpha = tool('alpha');
  const model = scripted(calls(toolCall('alpha')), answer('查到了'));
  const { worker, entries } = await setup({
    model,
    tools: [alpha.definition],
    watcher: watcher(),
  });

  expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '查到了' });
  expect(logsOf(entries, 'worker.watch_failed')).toMatchObject([
    {
      level: 'error',
      fields: { replyId: 'worker-1', parentReplyId: 'reply-1', errorType: 'Error' },
    },
  ]);
  expect(JSON.stringify(entries)).not.toContain('私密');
});

describe('断了接着做', () => {
  /** 连接断开：开始返回以后断的，错误带着成功的状态码，SDK 不重试 */
  const cut = () => httpError(200, { retryable: false });
  const thinking = (text: string): StreamPart[] => [
    { type: 'reasoning-start', id: 'r' },
    { type: 'reasoning-delta', id: 'r', delta: text },
    { type: 'reasoning-end', id: 'r' },
  ];
  const badChunk: StreamPart = { type: 'error', error: new Error('有一段坏了') };
  /** 输出一半就出错 */
  const half = (mark = '') => [
    ...thinking(`${mark}半截思考`),
    ...textParts(`${mark}半截`),
    badChunk,
  ];
  const interruptedText =
    '模型服务多次中断，这一步不能再调用工具。请根据已有的结果写出结论，并写明未完成的部分。';
  const limitText =
    '已达到时间或步数的上限，这一步不能再调用工具。请根据已有的结果写出结论，并写明未完成的部分。';
  const timeouts = { firstChunkMs: 40, chunkMs: 40 };
  const twoSteps = () => [calls(toolCall('alpha')), calls(toolCall('beta'))];
  const promptAt = (model: MockLanguageModelV4, call: number) => model.doStreamCalls[call]!.prompt;

  it.each<[string, Attempt[], string]>([
    ['一直没有输出', ['hang'], 'TimeoutError'],
    [
      '输出到一半停住',
      [{ parts: [...thinking('半截思考'), ...textParts('半截')], then: 'hang' }],
      'TimeoutError',
    ],
    [
      '连接断开，工具调用已经收全',
      [{ parts: [...thinking('半截思考'), ...toolCall('alpha', {}, 'lost')], then: cut() }],
      'APICallError 200',
    ],
    ['能重试的错误，重试也用完了', [httpError(503), httpError(503)], 'APICallError 503'],
    ['连不上，重试也用完了', [httpError(), httpError()], 'APICallError'],
    [
      '输出途中一直出错，重试也用完了',
      [
        [...textParts('半截'), badChunk],
        [...toolCall('alpha', {}, 'lost'), badChunk],
      ],
      'Error',
    ],
    ['输出途中出错，重来时连不上', [half(), httpError(503), httpError(503)], 'APICallError 503'],
    ['输出途中出错，重来时一直没有输出', [half(), 'hang'], 'TimeoutError'],
  ])(
    '断在第 3 步（%s）：同样的消息再请求一次，做完；前两步的工具不重做',
    async (_name, broken, errorType) => {
      const [alpha, beta] = [tool('alpha'), tool('beta')];
      const model = scripted(...twoSteps(), ...broken, answer('查到了'));
      const { worker, store, entries, heard, begun } = await setup({
        model,
        tools: [alpha.definition, beta.definition],
        timeouts,
        maxRetries: 1,
      });

      expect(await worker).toEqual({
        workerId: 'worker-1',
        outcome: 'completed',
        conclusion: '查到了',
        usage: { input: 300, output: 60, total: 360, cacheRead: 180 },
      });
      const requests = 3 + broken.length;
      expect(model.doStreamCalls).toHaveLength(requests);
      expect(promptAt(model, requests - 1)).toEqual(promptAt(model, 2));
      expect(model.doStreamCalls.at(-1)!.toolChoice).toEqual({ type: 'auto' });
      expect([alpha.received, beta.received].map(({ length }) => length)).toEqual([1, 1]);
      // 旁听到的和写回给模型的一致：作废的半截不在里面
      expect(begun).toEqual([1, 2, 3, 3]);
      expect(heard).toEqual([
        [1, 'alpha："alpha 的结果"'],
        [2, 'beta："beta 的结果"'],
        [3, '查到了'],
      ]);
      expect(await store.calls()).toMatchObject([
        { outcome: 'completed', attempts: requests, steps: 3, inputTokens: 300, outputTokens: 60 },
      ]);
      // 日志页靠这几项认行：parentReplyId 归到派它的回复，error 的 message 是原因
      expect(logsOf(entries, 'worker.interrupted')).toMatchObject([
        {
          level: 'warn',
          fields: {
            replyId: 'worker-1',
            parentReplyId: 'reply-1',
            interruption: 1,
            step: 3,
            errorType,
            error: { message: expect.any(String) as string },
          },
        },
      ]);
      expect(logsOf(entries, 'worker.failed')).toHaveLength(0);
    },
  );

  it.each<[string, () => Attempt, object]>([
    ['请求阶段', () => httpError(503), { requestRetries: 2, streamRetries: 0 }],
    ['输出途中', () => [...textParts('半截'), badChunk], { requestRetries: 0, streamRetries: 2 }],
  ])('接着请求时重试的次数重新数（%s）', async (_name, broken, retries) => {
    const model = scripted(broken(), broken(), broken(), answer('好了'));
    const { worker, entries } = await setup({ model, maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '好了' });
    expect(logsOf(entries, 'model.attempt').map(({ fields }) => fields.willRetry ?? 'ok')).toEqual([
      true,
      false,
      true,
      'ok',
    ]);
    expect(logsOf(entries, 'worker.end')[0]!.fields).toMatchObject({ attempts: 4, ...retries });
  });

  it('断的那一步已经创建了任务：不重做，调用、结果和这一步的思考都在接着请求的消息里', async () => {
    const [alpha, create] = [tool('alpha'), tool('create', () => '已创建任务 #3')];
    const wrong = tool('wrong', () => {
      throw new ToolError('时间不对');
    });
    const model = scripted(
      calls(toolCall('alpha')),
      // 有一段坏了，后面仍正常结束：SDK 照样执行工具
      [
        ...thinking('想好了'),
        badChunk,
        ...toolCall('create'),
        ...toolCall('wrong'),
        finish('tool-calls', used),
      ],
      calls(toolCall('alpha', {}, 'again')),
      answer('已创建任务 #3'),
    );
    const { worker, store, entries, heard } = await setup({
      model,
      tools: [alpha.definition, create.definition, wrong.definition],
    });

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: '已创建任务 #3',
      usage: { input: 400, output: 80 },
    });
    expect(create.received).toHaveLength(1);
    expect(wrong.received).toHaveLength(1);
    expect(heard.slice(1, 3)).toEqual([
      [2, '想好了', 'create："已创建任务 #3"', 'wrong：时间不对'],
      [3, 'alpha："alpha 的结果"'],
    ]);
    const [first, second, third] = [promptAt(model, 1), promptAt(model, 2), promptAt(model, 3)];
    expect(second.slice(0, first.length)).toEqual(first);
    expect(second.slice(first.length)).toMatchObject([
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '想好了' },
          { type: 'tool-call', toolCallId: 'call-create', toolName: 'create', input: {} },
          { type: 'tool-call', toolCallId: 'call-wrong', toolName: 'wrong', input: {} },
        ],
      },
      {
        role: 'tool',
        content: [
          { toolCallId: 'call-create', output: { type: 'text', value: '已创建任务 #3' } },
          { toolCallId: 'call-wrong', output: { type: 'error-text', value: '时间不对' } },
        ],
      },
    ]);
    expect(third.slice(0, second.length)).toEqual(second);
    // 断的那一步算走过的一步，之后的接着数
    expect(await store.calls()).toMatchObject([{ attempts: 4, steps: 4, toolCalls: 4 }]);
    expect((await store.toolCalls()).map(({ tool: name, step }) => [name, step])).toEqual([
      ['alpha', 1],
      ['create', 2],
      ['wrong', 2],
      ['alpha', 3],
    ]);
    expect(logsOf(entries, 'worker.interrupted')[0]!.fields).toMatchObject({ step: 2 });
  });

  it('断的那一步里执行了的工具，写进消息的样子和正常做完的一步相同：文字、报错、不合规的调用、图片', async () => {
    const step = (...first: StreamPart[]): StreamPart[] => [
      ...first,
      ...thinking('想好了'),
      ...textParts('先查一下'),
      ...toolCall('alpha', { q: '甲' }),
      ...toolCall('wrong'),
      ...toolCall('alpha', { q: 3 }, 'invalid'),
      ...toolCall('nope'),
      ...toolCall('picture'),
      finish('tool-calls', used),
    ];
    const run = async (...attempts: StreamPart[][]) => {
      const model = scripted(...attempts, answer('好'));
      const { worker, store } = await setup({
        model,
        tools: [
          tool('alpha', () => ({ 结果: ['一', '二'] })).definition,
          tool('wrong', () => {
            throw new ToolError('时间不对');
          }).definition,
          tool('picture', picture).definition,
        ],
        maxRetries: attempts.length - 1,
      });
      expect(await worker).toMatchObject({ outcome: 'completed' });
      expect(await store.calls()).toMatchObject([
        { attempts: attempts.length + 1, steps: 2, toolCalls: 5 },
      ]);
      return promptAt(model, attempts.length);
    };

    const normal = await run(step());
    expect(JSON.stringify(normal)).toContain('image/png');
    expect(await run(step(badChunk))).toEqual(normal);
    // 前面重来过两次：作废的那几次输出的都不留
    expect(await run(half('甲的'), half('乙的'), step(badChunk))).toEqual(normal);
  });

  it.each<[string, StreamPart[][]]>([
    ['', []],
    ['；前面重来过的那次输出的不留', [half()]],
  ])(
    '断的那一步派了两个工具，一个做完、一个没做完：做完的带结果，没做完的收到中止、结果写「工具调用未完成」，都不重做%s',
    async (_name, before) => {
      const fast = tool('fast');
      const slow = tool('slow', () => new Promise(() => {}));
      const model = scripted(
        ...before,
        // 工具开始执行以后这次请求又出错，重来的那次一直没有输出
        [...calls(thinking('想好了'), toolCall('fast'), toolCall('slow')), badChunk],
        'hang',
        answer('只做完一个'),
      );
      const { worker, heard } = await setup({
        model,
        tools: [fast.definition, slow.definition],
        timeouts,
        maxRetries: before.length + 1,
      });

      expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只做完一个' });
      expect(heard).toEqual([
        [1, '想好了', 'fast："fast 的结果"', 'slow'],
        [2, '只做完一个'],
      ]);
      const [assistant, results, ...rest] = promptAt(model, before.length + 2).slice(2);
      expect(rest).toEqual([]);
      expect(assistant!.content).toMatchObject([
        { type: 'reasoning', text: '想好了' },
        { type: 'tool-call', toolCallId: 'call-fast' },
        { type: 'tool-call', toolCallId: 'call-slow' },
      ]);
      expect(results!.content).toMatchObject([
        { toolCallId: 'call-fast', output: { type: 'text', value: 'fast 的结果' } },
        { toolCallId: 'call-slow', output: { type: 'error-text', value: '工具调用未完成' } },
      ]);
      expect([fast.received, slow.received].map(({ length }) => length)).toEqual([1, 1]);
      expect(slow.received[0]!.abortSignal.aborted).toBe(true);
    },
  );

  it.each<[string, Attempt[]]>([
    ['又输出到一半', [half()]],
    ['请求也失败', [httpError(503), httpError(503)]],
  ])('执行了工具的那次之后又重来，重来的%s：执行了的留下，不重做', async (_name, after) => {
    const create = tool('create', () => '已创建任务 #3');
    const model = scripted(
      [...calls(thinking('想好了'), toolCall('create')), badChunk],
      ...after,
      answer('已创建任务 #3'),
    );
    const { worker, heard } = await setup({ model, tools: [create.definition], maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '已创建任务 #3' });
    expect(heard).toEqual([
      [1, '想好了', 'create："已创建任务 #3"'],
      [2, '已创建任务 #3'],
    ]);
    expect(create.received).toHaveLength(1);
    expect(promptAt(model, after.length + 1).slice(2)).toMatchObject([
      {
        role: 'assistant',
        content: [{ type: 'reasoning', text: '想好了' }, { toolCallId: 'call-create' }],
      },
      { role: 'tool', content: [{ output: { value: '已创建任务 #3' } }] },
    ]);
  });

  it('结束段之后连接才断：等执行中的工具做完再接着请求，结果都在', async () => {
    const wait = gate();
    const [fast, slow] = [
      tool('fast'),
      tool('slow', async () => {
        await wait.wait();
        return '慢的做完了';
      }),
    ];
    const model = scripted(
      { parts: calls(toolCall('fast'), toolCall('slow')), then: cut() },
      answer('都做完了'),
    );
    const { worker } = await setup({ model, tools: [fast.definition, slow.definition] });
    await until(() => slow.received.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(model.doStreamCalls).toHaveLength(1);
    wait.open();

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '都做完了' });
    expect(promptAt(model, 1).at(-1)).toMatchObject({
      role: 'tool',
      content: [{ output: { value: 'fast 的结果' } }, { output: { value: '慢的做完了' } }],
    });
  });

  it('真的 provider：接着请求的请求体在断掉那次的后面只加消息，断的那一步的思考随工具调用回传', async () => {
    const chunk = (delta: object, finishReason: string | null = null) =>
      `data: ${JSON.stringify({
        id: 'x',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'm',
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`;
    const callOf = (id: string) => ({
      tool_calls: [
        { index: 0, id, type: 'function', function: { name: 'alpha', arguments: '{}' } },
      ],
    });
    const responses = [
      [chunk({ reasoning_content: '第一步想的' }), chunk(callOf('c1')), chunk({}, 'tool_calls')],
      // 连接断开
      [chunk({ reasoning_content: '断掉的思考' }), chunk(callOf('lost')), undefined],
      // 有一段坏了，后面仍正常结束
      [
        chunk({ reasoning_content: '第二步想的' }),
        'data: {坏了\n\n',
        chunk(callOf('c2')),
        chunk({}, 'tool_calls'),
      ],
      [chunk({ content: '做完了' }), chunk({}, 'stop')],
    ];
    const bodies: Array<Record<string, unknown> & { messages: unknown[] }> = [];
    const model = createModel({
      baseURL: 'http://mock.test/v1',
      apiKey: 'sk-test',
      modelId: 'm',
      fetch: async (_url, init) => {
        const lines = responses[bodies.length]!;
        bodies.push(JSON.parse(init!.body as string) as (typeof bodies)[number]);
        let sent = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent === lines.length) return controller.close();
            const line = lines[sent++];
            if (line === undefined) controller.error(new TypeError('terminated'));
            else controller.enqueue(new TextEncoder().encode(line));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const alpha = tool('alpha');
    const { worker } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '做完了' });
    expect(alpha.received).toHaveLength(2);
    expect(JSON.stringify(bodies[2])).toBe(JSON.stringify(bodies[1]));
    const { messages: before, ...options } = bodies[2]!;
    const { messages: after, ...sameOptions } = bodies[3]!;
    expect(JSON.stringify(sameOptions)).toBe(JSON.stringify(options));
    expect(JSON.stringify(after.slice(0, before.length))).toBe(JSON.stringify(before));
    // 断的那一步和正常做完的一步写法相同
    const step = (messages: unknown[]) => JSON.stringify(messages.slice(-2));
    expect(step(after)).toBe(
      step(before).replace('第一步想的', '第二步想的').replaceAll('"c1"', '"c2"'),
    );
  });

  it('合计断了 3 次（不在同一步）：再请求一次收尾步写结论，不许调用工具；每次断各记一行日志', async () => {
    const [alpha, beta] = [tool('alpha'), tool('beta')];
    const [first, second] = twoSteps();
    const model = scripted(first!, cut(), second!, 'hang', cut(), answer('只查到一半'));
    const { worker, store, entries } = await setup({
      model,
      tools: [alpha.definition, beta.definition],
      timeouts,
    });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只查到一半' });
    expect(model.doStreamCalls.map(({ toolChoice }) => toolChoice!.type)).toEqual([
      ...Array<string>(5).fill('auto'),
      'none',
    ]);
    expect(promptAt(model, 5)).toEqual([
      ...promptAt(model, 4),
      { role: 'user', content: [{ type: 'text', text: interruptedText }] },
    ]);
    expect(model.doStreamCalls[5]!.tools).toEqual(model.doStreamCalls[4]!.tools);
    expect([alpha.received, beta.received].map(({ length }) => length)).toEqual([1, 1]);
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', attempts: 6, steps: 3 }]);
    expect(
      logsOf(entries, 'worker.interrupted').map(({ fields }) => [
        fields.interruption,
        fields.step,
        fields.errorType,
        fields.closing,
      ]),
    ).toEqual([
      [1, 2, 'APICallError 200', undefined],
      [2, 3, 'TimeoutError', undefined],
      [3, 3, 'APICallError 200', true],
    ]);
    expect(logsOf(entries, 'worker.limit')).toHaveLength(0);
  });

  it('收尾也断了：失败，不再请求；原因是最后一次的', async () => {
    const model = scripted(calls(toolCall('alpha')), cut(), cut(), cut(), 'hang');
    const { worker, store, entries } = await setup({
      model,
      tools: [tool('alpha').definition],
      timeouts,
    });

    expect(await worker).toMatchObject({
      outcome: 'failed',
      reason: expect.stringContaining('超时') as string,
    });
    expect(model.doStreamCalls).toHaveLength(5);
    expect(await store.calls()).toMatchObject([{ outcome: 'failed', attempts: 5, steps: 2 }]);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(3);
    expect(logsOf(entries, 'worker.failed')).toHaveLength(1);
  });

  it.each<[string, Attempt[], number, string]>([
    ['连接断开、没有输出', [cut(), 'hang', cut()], 0, '请求模型失败'],
    [
      '每次都是输出途中出错，重来时连不上',
      Array.from({ length: 3 }, () => [half(), httpError(503), httpError(503)]).flat(),
      1,
      '请求模型失败（状态码 503）',
    ],
  ])(
    '一步都没做完就断到底（%s）：接着请求两次，不收尾，失败',
    async (_name, attempts, maxRetries, reason) => {
      const model = scripted(...attempts, answer('不该请求'));
      const { worker, store, entries } = await setup({
        model,
        tools: [tool('alpha').definition],
        timeouts,
        maxRetries,
      });

      expect(await worker).toMatchObject({ outcome: 'failed', reason });
      expect(model.doStreamCalls.map(({ toolChoice }) => toolChoice!.type)).toEqual(
        attempts.map(() => 'auto'),
      );
      expect(await store.calls()).toMatchObject([{ attempts: attempts.length, steps: 1 }]);
      expect(logsOf(entries, 'worker.interrupted')).toHaveLength(2);
    },
  );

  it.each<[string, Attempt, string]>([
    ['4xx，请求时', httpError(403), '请求模型失败（状态码 403）'],
    [
      '4xx，输出途中',
      [...textParts('半截'), { type: 'error', error: { message: '参数不对', code: 400 } }],
      '请求模型失败（状态码 400）',
    ],
    ['没有跟过去的重定向', httpError(307), '请求模型失败'],
  ])('再来一次也一样的不接着做（%s）：直接失败', async (_name, refused, reason) => {
    const model = scripted(calls(toolCall('alpha')), refused, answer('不该请求'));
    const { worker, entries } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'failed', reason });
    expect(model.doStreamCalls).toHaveLength(2);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(0);
  });

  it.each<[string, () => Attempt, string]>([
    ['请求时', contentFiltered, '请求模型失败（状态码 400）'],
    ['输出途中', () => [...textParts('半截'), filteredInStream], '请求模型失败'],
  ])('内容过滤（%s）：重试用完就失败，不接着做', async (_name, refused, reason) => {
    const model = scripted(
      calls(toolCall('alpha')),
      ...Array.from({ length: 3 }, refused),
      answer('不该请求'),
    );
    const { worker, entries } = await setup({
      model,
      tools: [tool('alpha').definition],
      maxRetries: 2,
    });

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'failed', reason });
    expect(model.doStreamCalls).toHaveLength(4);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(0);
    expect(logsOf(entries, 'worker.failed')[0]!.fields).toMatchObject({
      failure: 'content-filter',
    });
  });

  it('收尾步里模型硬要调用工具：直接失败，不接着做', async () => {
    const alpha = tool('alpha', () => {
      vi.setSystemTime(now.getTime() + 10 * minute);
      return '很慢的结果';
    });
    const model = scripted(calls(toolCall('alpha')), calls(toolCall('alpha')), answer('不该请求'));
    const { worker, entries } = await setup({ model, tools: [alpha.definition], maxRetries: 2 });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'failed',
      reason: '请求模型失败',
    });
    expect(model.doStreamCalls).toHaveLength(2);
    expect(alpha.received).toHaveLength(1);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(0);
    expect(logsOf(entries, 'worker.failed')[0]!.fields).toMatchObject({
      failure: 'interrupted',
      errorType: 'ToolChoiceViolationError',
    });
  });

  it('等输出时被中止：不接着做', async () => {
    const controller = new AbortController();
    const model = scripted(calls(toolCall('alpha')), 'hang', answer('不该请求'));
    const { worker, entries } = await setup({
      model,
      tools: [tool('alpha').definition],
      abortSignal: controller.signal,
    });
    await until(() => model.doStreamCalls.length === 2);
    controller.abort();

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'aborted' });
    expect(model.doStreamCalls).toHaveLength(2);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(0);
  });

  it('等输出时到了硬时限：不接着做；接着做不会把时限往后推', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const model = scripted(calls(toolCall('alpha')), 'hang', 'hang', answer('不该请求'));
    const { worker, entries, heard, begun } = await setup({
      model,
      tools: [tool('alpha').definition],
      timeouts: { firstChunkMs: 7 * minute },
    });
    await requested(model, 2);
    // 第一次等满 7 分钟超时，再请求一次
    await clockTo(8 * minute);
    await requested(model, 3);
    await clockTo(12 * minute + second);

    expect(await worker).toMatchObject({ outcome: 'failed', reason: '执行超过 12 分钟的时限' });
    expect(model.doStreamCalls).toHaveLength(3);
    expect(logsOf(entries, 'worker.interrupted')).toHaveLength(1);
    expect(heard).toEqual([[1, 'alpha："alpha 的结果"']]);
    expect(begun).toEqual([1, 2, 2]);
  });

  it('接着做时已经过了总时限：照原来的收尾步走，之后不再请求', async () => {
    const model = scripted(calls(toolCall('alpha')), cut(), answer('只查到一半'));
    const original = model.doStream.bind(model);
    model.doStream = async (options) => {
      if (model.doStreamCalls.length === 1) vi.setSystemTime(now.getTime() + 10 * minute);
      return original(options);
    };
    const { worker, entries } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只查到一半' });
    expect(model.doStreamCalls).toHaveLength(3);
    expect(model.doStreamCalls[1]!.toolChoice).toEqual({ type: 'auto' });
    expect(model.doStreamCalls[2]!.toolChoice).toEqual({ type: 'none' });
    expect(promptOf(model, 2).at(-1)).toEqual({ role: 'user', text: limitText });
    expect(logsOf(entries, 'worker.limit')[0]!.fields).toMatchObject({ reason: 'time', step: 2 });
  });

  it('接着做不多给步数：断过两次，第 100 步仍是收尾步', async () => {
    const step = (i: number) => calls(toolCall('alpha', {}, `call-${i}`));
    const model = scripted(
      ...Array.from({ length: 50 }, (_, i) => step(i)),
      cut(),
      ...Array.from({ length: 49 }, (_, i) => step(50 + i)),
      cut(),
      answer('只查到一半'),
    );
    const { worker, store, entries } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '只查到一半' });
    expect(model.doStreamCalls).toHaveLength(102);
    expect(model.doStreamCalls.map(({ toolChoice }) => toolChoice!.type).indexOf('none')).toBe(100);
    expect(promptOf(model, 101).at(-1)).toEqual({ role: 'user', text: limitText });
    expect(await store.calls()).toMatchObject([{ attempts: 102, steps: 100, toolCalls: 99 }]);
    expect(logsOf(entries, 'worker.interrupted').map(({ fields }) => fields.step)).toEqual([
      51, 100,
    ]);
  });

  it('改短时断了：同样的消息再请求一次；改短的次数接着算，和之前断的合计两次', async () => {
    const long = '长'.repeat(2001);
    const model = scripted(
      calls(toolCall('alpha')),
      cut(),
      answer(long),
      cut(),
      answer(long),
      answer('短'),
    );
    const { worker, store, entries } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '短' });
    expect(promptAt(model, 4)).toEqual(promptAt(model, 3));
    expect(promptOf(model, 4).at(-1)!.text).toContain('2001');
    expect(await store.calls()).toMatchObject([{ attempts: 6, steps: 4 }]);
    expect(logsOf(entries, 'worker.interrupted').map(({ fields }) => fields.interruption)).toEqual([
      1, 2,
    ]);
  });
});

describe('改短时没做成：用手里最近一份完整的结论，算完成', () => {
  const long = '长'.repeat(2001);
  const cut = () => httpError(200, { retryable: false });
  /** 手里那份留前 2000 字，末尾注明 */
  const kept = (character: string) =>
    expect.stringMatching(new RegExp(`^${character}{2000}\\n（.+）$`)) as string;

  it.each<[string, Attempt[], object, { input: number; output: number }]>([
    [
      '断到底，不请求收尾步',
      [cut(), cut(), cut()],
      { errorType: 'APICallError 200', error: { message: 'HTTP 200' } },
      { input: 100, output: 20 },
    ],
    [
      '不能重试的错',
      [httpError(403)],
      { errorType: 'APICallError 403', error: { statusCode: 403 } },
      { input: 100, output: 20 },
    ],
    ['没有文字', [[finish('stop', used)]], { empty: true }, { input: 200, output: 40 }],
  ])('%s', async (_name, attempts, fields, tokens) => {
    const model = scripted(answer(long), ...attempts, answer('不该请求'));
    const { worker, store, entries } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: kept('长'),
      usage: tokens,
    });
    expect(model.doStreamCalls).toHaveLength(1 + attempts.length);
    for (const { toolChoice } of model.doStreamCalls) expect(toolChoice).toEqual({ type: 'auto' });
    const [row, ...others] = await store.calls();
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      outcome: 'completed',
      attempts: 1 + attempts.length,
      steps: 2,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
    });
    expect(row!.error).toBeUndefined();
    expect(logsOf(entries, 'worker.shorten_failed')).toMatchObject([
      {
        level: 'warn',
        fields: { replyId: 'worker-1', parentReplyId: 'reply-1', step: 2, ...fields },
      },
    ]);
    expect(logsOf(entries, 'worker.end')).toHaveLength(1);
    expect(logsOf(entries, 'worker.failed')).toHaveLength(0);
  });

  it('到了上限、不许调用工具时硬要调用', async () => {
    const alpha = tool('alpha');
    const model = scripted(answer(long), calls(toolCall('alpha')), answer('不该请求'));
    const original = model.doStream.bind(model);
    model.doStream = async (options) => {
      if (model.doStreamCalls.length === 0) vi.setSystemTime(now.getTime() + 10 * minute);
      return original(options);
    };
    const { worker, store, entries } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: kept('长') });
    expect(model.doStreamCalls).toHaveLength(2);
    expect(alpha.received).toHaveLength(0);
    // 那次请求正常结束，报了用量，算进去
    expect(await store.calls()).toMatchObject([
      { outcome: 'completed', attempts: 2, inputTokens: 200 },
    ]);
    expect(logsOf(entries, 'worker.shorten_failed')).toMatchObject([
      { fields: { errorType: 'ToolChoiceViolationError' } },
    ]);
  });

  it('到了硬时限', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now });
    const model = scripted(answer(long), 'hang', answer('不该请求'));
    const { worker, store, entries } = await setup({
      model,
      tools: [tool('alpha').definition],
      timeouts: { firstChunkMs: 60 * minute },
    });
    await requested(model, 2);
    await clockTo(12 * minute + second);

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: kept('长') });
    expect(model.doStreamCalls).toHaveLength(2);
    const [row] = await store.calls();
    expect(row).toMatchObject({ outcome: 'completed', inputTokens: 100, outputTokens: 20 });
    expect(row!.error).toBeUndefined();
    expect(logsOf(entries, 'worker.end')).toHaveLength(1);
    expect(logsOf(entries, 'worker.failed')).toHaveLength(0);
    expect(logsOf(entries, 'worker.shorten_failed')).toMatchObject([
      { fields: { errorType: 'TimeoutError', error: { message: '执行超过 12 分钟的时限' } } },
    ]);
  });

  it('断在第二次改短：用第一次改短出来的那份', async () => {
    const model = scripted(answer(long), answer('短'.repeat(2001)), cut(), cut(), cut());
    const { worker, store } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({
      outcome: 'completed',
      conclusion: kept('短'),
      usage: { input: 200, output: 40 },
    });
    expect(model.doStreamCalls).toHaveLength(5);
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', attempts: 5, steps: 3 }]);
  });

  it('第一份结论是断了多次以后收尾写的，改短时又断：不再请求，用收尾写的那份', async () => {
    const model = scripted(
      calls(toolCall('alpha')),
      cut(),
      cut(),
      cut(),
      answer(long),
      cut(),
      answer('不该请求'),
    );
    const { worker } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: kept('长') });
    expect(model.doStreamCalls).toHaveLength(6);
  });

  it('改短时输出途中出错、重来时请求又失败：接着请求的消息里没有半截，断到底也不拿半截当结论', async () => {
    const broken = (): Attempt[] => [
      [...textParts('半截'), { type: 'error', error: new Error('有一段坏了') }],
      httpError(503),
      httpError(503),
    ];
    const model = scripted(answer(long), ...broken(), ...broken(), ...broken());
    const { worker, store } = await setup({
      model,
      tools: [tool('alpha').definition],
      maxRetries: 1,
    });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: kept('长') });
    expect(model.doStreamCalls).toHaveLength(10);
    const [, first, ...rest] = model.doStreamCalls.map(({ prompt }) => prompt);
    for (const prompt of rest) expect(prompt).toEqual(first);
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', attempts: 10, steps: 2 }]);
  });

  it('断到收尾写出的结论超长：请它改短时也不许调用工具，末尾只有请它缩短的那一句', async () => {
    const model = scripted(
      calls(toolCall('alpha')),
      cut(),
      cut(),
      cut(),
      answer(long),
      answer(long),
      answer('短'),
    );
    const { worker } = await setup({ model, tools: [tool('alpha').definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '短' });
    expect(model.doStreamCalls.map(({ toolChoice }) => toolChoice!.type)).toEqual([
      ...Array<string>(4).fill('auto'),
      ...Array<string>(3).fill('none'),
    ]);
    for (const { tools } of model.doStreamCalls) {
      expect(tools).toEqual(model.doStreamCalls[0]!.tools);
    }
    // 收尾的那一句只加在收尾步的请求里，之后的请求里没有
    expect(promptOf(model, 6).map(({ role }) => role)).toEqual([
      ...['system', 'user', 'assistant', 'tool'],
      ...['assistant', 'user', 'assistant', 'user'],
    ]);
    for (const index of [5, 6]) {
      expect(promptOf(model, index).at(-1)!.text).toMatch(/2001.*2000/);
    }
  });

  it('被中止的照旧算中止', async () => {
    const controller = new AbortController();
    const model = scripted(answer(long), 'hang');
    const { worker, store, entries } = await setup({
      model,
      tools: [tool('alpha').definition],
      abortSignal: controller.signal,
    });
    await until(() => model.doStreamCalls.length === 2);
    controller.abort();

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'aborted' });
    expect(await store.calls()).toMatchObject([{ outcome: 'aborted' }]);
    expect(logsOf(entries, 'worker.shorten_failed')).toHaveLength(0);
  });
});

describe('工具结果里的图片', () => {
  it('被拒收：换成占位重发，照常做完', async () => {
    const alpha = tool('alpha', picture);
    const model = scripted(
      calls(toolCall('alpha')),
      httpError(400, { retryable: false }),
      answer('看不清'),
    );
    const { worker, store } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '看不清' });
    const partTypes = (index: number) =>
      model.doStreamCalls[index]!.prompt.flatMap((message) =>
        message.role === 'tool'
          ? message.content.flatMap((part) =>
              part.type === 'tool-result' && part.output.type === 'content'
                ? part.output.value.map((value) =>
                    value.type === 'text' ? value.text : `<${value.type}>`,
                  )
                : [],
            )
          : [],
      );
    expect(partTypes(1)).toEqual(['一张图', '<file>']);
    expect(partTypes(2)).toEqual(['一张图', '[图片无法读取]']);
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', steps: 2, attempts: 3 }]);
  });
});

describe('记账与日志', () => {
  it('模型调用一行、工具调用各一行，都在 worker 自己的 id 下，用途是 worker', async () => {
    const [alpha, beta] = [tool('alpha'), tool('beta')];
    const model = scripted(
      calls(toolCall('alpha'), toolCall('beta')),
      calls(toolCall('alpha', {}, 'again')),
      answer('好'),
    );
    const { worker, store } = await setup({
      model,
      tools: [alpha.definition, beta.definition],
    });
    await worker;

    expect(await store.calls()).toMatchObject([
      {
        purpose: 'worker',
        replyId: 'worker-1',
        outcome: 'completed',
        steps: 3,
        toolCalls: 3,
        inputTokens: 300,
        cacheReadTokens: 180,
        outputTokens: 60,
      },
    ]);
    expect(
      (await store.toolCalls()).map(({ replyId, tool: name, step }) => [replyId, name, step]),
    ).toEqual([
      ['worker-1', 'alpha', 1],
      ['worker-1', 'beta', 1],
      ['worker-1', 'alpha', 2],
    ]);
  });

  it('日志有开始和结束，带会话、它自己的和派它的回复的 id、步数、耗时、token；不带工作说明和结论的内容', async () => {
    const model = scripted(answer('结论的内容'));
    const { worker, entries, conversationId } = await setup({
      model,
      instructions: '工作说明的内容',
    });
    await worker;

    const ids = { conversationId, replyId: 'worker-1', parentReplyId: 'reply-1' };
    expect(logsOf(entries, 'worker.start')[0]!.fields).toMatchObject(ids);
    expect(logsOf(entries, 'worker.end')[0]!.fields).toMatchObject({
      ...ids,
      steps: 1,
      durationMs: 0,
      usage: { input: 100, output: 20 },
    });
    expect(JSON.stringify(entries)).not.toContain('的内容');
  });

  it('失败的日志里没有工作说明', async () => {
    const { worker, entries } = await setup({
      model: scripted(unauthorized()),
      instructions: '工作说明的内容',
    });
    await worker;

    expect(logsOf(entries, 'worker.failed')[0]!.fields).toMatchObject({ parentReplyId: 'reply-1' });
    expect(JSON.stringify(entries)).not.toContain('的内容');
  });
});

describe('回复里的工具报告自己花的 token', () => {
  const alice = { id: 'u-alice', name: 'Alice' };

  async function conversationWith(model: MockLanguageModelV4, ...definitions: ToolDefinition[]) {
    const storage = createMemoryStorage();
    const id = await storage.createConversation({ platform: 'web' });
    const store = await storage.openConversation(id);
    const conversation = createConversation({
      settings: fixedSettings({ model, maxRetries: 0 }),
      prompts: testPrompts('你是测试助手'),
      store,
      fileStore: createMemoryFileStore(),
      conversationId: id,
      tools: installTools(definitions, {}).tools,
    });
    await conversation.append({ author: alice, text: '你好' });
    return { conversation, store };
  }

  const reporting = (name: string, input: number) =>
    tool(name, (ctx) => {
      ctx.reportUsage?.({ input, output: 5, total: input + 5 });
      return '好';
    });

  it('各次报告的加起来，单独写进这条消息的 metadata；回复自己的用量、记账、上下文的估算都不变', async () => {
    const script = () => scripted(calls(toolCall('alpha'), toolCall('beta')), answer('好'));
    const run = async (first: ToolDefinition, second: ToolDefinition) => {
      const { conversation, store } = await conversationWith(script(), first, second);
      const chunks = await readAll(conversation.reply());
      return {
        finished: chunks.find((chunk) => chunk.type === 'finish'),
        saved: (await store.list()).at(-1)!.metadata,
        calls: await store.calls(),
        context: await conversation.contextUsage(),
      };
    };
    const reported = await run(
      reporting('alpha', 1000).definition,
      reporting('beta', 2000).definition,
    );
    const plain = await run(
      tool('alpha', () => '好').definition,
      tool('beta', () => '好').definition,
    );

    const own = { input: 200, output: 40, total: 240, cacheRead: 120 };
    const extra = { input: 3000, output: 10, total: 3010 };
    expect(reported.finished).toMatchObject({ messageMetadata: { usage: own, toolUsage: extra } });
    expect(reported.saved).toMatchObject({ usage: own, toolUsage: extra });
    expect(plain.saved).toMatchObject({ usage: own });
    expect(plain.saved).not.toHaveProperty('toolUsage');
    expect(reported.saved!.contextTokens).toBe(plain.saved!.contextTokens);
    expect(reported.context).toEqual(plain.context);
    expect(reported.calls).toMatchObject([
      { purpose: 'reply', inputTokens: 200, outputTokens: 40 },
    ]);
  });

  it('失败的回复两样都不写', async () => {
    const { conversation, store } = await conversationWith(
      scripted(calls(toolCall('alpha')), unauthorized()),
      reporting('alpha', 1000).definition,
    );
    await readAll(conversation.reply());

    const saved = (await store.list()).at(-1)!.metadata;
    expect(saved).toMatchObject({ failed: true });
    expect(saved).not.toHaveProperty('usage');
    expect(saved).not.toHaveProperty('toolUsage');
  });

  it('回复前问到的要求里去掉的工具，名字交给工具；没有去掉时没有这一项', async () => {
    const alpha = tool('alpha');
    const { conversation } = await conversationWith(
      scripted(calls(toolCall('alpha')), answer('好'), calls(toolCall('alpha')), answer('好')),
      alpha.definition,
      tool('beta').definition,
    );
    await readAll(conversation.reply({ prepare: async () => ({ removeTools: ['beta'] }) }));
    await conversation.append({ author: alice, text: '再来' });
    await readAll(conversation.reply());

    expect(alpha.received[0]!.removedTools).toEqual(['beta']);
    expect(alpha.received[1]!).not.toHaveProperty('removedTools');
  });
});

it('不给工具时只有一步', async () => {
  const model = scripted(answer('好'));
  const { worker } = await setup({ model });

  expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '好' });
  expect(model.doStreamCalls[0]!.tools ?? []).toEqual([]);
});
