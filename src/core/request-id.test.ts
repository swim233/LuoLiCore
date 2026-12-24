import { describe, expect, it } from 'vitest';
import { createConversation, createModel, type MessageChunk } from './index.js';
import { requestIdOf, type RequestIdSource } from './request-id.js';
import { fixedSettings, logsOf, readAll, recordingLogger } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 日志 model.attempt 的 requestId：从哪里取、怎么整理，每一种结束方式都带着、每次请求各记各的

describe('从哪里取', () => {
  const upstream = { 'x-request-id': 'upstream', 'request-id': 'plain', 'x-ds-request-id': 'ds' };
  const chars = '一二三四五六七八'.repeat(20);

  it.each<[name: string, source: RequestIdSource, requestId: string | undefined]>([
    ['x-oneapi-request-id', { headers: { 'x-oneapi-request-id': 'gateway' } }, 'gateway'],
    ['x-request-id', { headers: { 'x-request-id': 'upstream' } }, 'upstream'],
    ['request-id', { headers: { 'request-id': 'plain' } }, 'plain'],
    ['x-ds-request-id', { headers: { 'x-ds-request-id': 'ds' } }, 'ds'],
    [
      '几个头都有：取网关自己的',
      { headers: { ...upstream, 'x-oneapi-request-id': 'gateway' } },
      'gateway',
    ],
    ['前面的头是空的：往后取', { headers: { ...upstream, 'x-request-id': ' ' } }, 'plain'],
    [
      '头和体都有：取头',
      { headers: { 'x-ds-request-id': 'ds' }, errorBody: '{"request_id":"body"}', id: 'chat' },
      'ds',
    ],
    ['错误体最外层的 request_id', { headers: {}, errorBody: '{"request_id":"body"}' }, 'body'],
    [
      '错误体 error 里的 requestId',
      { errorBody: '{"requestId":7,"error":{"message":"x","requestId":"inner"}}' },
      'inner',
    ],
    ['正常返回的 id', { headers: { date: 'today' }, id: 'chat' }, 'chat'],
    ['都没有', { headers: { date: 'today' }, errorBody: '{"error":"x"}' }, undefined],
    ['错误体不是 JSON 对象', { errorBody: '<html>request_id</html>' }, undefined],
    ['错误体是 null', { errorBody: 'null' }, undefined],
    [
      '去掉控制字符和首尾空白',
      { errorBody: '{"request_id":" a\\u0000b\\n\\u001b[31mc\\t "}' },
      'ab[31mc',
    ],
    ['整理完是空的', { errorBody: '{"request_id":"\\n"}', id: '' }, undefined],
    ['超长的截到 128 个字符', { id: chars }, chars.slice(0, 128)],
  ])('%s', (_name, source, requestId) => {
    expect(requestIdOf(source)).toEqual(requestId === undefined ? {} : { requestId });
  });
});

describe('model.attempt 的 requestId', () => {
  type Handler = (signal: AbortSignal | undefined) => Response;

  const chunk = (delta: object, finishReason: string | null = null, id?: string) =>
    `data: ${JSON.stringify({
      ...(id === undefined ? {} : { id }),
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })}\n\n`;
  const streamError = `data: ${JSON.stringify({ error: { message: '服务端过载' } })}\n\n`;
  const error =
    (headers: Record<string, string>, body = '{"error":{"message":"busy"}}'): Handler =>
    () =>
      new Response(body, { status: 503, headers: { 'retry-after-ms': '0', ...headers } });
  const stream =
    (headers: Record<string, string>, ...events: string[]): Handler =>
    () =>
      new Response(events.join(''), {
        headers: { 'content-type': 'text/event-stream', ...headers },
      });
  /** 发出 events 以后 then：断开，或者挂着直到请求被中止 */
  const unfinished =
    (then: 'drop' | 'hang', ...events: string[]): Handler =>
    (signal) => {
      const queue = [...events];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull(controller) {
          const next = queue.shift();
          if (next !== undefined) return controller.enqueue(new TextEncoder().encode(next));
          if (then === 'drop') return controller.error(new Error('断了'));
          return new Promise<void>(() => {});
        },
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream', 'x-request-id': 'r-1' },
      });
    };

  /** 回复一次，依次用 handlers 回应请求；给出每行 model.attempt 的字段 */
  async function attemptsOf(
    handlers: Handler[],
    { abortOn }: { abortOn?: MessageChunk['type'] } = {},
  ) {
    const { logger, entries } = recordingLogger();
    let calls = 0;
    const fetch = async (_url: unknown, init?: RequestInit) =>
      handlers[calls++]!(init?.signal ?? undefined);
    const conversation = createConversation({
      settings: fixedSettings({
        model: createModel({
          baseURL: 'http://fake.test/v1',
          modelId: 'm',
          fetch: fetch as typeof globalThis.fetch,
        }),
        timeouts: { firstChunkMs: 100, chunkMs: 100 },
      }),
      prompts: testPrompts('你是测试助手'),
      logger,
    });
    await conversation.append({ author: { id: 'u-alice', name: 'Alice' }, text: '在吗' });
    const controller = new AbortController();
    const reply = conversation.reply({ abortSignal: controller.signal });
    if (abortOn === undefined) await readAll(reply);
    else for await (const { type } of reply) if (type === abortOn) controller.abort();
    return logsOf(entries, 'model.attempt').map(({ fields }) => fields);
  }

  it('重试的每次请求各记各的：请求时失败、流里报错、成功；这次没有时不写，不带上一次的', async () => {
    const attempts = await attemptsOf([
      error({ 'x-request-id': 'r-1' }),
      stream({ 'x-request-id': 'r-2' }, chunk({ content: '半' }, null, 'chat-2'), streamError),
      error({}),
      error({}, '{"error":{"message":"busy","request_id":"r-4"}}'),
      stream({}, chunk({ content: '好' }, null, 'chat-5'), chunk({}, 'stop', 'chat-5')),
    ]);

    expect(attempts.map(({ phase, ok, requestId }) => [phase, ok, requestId])).toEqual([
      ['request', false, 'r-1'],
      ['stream', false, 'r-2'],
      ['request', false, undefined],
      ['request', false, 'r-4'],
      ['stream', true, 'chat-5'],
    ]);
    expect(attempts[2]).not.toHaveProperty('requestId');
  });

  it.each<[string, Handler, object, { abortOn?: MessageChunk['type'] }?]>([
    [
      '说到一半断开',
      unfinished('drop', chunk({ content: '半' })),
      { ok: false, failure: 'interrupted' },
    ],
    ['响应开始了、一直没有内容，超时', unfinished('hang'), { timeout: true }],
    ['说到一半停住，超时', unfinished('hang', chunk({ content: '半' })), { timeout: true }],
    [
      '说到一半被用户中止',
      unfinished('hang', chunk({ content: '半' })),
      { aborted: true },
      { abortOn: 'text-delta' },
    ],
  ])('%s：带着响应头里的', async (_name, handler, fields, options) => {
    expect(await attemptsOf([handler], options)).toMatchObject([
      { phase: 'stream', ...fields, requestId: 'r-1' },
    ]);
  });
});
