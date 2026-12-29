import { afterEach, describe, expect, it, vi } from 'vitest';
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
  runWorker,
  type Conversation,
  type LoggedRequest,
  type NewFile,
  type RequestContext,
  type RequestLog,
  type ToolDefinition,
} from '../index.js';
import { testPrompts } from '../test-prompts.js';
import { withRequestContext } from './capture.js';
import {
  fixedSettings,
  readAll,
  recordingLogger,
  logsOf,
  walkTo,
  type LogEntry,
} from '../test-kit.js';
import { createMemoryStore } from '../storage/memory.js';

const alice = { id: 'u-alice', name: 'Alice' };
const prompts = testPrompts('你是测试助手');
const apiKey = 'sk-test-"secret"\\key';

const opened: Array<{ close(): unknown }> = [];
afterEach(async () => {
  for (const item of opened.splice(0)) await item.close();
  vi.useRealTimers();
  hung = undefined;
});

// ---- 假的服务端 ----

type Handler = (request: {
  body: string;
  signal: AbortSignal | undefined;
}) => Response | Promise<Response>;

/** 依次用这些处理函数回应请求；记下每次收到的请求体原文 */
function fakeServer(...handlers: Handler[]) {
  const bodies: string[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    const body = String(init?.body);
    bodies.push(body);
    const handler = handlers[bodies.length - 1];
    if (!handler) throw new Error(`没有安排第 ${bodies.length} 次请求`);
    return handler({ body, signal: init?.signal ?? undefined });
  };
  return { fetch: fetch as typeof globalThis.fetch, bodies };
}

const chunk = (delta: object, finishReason: string | null = null) => ({
  id: 'x',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'm',
  choices: [{ index: 0, delta, finish_reason: finishReason }],
});
const usageChunk = (usage: object) => ({
  id: 'x',
  object: 'chat.completion.chunk',
  created: 0,
  model: 'm',
  choices: [],
  usage,
});
const sseText = (events: object[], done = true) =>
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') +
  (done ? 'data: [DONE]\n\n' : '');
const sseHeaders = { 'content-type': 'text/event-stream' };

/** 一次完整的流式回应 */
const sse =
  (...events: object[]): Handler =>
  () =>
    new Response(sseText(events), { headers: sseHeaders });

const fullUsage = {
  prompt_tokens: 120,
  completion_tokens: 30,
  prompt_tokens_details: { cached_tokens: 100 },
  completion_tokens_details: { reasoning_tokens: 12 },
};

/** 假服务端回答一段文字（流式） */
const answerResponse = (text: string) =>
  sse(
    chunk({ role: 'assistant', content: text }),
    chunk({}, 'stop'),
    usageChunk({ prompt_tokens: 10, completion_tokens: 2 }),
  );

/** 假服务端回 HTTP 错误；retry-after-ms 为 0，SDK 重试时不等待 */
const errorResponse =
  (status: number, body: string): Handler =>
  () =>
    new Response(body, {
      status,
      headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
    });

/** 最近停住的那次请求 */
let hung: AbortSignal | undefined;
/** 有一次请求停住、还没被中止 */
const hanging = () => hung !== undefined && !hung.aborted;

/** 计时器也换成假的，之后用 walkTo 走：只有请求停住的时候才走得到时限 */
const fakeTimers = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });

/**
 * 分段发出的流：字符串原样发出；'hang' 之后不再发，直到请求被中止（中止时流以中止原因出错）。
 * 请求被中止时 fetch 的流会出错，假服务端照样做
 */
function streaming(parts: Array<string | 'hang'>): Handler {
  return ({ signal }) => {
    const encoder = new TextEncoder();
    const queue = [...parts];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
      },
      async pull(controller) {
        const next = queue.shift();
        if (next === undefined) return controller.close();
        if (next === 'hang') {
          hung = signal;
          return new Promise<void>(() => {});
        }
        controller.enqueue(encoder.encode(next));
      },
    });
    return new Response(body, { headers: sseHeaders });
  };
}

// ---- 图片与工具 ----

const dice = defineTool({
  name: 'dice',
  description: '掷一个骰子',
  input: z.object({ sides: z.number().optional() }),
  execute: async () => ({ value: 4 }),
});

const toolCallChunk = (name: string, args: string) =>
  chunk({
    role: 'assistant',
    tool_calls: [
      { index: 0, id: `call-${name}`, type: 'function', function: { name, arguments: args } },
    ],
  });

// ---- 搭起来 ----

