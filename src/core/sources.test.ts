import {
  APICallError,
  simulateReadableStream,
  StreamProviderError,
  streamText,
  type ModelMessage,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { streamError, switchText, type SwitchReason } from './failure.js';
import type { FileUploads } from './file-refs.js';
import {
  createConversation,
  createRequestRecorder,
  defineTool,
  installTools,
  TextAndImages,
  type ModelSource,
  type NewFile,
  type NewRequest,
} from './index.js';
import { startModelCall } from './model-call.js';
import { createMemoryStore } from './storage/memory.js';
import {
  answer,
  base64,
  calls,
  filteredInStream,
  finish,
  fixedSettings,
  hangUntilAbort,
  httpError,
  logsOf,
  readAll,
  recordingLogger,
  textParts,
  toolCall,
  unauthorized,
  walkTo,
  walkUntil,
  type CallOptions,
  type StreamPart,
} from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 换来源里用 mock 模型就看得清的几样：每家的 Files API、图片换占位以后从第一家重来、整理记忆的时限每家一份、流里报的错怎么
// 整理、换来源的那句话。每一种失败怎么换、请求真的发出去是什么样，见 src/server/model-switch.test.ts

afterEach(() => {
  vi.useRealTimers();
});

const alice = { id: 'u-alice', name: 'Alice' };
/** 一张 PNG 的开头：文件头和写着宽高的那一块 */
const image: NewFile = {
  data: Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
    ...[0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0],
  ]),
  mediaType: 'image/png',
};

type Reply = StreamPart[] | Error | 'hang';
/** 一家来源：依次照 replies 回，用完以后一直照最后一种；给函数时看着请求回 */
function source(id: string, ...replies: Array<Reply | ((request: CallOptions) => Reply)>) {
  let count = 0;
  const model = new MockLanguageModelV4({
    modelId: `model-${id}`,
    doStream: async (request) => {
      const next = replies[Math.min(count++, replies.length - 1)]!;
      const reply = typeof next === 'function' ? next(request) : next;
      if (reply instanceof Error) throw reply;
      if (reply === 'hang') return { stream: hangUntilAbort([], request.abortSignal) };
      return { stream: simulateReadableStream({ chunks: reply }) };
    },
  });
  return { id, name: `来源${id}`, model };
}
type Source = ReturnType<typeof source>;

