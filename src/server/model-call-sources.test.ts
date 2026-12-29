import { afterAll, expect, it } from 'vitest';
import { createConversation, runWorker, type CallSource, type ModelCall } from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, readAll, recordingLogger } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  delta,
  inTurn,
  parts,
  refuses,
  startSource,
  timeouts,
  type Options,
  type Respond,
  type Started,
} from './test-sources.js';

// 模型调用表里请求过的各家来源：照先后各一行，请求次数、用量加起来等于整次的

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };

/** 报的用量：输入 100 乘 n、缓存命中 40 乘 n、输出 10 乘 n、推理 n */
const reportsUsage = (n: number) => ({
  id: 'x',
  choices: [],
  usage: {
    prompt_tokens: 100 * n,
    completion_tokens: 10 * n,
    prompt_tokens_details: { cached_tokens: 40 * n },
    completion_tokens_details: { reasoning_tokens: n },
  },
});
const finishes =
  (n: number, value: object, reason: string): Respond =>
  (response, send) => {
    send(delta(value));
    send(delta({}, reason));
    send(reportsUsage(n));
    response.end('data: [DONE]\n\n');
  };
const says = (n: number) => finishes(n, { content: '好了' }, 'stop');
const ringing = {
  tool_calls: [
    { index: 0, id: 'call-1', type: 'function', function: { name: 'ring', arguments: '{}' } },
  ],
};
const callsTool = (n: number) => finishes(n, ringing, 'tool_calls');

const tokenColumns = ['inputTokens', 'cacheReadTokens', 'outputTokens', 'reasoningTokens'] as const;
const tokensOf = (row: ModelCall | CallSource) => tokenColumns.map((name) => row[name]);

/**
 * 各行写成「来源 模型 请求次数 失败的种类 四项用量」。先看过：请求次数加起来等于整次的，四项用量也各等于整次的，模型是最后一行的
 */
function rowsOf(call: ModelCall | undefined): string[] {
  const sources = call!.sources!;
  const sum = (values: Array<number | undefined>) =>
    values.every((value) => value === undefined)
      ? undefined
      : values.reduce<number>((total, value) => total + (value ?? 0), 0);
  expect(sum(sources.map(({ attempts }) => attempts))).toBe(call!.attempts);
  expect(tokenColumns.map((name) => sum(sources.map((source) => source[name])))).toEqual(
    tokensOf(call!),
  );
  expect(sources.at(-1)!.model).toBe(call!.model);
  return sources.map((source) => {
    const tokens = tokensOf(source).filter((value) => value !== undefined);
    return [
      source.sourceId,
      source.model,
      source.attempts,
      ...(source.failure ? [source.failure] : []),
      ...(tokens.length === 0 ? [] : [tokens.join('/')]),
    ].join(' ');
  });
}