function setup({
  handlers,
  tools = [],
  log,
  record = true,
  ...options
}: {
  handlers: Handler[];
  tools?: ToolDefinition[];
  /** 换掉请求记录（如写入会出错的） */
  log?: Pick<RequestLog, 'record'>;
  /** false 时不包 fetch：与关闭请求记录时一样 */
  record?: boolean;
} & Omit<Parameters<typeof fixedSettings>[0], 'model'>) {
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const fileStore = createMemoryFileStore();
  const requestLog = openRequestLog({ path: ':memory:', fileStore, retentionDays: 0 });
  opened.push(requestLog);
  const server = fakeServer(...handlers);
  const recorder = createRequestRecorder({
    log: log ?? requestLog,
    logger,
    secrets: createSecrets([apiKey]),
    fetch: server.fetch,
  });
  const model = createModel({
    baseURL: 'http://fake.test/v1',
    apiKey,
    modelId: 'm',
    fetch: record ? recorder.fetch : server.fetch,
  });
  const conversation: Conversation = createConversation({
    settings: fixedSettings({ model, ...options }),
    prompts,
    store,
    fileStore,
    logger,
    conversationId: 'c1',
    tools: installTools(tools, {}).tools,
  });
  opened.push(conversation);
  const round = async (
    text: string,
    { abortSignal, files }: { abortSignal?: AbortSignal; files?: NewFile[] } = {},
  ) => {
    await conversation.append({ author: alice, text, files });
    const chunks = await readAll(conversation.reply({ abortSignal }));
    await recorder.flush();
    return chunks;
  };
  const records = (embedImages = false) => requestLog.list({}, { embedImages });
  return { conversation, store, entries, server, recorder, round, records, logger };
}

/** 记录里的说明字段（不含请求体、响应与时间） */
const labels = (items: LoggedRequest[]) =>
  items.map(({ purpose, replyId, step, attempt, outcome }) => ({
    purpose,
    replyId,
    step,
    attempt,
    outcome,
  }));

/** model.attempt 日志的步与累计序号 */
const attemptLogs = (entries: LogEntry[]) =>
  logsOf(entries, 'model.attempt').map((entry) => entry.fields.step);

describe('回复的每一次请求', () => {
  it('两步的回复：两条，步 1、2，尝试都是 1；请求体与服务端收到的一字不差；响应整理正确', async () => {
    const t = setup({
      tools: [dice],
      handlers: [
        sse(
          toolCallChunk('dice', '{"sides":'),
          chunk({ tool_calls: [{ index: 0, function: { arguments: '6}' } }] }),
          chunk({}, 'tool_calls'),
          usageChunk({ prompt_tokens: 50, completion_tokens: 5 }),
        ),
        sse(
          chunk({ role: 'assistant', content: '掷出了' }),
          chunk({ content: ' 4' }),
          chunk({}, 'stop'),
          usageChunk(fullUsage),
        ),
      ],
    });

    await t.round('掷个骰子');
    const records = await t.records();

    const [reply] = (await t.store.list()).filter((message) => message.role === 'assistant');
    expect(labels(records)).toEqual([
      { purpose: 'reply', replyId: reply!.id, step: 1, attempt: 1, outcome: 'completed' },
      { purpose: 'reply', replyId: reply!.id, step: 2, attempt: 1, outcome: 'completed' },
    ]);
    expect(records.map((record) => JSON.stringify(record.body))).toEqual(t.server.bodies);
    expect(records.map((record) => record.response)).toEqual([
      {
        status: 200,
        toolCalls: [{ id: 'call-dice', name: 'dice', arguments: '{"sides":6}' }],
        finishReason: 'tool_calls',
        usage: { input: 50, output: 5 },
      },
      {
        status: 200,
        text: '掷出了 4',
        finishReason: 'stop',
        usage: { input: 120, cacheRead: 100, output: 30, reasoning: 12 },
      },
    ]);
    expect(records.every((record) => record.conversationId === 'c1')).toBe(true);
    expect(records[0]!.startedAt <= records[1]!.startedAt).toBe(true);
    expect(records.every((record) => record.durationMs >= 0)).toBe(true);
    // 条数等于模型调用表的 attempts；按写入先后与 model.attempt 日志一一对应，步相同
    const [call] = await t.store.calls();
    expect(call!.attempts).toBe(2);
    expect(attemptLogs(t.entries)).toEqual(records.map((record) => record.step));
  });

  it('请求阶段重试：同一步两条，尝试 1、2；第一条 failed、状态码与响应体原文，key 抹掉', async () => {
    const errorBody = JSON.stringify({
      error: { message: `rate limited for key ${apiKey}`, echo: JSON.stringify({ key: apiKey }) },
    });
    const t = setup({ handlers: [errorResponse(429, errorBody), answerResponse('好的')] });

    await t.round('你好');
    const records = await t.records();

    expect(labels(records).map(({ step, attempt, outcome }) => [step, attempt, outcome])).toEqual([
      [1, 1, 'failed'],
      [1, 2, 'completed'],
    ]);
    expect(records[0]!.response.status).toBe(429);
    const redacted = errorBody
      .replaceAll(JSON.stringify(JSON.stringify(apiKey).slice(1, -1)).slice(1, -1), '***')
      .replaceAll(JSON.stringify(apiKey).slice(1, -1), '***');
    expect(records[0]!.response.error).toBe(redacted);
    expect(records[0]!.response.error).not.toContain('secret');
    expect(records.map((record) => JSON.stringify(record.body))).toEqual(t.server.bodies);
    const [call] = await t.store.calls();
    expect(call!.attempts).toBe(records.length);
    expect(attemptLogs(t.entries)).toEqual([1, 1]);
  });

  it('流中途出错后重新生成：第一条 failed，带半截文字与错误事件；第二条 completed', async () => {
    const t = setup({
      handlers: [
        streaming([
          sseText([chunk({ role: 'assistant', content: '半截' })], false),
          `data: ${JSON.stringify({ error: { message: 'overloaded', type: 'server_error' } })}\n\n`,
        ]),
        answerResponse('完整'),
      ],
    });

    await t.round('你好');
    const records = await t.records();

    expect(labels(records).map(({ step, attempt, outcome }) => [step, attempt, outcome])).toEqual([
      [1, 1, 'failed'],
      [1, 2, 'completed'],
    ]);
    expect(records[0]!.response).toEqual({
      status: 200,
      text: '半截',
      error: JSON.stringify({ error: { message: 'overloaded', type: 'server_error' } }),
    });
    expect(records[1]!.response.text).toBe('完整');
    expect(attemptLogs(t.entries)).toEqual([1, 1]);
  });
});

