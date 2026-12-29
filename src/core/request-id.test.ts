import { describe, expect, it } from 'vitest';
import { createConversation, createModel } from './index.js';
import { requestIdOf, type RequestIdSource } from './request-id.js';
import { fixedSettings, logsOf, readAll, recordingLogger } from './test-kit.js';
import { testPrompts } from './test-prompts.js';

// 日志 model.attempt 的 requestId：从哪里取、怎么整理，每次请求各记各的

describe('从哪里取', () => {
  const upstream = { 'x-request-id': 'upstream', 'request-id': 'plain', 'x-ds-request-id': 'ds' };
  const chars = '一二三四五六七八'.repeat(20);

  it.each<[name: string, source: RequestIdSource, requestId: string | undefined]>([
    [
      '几个头都有：取网关自己的',
      { headers: { ...upstream, 'x-oneapi-request-id': 'gateway' } },
      'gateway',
    ],
    ['错误体最外层的 request_id', { headers: {}, errorBody: '{"request_id":"body"}' }, 'body'],
    ['都没有', { headers: { date: 'today' }, errorBody: '{"error":"x"}' }, undefined],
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
  /** 发出 events 以后挂着，直到请求被中止 */
  const unfinished =
    (...events: string[]): Handler =>
    (signal) => {
      const queue = [...events];
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal?.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
        pull(controller) {
          const next = queue.shift();
          if (next !== undefined) return controller.enqueue(new TextEncoder().encode(next));
          return new Promise<void>(() => {});
        },
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream', 'x-request-id': 'r-1' },
      });
    };

  /** 回复一次，依次用 handlers 回应请求；给出每行 model.attempt 的字段 */
  async function attemptsOf(handlers: Handler[]) {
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
    await readAll(conversation.reply());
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

  it('说到一半停住，超时：带着响应头里的', async () => {
    expect(await attemptsOf([unfinished(chunk({ content: '半' }))])).toMatchObject([
      { phase: 'stream', timeout: true, requestId: 'r-1' },
    ]);
  });
});