/** 用这几家回一次 */
async function reply(
  started: readonly Started[],
  { abortSignal, ...options }: Options & { abortSignal?: AbortSignal } = {},
) {
  const { sources, model, tools } = parts(started, options);
  const store = createMemoryStore();
  const conversation = createConversation({
    settings: fixedSettings({ model, sources, maxRetries: options.maxRetries ?? 2, timeouts }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger: recordingLogger().logger,
    tools,
  });
  await conversation.append({ author: alice, text: '摇一下铃' });
  await readAll(conversation.reply(abortSignal ? { abortSignal } : {}));
  await conversation.close();
  const [call] = await store.calls();
  return call;
}

/** 用这几家做一个 worker */
async function work(started: readonly Started[]) {
  const { sources, model, tools } = parts(started);
  const store = createMemoryStore();
  await runWorker({
    conversation: { id: 'c1' },
    replyId: 'reply-1',
    triggers: [],
    store,
    settings: { model, sources, maxRetries: 0, timeouts: { ...timeouts, toolMs: 1000 } },
    prompts: testPrompts('你是测试助手'),
    instructions: '查清楚甲',
    tools,
    timeoutMs: 60_000,
    logger: recordingLogger().logger,
  });
  const [call] = await store.calls();
  return call;
}

it('没有换过的也有一行', async () => {
  const main = await startSource('主网关', inTurn(callsTool(1), refuses(503), says(2)));
  expect(rowsOf(await reply([main]))).toEqual(['id-a model-a 3 300/120/30/3']);
});

it('中途换：做完的步算在做它的那一家，失败的记下是哪一种', async () => {
  const main = await startSource('主网关', inTurn(callsTool(1), refuses(503)));
  const backup = await startSource('备用', () => refuses(401));
  const third = await startSource('第三家', inTurn(callsTool(2), says(3)));
  expect(rowsOf(await reply([main, backup, third]))).toEqual([
    'id-a model-a 4 server 100/40/10/1',
    'id-b model-b 1 auth',
    'id-c model-c 2 500/200/50/5',
  ]);
});

it('没报缓存、推理数的留空，不写成 0；同一家里有的步报了就算报了的', async () => {
  const reportsLess =
    (value: object, reason: string): Respond =>
    (response, send) => {
      send(delta(value));
      send(delta({}, reason));
      send({ id: 'x', choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } });
      response.end('data: [DONE]\n\n');
    };
  const main = await startSource(
    '主网关',
    inTurn(reportsLess(ringing, 'tool_calls'), reportsLess(ringing, 'tool_calls'), refuses(401)),
  );
  const backup = await startSource(
    '备用',
    inTurn(reportsLess(ringing, 'tool_calls'), callsTool(1), refuses(401)),
  );
  const third = await startSource('第三家', () => reportsLess({ content: '好了' }, 'stop'));
  const call = await reply([main, backup, third]);
  expect(call!.sources!.map(tokensOf)).toEqual([
    [200, undefined, 20, undefined],
    [200, 40, 20, 1],
    [100, undefined, 10, undefined],
  ]);
  expect(tokensOf(call!)).toEqual([500, 40, 50, 1]);
});

it('几家都失败：都没有用量，做完过一步的也没有', async () => {
  const main = await startSource('主网关', inTurn(callsTool(1), refuses(402)));
  const backup = await startSource('备用', () => refuses(401));
  expect(rowsOf(await reply([main, backup]))).toEqual([
    'id-a model-a 2 balance',
    'id-b model-b 1 auth',
  ]);
});

it('被中止的那一家不算失败', async () => {
  const controller = new AbortController();
  const main = await startSource('主网关', () => refuses(402));
  const backup = await startSource('备用', () => () => controller.abort());
  const call = await reply([main, backup], { abortSignal: controller.signal });
  expect(call).toMatchObject({ outcome: 'aborted' });
  expect(rowsOf(call)).toEqual(['id-a model-a 1 balance', 'id-b model-b 1']);
});

it('中途超过上下文上限换掉的不算失败；没有请求过就跳过的没有行', async () => {
  const main = await startSource('主网关', () => callsTool(5));
  const backup = await startSource('备用', () => says(1));
  const third = await startSource('第三家', () => says(1));
  const extras = (name: string) => (name === '第三家' ? {} : { contextLimit: 300 });
  expect(rowsOf(await reply([main, backup, third], { extras }))).toEqual([
    'id-a model-a 1 500/200/50/5',
    'id-c model-c 1 100/40/10/1',
  ]);
});

it('worker 几家都失败以后从第一家接着做的，另起一行', async () => {
  const main = await startSource('主网关', inTurn(callsTool(1), refuses(503), says(2)));
  const backup = await startSource('备用', () => refuses(401));
  expect(rowsOf(await work([main, backup]))).toEqual([
    'id-a model-a 2 server 100/40/10/1',
    'id-b model-b 1 auth',
    'id-a model-a 1 200/80/20/2',
  ]);
});