function open(
  [first, ...rest]: [ModelSource, ...ModelSource[]],
  options: Partial<Parameters<typeof fixedSettings>[0]> = {},
) {
  const { logger, entries } = recordingLogger();
  const store = createMemoryStore();
  const snap = defineTool({
    name: 'snap',
    description: '截图',
    input: z.object({}),
    execute: () => Promise.resolve(new TextAndImages({ text: '截图', images: [image] })),
  });
  const conversation = createConversation({
    settings: fixedSettings({
      model: first.model,
      sources: { sources: [first, ...rest] },
      maxRetries: 0,
      ...options,
    }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger,
    tools: installTools([snap], {}).tools,
  });
  const ask = async (files: NewFile[] = []) => {
    await conversation.append({ author: alice, text: '看看', files });
    return readAll(conversation.reply());
  };
  return { conversation, store, entries, ask };
}

const requests = (...sources: Source[]) => sources.map(({ model }) => model.doStreamCalls.length);
/** 请求里有没有图片的数据（用户消息、工具结果里的） */
const hasImage = ({ prompt }: CallOptions) => {
  const hasData = (value: unknown): boolean =>
    value instanceof Uint8Array ||
    value === base64(image.data) ||
    (typeof value === 'object' && value !== null && Object.values(value).some(hasData));
  return hasData(prompt);
};
const texts = (chunks: Awaited<ReturnType<typeof readAll>>) =>
  chunks.flatMap((chunk) => (chunk.type === 'text-delta' ? [chunk.delta] : [])).join('');

it('说到一半断了，重来的那次又被拒绝：先提示重来，再提示换来源，半截作废', async () => {
  const cut: StreamPart = { type: 'error', error: { message: '断了' } };
  const [a, b] = [
    source('a', [...textParts('半截'), cut], unauthorized()),
    source('b', answer('说完了')),
  ];
  const { ask } = open([a, b], { maxRetries: 1 });
  const shown = (await ask()).flatMap((chunk) => {
    if (chunk.type === 'text-delta') return [chunk.delta];
    return ['data-retry', 'reset-step', 'data-switch'].includes(chunk.type) ? [chunk.type] : [];
  });
  expect(shown).toEqual(['半截', 'data-retry', 'reset-step', 'data-switch', '说完了']);
});

describe('每家的 Files API', () => {
  const uploads = (account: string): FileUploads & { forgotten: string[] } => {
    const forgotten: string[] = [];
    return {
      account,
      forgotten,
      idOf: () => Promise.resolve(`file-${account}`),
      forget: async (ids) => void forgotten.push(...ids),
    };
  };
  const idsIn = ({ prompt }: CallOptions) => JSON.stringify(prompt).match(/file-[ab]\b/g) ?? [];

  it('各用各的账号的文件 id；没开的那家照发数据', async () => {
    const [a, b, c] = [
      source('a', unauthorized()),
      source('b', unauthorized()),
      source('c', answer('看到了')),
    ];
    const { ask } = open([
      { ...a, fileUploads: uploads('a') },
      { ...b, fileUploads: uploads('b') },
      c,
    ]);
    expect(texts(await ask([image]))).toBe('看到了');

    expect(a.model.doStreamCalls.map(idsIn)).toEqual([['file-a']]);
    expect(b.model.doStreamCalls.map(idsIn)).toEqual([['file-b']]);
    expect(c.model.doStreamCalls.map(idsIn)).toEqual([[]]);
    expect(c.model.doStreamCalls.map(hasImage)).toEqual([true]);
  });

  it('文件 id 失效：在这一家用数据重发，不算失败、不换', async () => {
    const expired = httpError(400, { body: '{"error":{"message":"file_ids do not exist"}}' });
    const [a, b] = [source('a', expired, answer('看到了')), source('b', answer('不该请求'))];
    const uploadsOfA = uploads('a');
    const { ask, entries } = open([{ ...a, fileUploads: uploadsOfA }, b]);
    expect(texts(await ask([image]))).toBe('看到了');

    expect(uploadsOfA.forgotten).toEqual(['file-a']);
    expect(requests(a, b)).toEqual([2, 0]);
    expect(logsOf(entries, 'model.switch')).toEqual([]);
  });
});

describe('几家都拒收图片：换成占位，从第一家重新来', () => {
  const refusesImages =
    (reply: StreamPart[]) =>
    (request: CallOptions): Reply =>
      hasImage(request) ? httpError(400) : reply;

  it('用户发的图', async () => {
    const [a, b] = [source('a', refusesImages(answer('看不清'))), source('b', httpError(400))];
    const { ask, conversation } = open([a, b]);
    expect(texts(await ask([image]))).toBe('看不清');
    expect(requests(a, b)).toEqual([2, 1]);
    expect((await conversation.messages())[0]!.metadata?.unreadableFiles).toHaveLength(1);
  });

  it('工具返回的图', async () => {
    const [a, b] = [
      source('a', calls(toolCall('snap')), refusesImages(answer('看不清'))),
      source('b', httpError(400)),
    ];
    const { ask, conversation } = open([a, b]);
    expect(texts(await ask())).toBe('看不清');
    expect(requests(a, b)).toEqual([3, 1]);
    expect((await conversation.messages()).at(-1)!.metadata?.unreadableFiles).toHaveLength(1);
  });

  it('最后一家是在流里失败的：换了占位照样能重新发', async () => {
    const [a, b] = [
      source('a', refusesImages(answer('看不清'))),
      source('b', [filteredInStream, finish('error')]),
    ];
    const { ask } = open([a, b]);
    expect(texts(await ask([image]))).toBe('看不清');
    expect(requests(a, b)).toEqual([2, 1]);
  });

  it('从第一家重来时，重试次数重新数', async () => {
    const [busy, refused] = [httpError(503), httpError(400)];
    const a = source('a', calls(toolCall('snap')), busy, refused, busy, answer('看不清'));
    const b = source('b', busy, refused, answer('不该请求'));
    const { ask } = open([a, b], { maxRetries: 1 });
    expect(texts(await ask())).toBe('看不清');
    expect(requests(a, b)).toEqual([5, 2]);
  });

  it('换了占位以后仍都失败：写最后一遍各家的原因', async () => {
    const [a, b] = [source('a', httpError(400), httpError(503)), source('b', httpError(400))];
    const { ask } = open([a, b]);
    expect((await ask([image])).find((chunk) => chunk.type === 'error')).toMatchObject({
      errorText: '来源a：模型服务出错（503）；来源b：请求失败（400）：HTTP 400',
    });
  });
});

describe('一次调用', () => {
  /** 直接发一次请求，读完；messages 是发给模型的消息 */
  async function call(sources: [ModelSource, ...ModelSource[]], messages: ModelMessage[]) {
    const started = startModelCall({
      conversationId: 'c1',
      store: createMemoryStore(),
      logger: recordingLogger().logger,
      settings: {
        model: sources[0].model,
        sources: { sources },
        maxRetries: 0,
        timeouts: { firstChunkMs: 60_000, chunkMs: 60_000 },
      },
      logFields: {},
      notify: () => {},
      kind: { purpose: 'summary' },
    });
    await started.stream('', messages, undefined, 's1').consumeStream();
    return started;
  }
  const user: ModelMessage = { role: 'user', content: '看看' };

  it('只给没有思考的工具调用补空的思考：没换过来源时不补，没调工具的话也不补', async () => {
    const messages: ModelMessage[] = [
      user,
      { role: 'assistant', content: '我先看看' },
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'snap', input: {} }],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c1',
            toolName: 'snap',
            output: { type: 'text', value: '好了' },
          },
        ],
      },
    ];
    const [a, b] = [source('a', answer('好'), unauthorized()), source('b', answer('好'))];
    // 带着会话请求头时同样不补
    await call([{ ...a, sessionHeaders: (id) => ({ 'X-Session-Id': id }) }, b], messages);
    await call([a, b], messages);
    const added = ({ prompt }: CallOptions) =>
      prompt
        .filter(({ role }) => role === 'assistant')
        .map(({ providerOptions }) => providerOptions?.openaiCompatible);
    expect(a.model.doStreamCalls.map(added)).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(b.model.doStreamCalls.map(added)).toEqual([[undefined, { reasoning_content: '' }]]);
  });

  it('错误不是最后一家的（如读写库）：不算几家都失败', async () => {
    const [a, b, c] = [
      source('a', unauthorized()),
      source('b', answer('好')),
      source('c', httpError(400)),
    ];
    const busy = new Error('SQLITE_BUSY');
    expect((await call([a, b], [user])).failures(busy)).toEqual([]);
    const failed = await call([a, c], [user]);
    expect(failed.failures(busy).map(({ name }) => name)).toEqual(['来源a', '来源c']);
  });
});

