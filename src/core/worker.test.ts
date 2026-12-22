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
} from './index.js';
import { PromptFileError } from './prompt-files.js';
import { fixture, testPrompts } from './test-prompts.js';
import {
  answer as answerWith,
  fixedSettings,
  gate,
  hangUntilAbort,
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

type Attempt = StreamPart[] | Error | 'hang';

/** 依次处理每次请求；hang 是什么都不输出，直到被中止 */
function scripted(...attempts: Attempt[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const next = attempts[index++];
      if (next === undefined) throw new Error('mock 模型没有更多脚本');
      if (next instanceof Error) throw next;
      if (next === 'hang') return { stream: hangUntilAbort([], abortSignal) };
      return { stream: simulateReadableStream({ chunks: next }) };
    },
  });
}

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

async function setup({
  model,
  tools = [],
  instructions = '查清楚甲',
  timeoutMs = 10 * minute,
  timeouts = {},
  maxRetries = 0,
  promptSource = testPrompts(persona),
  abortSignal,
}: {
  model: Parameters<typeof fixedSettings>[0]['model'];
  tools?: ToolDefinition[];
  instructions?: string;
  timeoutMs?: number;
  timeouts?: { firstChunkMs?: number; chunkMs?: number; toolMs?: number };
  maxRetries?: number;
  promptSource?: PromptSource;
  abortSignal?: AbortSignal;
}) {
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
  });
  return { worker, store, entries, conversationId: id };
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

    await vi.advanceTimersByTimeAsync(12 * minute - 1);
    expect(alpha.received[0]!.abortSignal.aborted).toBe(false);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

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
    const { worker, store } = await setup({ model, tools: [alpha.definition] });

    expect(await worker).toEqual({
      workerId: 'worker-1',
      outcome: 'completed',
      conclusion: '短',
      usage: { input: 300, output: 60, total: 360, cacheRead: 180 },
    });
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
    const { worker, store } = await setup({ model: scripted(broken(), broken()), maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'failed', reason: '请求模型失败' });
    expect(await store.calls()).toMatchObject([{ outcome: 'failed', attempts: 2 }]);
  });

  it('连不上的可以重试：重试次数照设置，成功了照常；一行记账里写着请求了几次', async () => {
    const model = scripted(httpError(503), answer('好了'));
    const { worker, store } = await setup({ model, maxRetries: 1 });

    expect(await worker).toMatchObject({ outcome: 'completed', conclusion: '好了' });
    expect(await store.calls()).toMatchObject([{ outcome: 'completed', attempts: 2 }]);
  });

  it('等第一段超时：失败，原因写明', async () => {
    const model = scripted('hang');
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
    const { worker, store, entries } = await setup({
      model,
      tools: [alpha.definition],
      abortSignal: controller.signal,
    });
    await until(() => alpha.received.length === 1);
    controller.abort();

    expect(await worker).toEqual({ workerId: 'worker-1', outcome: 'aborted' });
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

describe('工具结果里的图片', () => {
  it('被拒收：换成占位重发，照常做完', async () => {
    const image = new Uint8Array([
      ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
      ...[0, 0, 0, 9, 0, 0, 0, 9, 8, 6, 0, 0, 0],
    ]);
    const alpha = tool(
      'alpha',
      () =>
        new TextAndImages({ text: '一张图', images: [{ data: image, mediaType: 'image/png' }] }),
    );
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