describe('断在半个 SSE 事件上', () => {
  // 一个完整的事件，再加半个事件（没有换行）：真实网络里读到的一段字节常在事件中间截断
  const halfEvent = 'data: {"id":"x","cho';
  const firstEvent = sseText([chunk({ role: 'assistant', content: '半' })], false);

  it('用户中止：aborted，半截文字照常整理，半个事件不当成解析不了的数据', async () => {
    const t = setup({ handlers: [streaming([firstEvent, halfEvent, 'hang'])] });
    const controller = new AbortController();
    await t.conversation.append({ author: alice, text: '你好' });

    for await (const part of t.conversation.reply({ abortSignal: controller.signal })) {
      if (part.type === 'text-delta') controller.abort();
    }
    await t.recorder.flush();
    const [record] = await t.records();

    expect(record!.outcome).toBe('aborted');
    expect(record!.response).toEqual({ status: 200, text: '半' });
  });
});

describe('流式请求没有正常结束的响应', () => {
  const plainJson = JSON.stringify({
    id: 'x',
    object: 'chat.completion',
    choices: [
      { index: 0, message: { role: 'assistant', content: '非流式' }, finish_reason: 'stop' },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 2 },
  });
  const respond =
    (body: string, contentType: string): Handler =>
    () =>
      new Response(body, { headers: { 'content-type': contentType } });

  it('200 加非流式的 JSON：failed，注明非流式响应与 content-type，字段照常整理；与 model.attempt 一致', async () => {
    const t = setup({ handlers: [respond(plainJson, 'application/json'), answerResponse('好')] });

    await t.round('你好');
    const records = await t.records();

    expect(labels(records).map(({ step, attempt, outcome }) => [step, attempt, outcome])).toEqual([
      [1, 1, 'failed'],
      [1, 2, 'completed'],
    ]);
    expect(records[0]!.response).toEqual({
      status: 200,
      text: '非流式',
      finishReason: 'stop',
      usage: { input: 3, output: 2 },
      error: '服务端返回了非流式响应（content-type: application/json）',
    });
    expect(logsOf(t.entries, 'model.attempt').map((entry) => entry.fields.ok)).toEqual([
      false,
      true,
    ]);
    const [call] = await t.store.calls();
    expect(call!.attempts).toBe(2);
  });
});