describe('整理记忆的 2 分钟每家一份', () => {
  /** 开始压缩，从这里起计时器是假的；reach 走到每家各收到这么几次请求 */
  async function compacting(sources: [Source, ...Source[]]) {
    const { conversation, store, entries, ask } = open(sources, {
      timeouts: { firstChunkMs: 600_000, chunkMs: 600_000 },
      curateTools: ['snap'],
      maxRetries: 1,
    });
    await ask();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() });
    const compacted = conversation.compact({ by: alice });
    const reach = (...counts: number[]) =>
      walkUntil(() => requests(...sources).join() === counts.join());
    return { compacted, reach, store, entries };
  }

  it('第一家到时换下一家，重新算；下一家也到时才失败，摘要照常', async () => {
    // 请求记录里也写明是整理记忆的时限，不是等模型输出的
    const recorded: NewRequest[] = [];
    const recorder = createRequestRecorder({
      log: { record: async (request) => void recorded.push(request) },
      logger: recordingLogger().logger,
      secrets: { redact: (text) => text },
      fetch: (_url, init) =>
        new Promise((_resolve, reject) =>
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason as Error)),
        ),
    });
    const hung: AbortSignal[] = [];
    const hangs = ({ abortSignal }: CallOptions): Reply => {
      hung.push(abortSignal!);
      const init = { method: 'POST', body: '{}', signal: abortSignal ?? null };
      recorder.fetch('http://mock.test', init).catch(() => {});
      return 'hang';
    };
    const a = source('a', answer('好'), hangs, answer('摘要'));
    const b = source('b', hangs);
    const { compacted, reach, store, entries } = await compacting([a, b]);
    const stopped = () => hung.map(({ aborted }) => aborted);

    await reach(2, 0);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(stopped()).toEqual([false]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped()[0]).toBe(true);

    await reach(2, 1);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(stopped()).toEqual([true, false]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(stopped()).toEqual([true, true]);

    expect((await walkTo(compacted)).result).toBe('compacted');
    expect(requests(a, b)).toEqual([3, 1]);
    await recorder.flush();
    expect(recorded).toMatchObject([
      {
        purpose: 'curate',
        response: { error: expect.stringContaining('整理记忆超过 120 秒的时限') },
      },
      {
        purpose: 'curate',
        response: { error: expect.stringContaining('整理记忆超过 120 秒的时限') },
      },
    ]);

    const [, curate] = await store.calls();
    expect(curate).toMatchObject({ purpose: 'curate', outcome: 'failed', model: 'model-b' });
    expect(logsOf(entries, 'model.switch').map(({ fields }) => fields.failure)).toEqual([
      'timeout',
    ]);
    expect(logsOf(entries, 'memory_curate.failed')[0]!.fields).toMatchObject({
      error: { message: '整理记忆超过 120 秒的时限' },
    });
  });

  it('在第一家等着重试时到时：不等了，换下一家', async () => {
    const busy = new APICallError({
      message: 'busy',
      url: 'http://mock.test',
      requestBodyValues: {},
      statusCode: 429,
      responseHeaders: { 'retry-after-ms': '59000' },
    });
    const a = source('a', answer('好'), busy, answer('摘要'));
    const b = source('b', answer('整理好了'));
    const { compacted, reach, store } = await compacting([a, b]);

    // 等着重试用的不是假的计时器，这一等（59 秒）在测试里等不完
    await reach(2, 0);
    await vi.advanceTimersByTimeAsync(119_000);
    expect(requests(a, b)).toEqual([2, 0]);
    await vi.advanceTimersByTimeAsync(1000);
    await reach(2, 1);

    expect((await walkTo(compacted)).result).toBe('compacted');
    const [, curate] = await store.calls();
    expect(curate).toMatchObject({ purpose: 'curate', outcome: 'completed', model: 'model-b' });
  });
});