describe('worker 的请求', () => {
  const look = () => sseText([toolCallChunk('look', '{}'), chunk({}, 'tool_calls')], false);
  const bad = 'data: {坏了\n\n';

  /** 做一个 worker，返回结果、请求记录里各次的步和次、模型调用表 */
  async function run(maxRetries: number, ...handlers: Handler[]) {
    const store = createMemoryStore();
    const requestLog = openRequestLog({
      path: ':memory:',
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    opened.push(requestLog);
    const { logger } = recordingLogger();
    const recorder = createRequestRecorder({
      log: requestLog,
      logger,
      secrets: createSecrets([apiKey]),
      fetch: fakeServer(...handlers).fetch,
    });
    const tool = defineTool({
      name: 'look',
      description: '看',
      input: z.object({}),
      execute: async () => '看到了',
    });
    fakeTimers();
    const working = runWorker({
      conversation: { id: 'c1' },
      replyId: 'reply-1',
      triggers: [],
      store,
      settings: {
        model: createModel({
          baseURL: 'http://fake.test/v1',
          apiKey,
          modelId: 'm',
          fetch: recorder.fetch,
        }),
        maxRetries,
        timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, toolMs: 60_000 },
      },
      prompts,
      instructions: '看一下',
      tools: installTools([tool], {}).tools,
      timeoutMs: 600_000,
      logger,
      workerId: 'worker-1',
    });
    const result = await walkTo(working, hanging);
    await recorder.flush();
    expect(result).toMatchObject({ outcome: 'completed', conclusion: '好的' });
    const records = await requestLog.list({}, {});
    for (const record of records) {
      expect(record).toMatchObject({ purpose: 'worker', replyId: 'worker-1' });
    }
    return {
      attempts: records.map(({ step, attempt }) => [step, attempt]),
      calls: await store.calls(),
    };
  }

  it('断了接着请求：仍是那一步，尝试的次数接着数。条数与模型调用表相同', async () => {
    const { attempts, calls } = await run(
      0,
      streaming([look()]),
      streaming(['hang']),
      streaming([bad, look()]),
      answerResponse('好的'),
    );

    expect(attempts).toEqual([
      [1, 1],
      [2, 1],
      [2, 2],
      [2, 3],
    ]);
    expect(calls).toMatchObject([{ replyId: 'worker-1', attempts: 4, steps: 2, toolCalls: 1 }]);
  });
});

describe('记录不影响回复', () => {
  it('写入出错：回复照常完成，有一条 warn 日志，只有错误类型', async () => {
    const t = setup({
      handlers: [answerResponse('好的')],
      log: {
        record: async () => {
          throw new Error('磁盘满了，正文：机密');
        },
      },
    });

    const chunks = await t.round('你好');

    expect(chunks.filter((part) => part.type === 'text-delta').map((part) => part.delta)).toEqual([
      '好的',
    ]);
    expect(chunks.some((part) => part.type === 'error')).toBe(false);
    const warnings = logsOf(t.entries, 'requests.write_failed');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ level: 'warn', fields: { errorType: 'Error' } });
    expect(JSON.stringify(warnings[0])).not.toContain('机密');
  });

  it('打开与关闭记录时：服务端收到的请求体逐字相同，回复的 UI 流相同', async () => {
    // 消息的 time 写到分钟：两次不停在同一刻，跨过一分钟就不同
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-01T02:00:00.000Z') });
    const run = async (record: boolean) => {
      const t = setup({
        record,
        tools: [dice],
        handlers: [
          errorResponse(429, '{"error":{"message":"slow down"}}'),
          sse(toolCallChunk('dice', '{}'), chunk({}, 'tool_calls')),
          streaming([
            sseText([chunk({ role: 'assistant', content: '半' })], false),
            'data: {"error":{"message":"x"}}\n\n',
          ]),
          answerResponse('四'),
        ],
      });
      const chunks = await t.round('掷骰子');
      const replyId = (await t.store.list()).find((message) => message.role === 'assistant')!.id;
      // 回复 id、SDK 生成的文字段 id 每次不同，换成固定的再比较
      const ui = JSON.stringify(chunks)
        .replaceAll(replyId, 'R')
        .replace(/aitxt-\w+/g, 'aitxt-X');
      return { bodies: t.server.bodies, ui, records: (await t.records()).length };
    };

    const on = await run(true);
    const off = await run(false);

    expect(on.records).toBe(4);
    expect(off.records).toBe(0);
    expect(on.bodies).toEqual(off.bodies);
    expect(on.ui).toBe(off.ui);
  });
});

describe('记录器本身', () => {
  const context = (fields: Partial<RequestContext> = {}): RequestContext => ({
    conversationId: 'c1',
    purpose: 'reply',
    replyId: 'r1',
    step: 1,
    attempt: 1,
    aborted: () => undefined,
    ...fields,
  });

  function recorderWith(handler: Handler) {
    const { logger, entries } = recordingLogger();
    const log = openRequestLog({
      path: ':memory:',
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    opened.push(log);
    const server = fakeServer(handler);
    const recorder = createRequestRecorder({
      log,
      logger,
      secrets: createSecrets([apiKey]),
      fetch: server.fetch,
    });
    const send = (fields?: Partial<RequestContext>, signal?: AbortSignal) =>
      withRequestContext(context(fields), () =>
        recorder.fetch('http://fake.test/v1/chat/completions', {
          method: 'POST',
          body: '{"model":"m","messages":[]}',
          signal,
        }),
      );
    const records = async () => {
      await recorder.flush();
      return log.list();
    };
    return { send, records, entries };
  }

  it('key 正好跨在截断处：先抹掉再截，不留前半截', async () => {
    const body = `${'x'.repeat(64 * 1024 - 5)}${apiKey}${'y'.repeat(10_000)}`;
    const t = recorderWith(() => new Response(body, { status: 500 }));

    await (await t.send()).text();
    const [record] = await t.records();

    expect(record!.response.error).toBe(
      `${'x'.repeat(64 * 1024 - 5)}***yy…（已截断，共 ${body.length} 字符）`,
    );
  });

  it('记录器内部出错：调用方照常读完，只记一条 warn，这次请求不写', async () => {
    const t = recorderWith(answerResponse('好'));

    const response = await t.send({
      aborted: () => {
        throw new Error('内部出错');
      },
    });
    const text = await response.text();
    const records = await t.records();

    expect(text).toContain('"content":"好"');
    expect(records).toEqual([]);
    expect(logsOf(t.entries, 'requests.capture_failed')).toEqual([
      {
        level: 'warn',
        msg: 'requests.capture_failed',
        fields: { conversationId: 'c1', replyId: 'r1', errorType: 'Error' },
      },
    ]);
  });

  it('SSE 的行可能在任意位置断开（含 \\r\\n 之间）', async () => {
    const text = sseText([chunk({ content: '甲乙' }), chunk({ content: '丙' }, 'stop')]).replaceAll(
      '\n',
      '\r\n',
    );
    const bytes = new TextEncoder().encode(text);
    // 每 3 个字节一段：中文字符与 \r\n 都会被切开
    const pieces: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 3) pieces.push(bytes.slice(i, i + 3));
    const t = recorderWith(
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            pull(controller) {
              const next = pieces.shift();
              if (next) controller.enqueue(next);
              else controller.close();
            },
          }),
          { headers: sseHeaders },
        ),
    );

    await (await t.send()).text();
    const [record] = await t.records();

    expect(record!.response).toEqual({ status: 200, text: '甲乙丙', finishReason: 'stop' });
  });
});

describe('停止记录、会变的秘密', () => {
  const context: RequestContext = {
    conversationId: 'c1',
    purpose: 'reply',
    replyId: 'r1',
    step: 1,
    attempt: 1,
    aborted: () => undefined,
  };

  function recorderWith(
    handlers: Handler[],
    secrets: Parameters<typeof createRequestRecorder>[0]['secrets'],
  ) {
    const { logger, entries } = recordingLogger();
    const log = openRequestLog({
      path: ':memory:',
      fileStore: createMemoryFileStore(),
      retentionDays: 0,
    });
    opened.push(log);
    const server = fakeServer(...handlers);
    const recorder = createRequestRecorder({ log, logger, secrets, fetch: server.fetch });
    const send = () =>
      withRequestContext(context, () =>
        recorder.fetch('http://fake.test/v1/chat/completions', {
          method: 'POST',
          body: '{"model":"m","messages":[]}',
        }),
      );
    return { recorder, send, log, server, entries };
  }

  it('给的是一份会变的秘密：后来记下的那一把也抹掉', async () => {
    const secrets = createSecrets(['sk-old-0123456789']);
    const echo = (key: string) =>
      errorResponse(401, JSON.stringify({ error: { message: `bad key ${key}` } }));
    const t = recorderWith([echo('sk-old-0123456789'), echo('sk-new-9876543210')], secrets);

    await (await t.send()).text();
    secrets.add('sk-new-9876543210');
    await (await t.send()).text();
    await t.recorder.flush();

    const errors = (await t.log.list()).map((item) => item.response.error);
    expect(errors).toHaveLength(2);
    for (const error of errors) {
      expect(error).toContain('bad key ***');
      expect(error).not.toMatch(/sk-(old|new)/);
    }
  });
});