describe('流里报的错', () => {
  const raw: Array<[name: string, error: unknown]> = [
    ['只有说明', { message: 'upstream closed' }],
    ['说明、type、code', { message: 'refused', type: 'invalid_request_error', code: null }],
    ['状态码写在 code 里', { message: 'busy', code: '503' }],
    ['状态码写在 status 里', { message: 'busy', status: 429, code: 'slow' }],
    ['外面包着 error', { type: 'error', error: { message: 'inner', code: 400 } }],
    ['外面包着 response.error', { response: { error: { message: 'inner', type: 'x' } } }],
    ['说了能不能重试', { message: 'x', statusCode: 400, is_retryable: true }],
    ['过载', { message: 'Overloaded' }],
    ['内部错误', { message: 'Internal server error' }],
    ['没有说明', { code: 500 }],
    ['文字', '上游中断'],
    ['空的', null],
    ['已经是错误', new Error('断开')],
  ];
  it.each(raw)('整理成和 SDK 给的一样：%s', async (_name, error) => {
    let given: unknown;
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream<StreamPart>({ chunks: [{ type: 'error', error }] }),
      }),
    });
    const { stream } = streamText({
      model,
      prompt: '在吗',
      onError: (event) => void (given = event.error),
    });
    for await (const part of stream) void part;

    const fields = (value: unknown) =>
      StreamProviderError.isInstance(value)
        ? {
            message: value.message,
            type: value.type,
            code: value.code,
            statusCode: value.statusCode,
            isRetryable: value.isRetryable,
          }
        : value;
    expect(fields(streamError(error))).toEqual(fields(given));
  });
});

it.each<[reason: SwitchReason, error: unknown, text: string]>([
  ['content-filter', undefined, '内容被「主网关」拒绝，已改用「备用」'],
  ['unreachable', httpError(), '无法连接「主网关」，已改用「备用」'],
  ['balance', httpError(402), '「主网关」余额不足，已改用「备用」'],
  ['auth', httpError(401), '「主网关」的 API key 无效或无权限，已改用「备用」'],
  ['not-found', httpError(404), '「主网关」的接口地址或模型有误，已改用「备用」'],
  ['rate-limit', httpError(429), '「主网关」请求过于频繁，已改用「备用」'],
  ['server', httpError(503), '「主网关」出错（503），已改用「备用」'],
  ['timeout', undefined, '「主网关」响应超时，已改用「备用」'],
  ['interrupted', httpError(200), '「主网关」输出中断，已改用「备用」'],
  ['other', httpError(400), '「主网关」请求失败（400），已改用「备用」'],
  ['other', httpError(307), '「主网关」请求失败（307），已改用「备用」'],
  ['context-limit', undefined, '上下文超过「主网关」的上限，已改用「备用」'],
])('换来源的那句话：%s', (reason, error, text) => {
  expect(switchText(reason, '主网关', '备用', error)).toBe(text);
});
