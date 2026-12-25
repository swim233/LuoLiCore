import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createConversation,
  createMemoryFileStore,
  defineTool,
  generateGist,
  installTools,
  runWorker,
  TextAndImages,
  type CallSource,
  type ModelCall,
  type NewFile,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { fixedSettings, readAll, recordingLogger } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  delta,
  half,
  inTurn,
  parts,
  refuses,
  reports,
  startSource,
  timeouts,
  unreadableFiles,
  type Options,
  type Respond,
  type Started,
} from './test-sources.js';

// 模型调用表里请求过的各家来源：照先后各一行，请求次数、用量加起来等于整次的

afterAll(closeAll);

const alice = { id: 'u1', name: 'Alice' };
const picture: NewFile = {
  data: Uint8Array.from([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...[0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52],
    ...[0, 0, 3, 32, 0, 0, 2, 88, 8, 6, 0, 0, 0],
  ]),
  mediaType: 'image/png',
};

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
  {
    files = [],
    abortSignal,
    onSwitch,
    ...options
  }: Options & { files?: NewFile[]; abortSignal?: AbortSignal; onSwitch?: () => void } = {},
) {
  const { sources, model, tools } = parts(started, options);
  const store = createMemoryStore();
  const { logger } = recordingLogger();
  const conversation = createConversation({
    settings: fixedSettings({ model, sources, maxRetries: options.maxRetries ?? 2, timeouts }),
    prompts: testPrompts('你是测试助手'),
    store,
    conversationId: 'c1',
    logger: {
      ...logger,
      warn: (fields, message) => {
        logger.warn(fields, message);
        if (message === 'model.switch') onSwitch?.();
      },
    },
    tools,
    fileStore: createMemoryFileStore(),
  });
  await conversation.append({ author: alice, text: '摇一下铃', files });
  await readAll(conversation.reply(abortSignal ? { abortSignal } : {}));
  await conversation.close();
  const [call] = await store.calls();
  return call;
}

/** 用这几家做一个 worker */
async function work(
  started: readonly Started[],
  own: Partial<Pick<Parameters<typeof runWorker>[0], 'tools' | 'fileStore'>> = {},
) {
  const { sources, model, tools, rings } = parts(started);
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
    ...own,
  });
  const [call] = await store.calls();
  return { call, rings: rings() };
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

it('图换成占位以后又回到前面一家的，另起一行', async () => {
  const main = await startSource('主网关', () => refuses(401));
  const backup = await startSource('备用', inTurn(refuses(400), callsTool(1), refuses(503)));
  const third = await startSource('第三家', inTurn(refuses(402), says(2)));
  expect(rowsOf(await reply([main, backup, third], { files: [picture] }))).toEqual([
    'id-a model-a 1 auth',
    'id-b model-b 1 other',
    'id-c model-c 1 balance',
    'id-b model-b 4 server 100/40/10/1',
    'id-c model-c 1 200/80/20/2',
  ]);
});

it('几家都失败：都没有用量，做完过一步的也没有', async () => {
  const main = await startSource('主网关', inTurn(callsTool(1), refuses(402)));
  const backup = await startSource('备用', () => refuses(401));
  expect(rowsOf(await reply([main, backup]))).toEqual([
    'id-a model-a 2 balance',
    'id-b model-b 1 auth',
  ]);
});

it('报错以后又报了用量的，失败了同样没有用量', async () => {
  const main = await startSource('主网关', () => (response, send) => {
    send({ error: { message: 'upstream closed' } });
    return says(1)(response, send);
  });
  expect(rowsOf(await reply([main], { maxRetries: 0 }))).toEqual(['id-a model-a 1 interrupted']);
});

it('被中止的那一家不算失败', async () => {
  const controller = new AbortController();
  const main = await startSource('主网关', () => refuses(402));
  const backup = await startSource('备用', () => () => controller.abort());
  const call = await reply([main, backup], { abortSignal: controller.signal });
  expect(call).toMatchObject({ outcome: 'aborted' });
  expect(rowsOf(call)).toEqual(['id-a model-a 1 balance', 'id-b model-b 1']);
});

it('换到的那家还没有请求就中止了：没有它的行，整次的模型也不是它的', async () => {
  const controller = new AbortController();
  const main = await startSource('主网关', () => half(reports({ message: 'bad key', code: 401 })));
  const backup = await startSource('备用', () => says(1));
  const call = await reply([main, backup], {
    abortSignal: controller.signal,
    onSwitch: () => controller.abort(),
  });
  expect(backup.received).toHaveLength(0);
  expect(call).toMatchObject({ outcome: 'aborted', model: 'model-a' });
  expect(rowsOf(call)).toEqual(['id-a model-a 1 auth']);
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
  expect(rowsOf((await work([main, backup])).call)).toEqual([
    'id-a model-a 2 server 100/40/10/1',
    'id-b model-b 1 auth',
    'id-a model-a 1 200/80/20/2',
  ]);
});

describe('worker 断掉的那一步：流里先报错，又接着调工具、报用量', () => {
  const broken: Respond = (response, send) => {
    send({ error: { message: 'upstream closed' } });
    return callsTool(1)(response, send);
  };

  it('只有一家：读到报错就停了，工具没有执行，总数和这一行都没有它的用量', async () => {
    const main = await startSource('主网关', inTurn(broken, says(2)));
    const { call, rings } = await work([main]);
    expect(rings).toBe(0);
    expect(rowsOf(call)).toEqual(['id-a model-a 2 200/80/20/2']);
  });

  it('几家都失败以后接着做：同样停了', async () => {
    const main = await startSource('主网关', inTurn(refuses(401), says(2)));
    const backup = await startSource('备用', () => broken);
    const { call, rings } = await work([main, backup]);
    expect(rings).toBe(0);
    expect(rowsOf(call)).toEqual([
      'id-a model-a 1 auth',
      'id-b model-b 1 interrupted',
      'id-a model-a 1 200/80/20/2',
    ]);
  });
});

it.each([1, 2])(
  'worker 改短时工具执行过、随后失败了，那一步的用量照算，共 %i 家',
  async (count) => {
    const last = await startSource(
      '备用',
      inTurn(finishes(1, { content: '长'.repeat(2001) }, 'stop'), callsTool(2)),
    );
    const others = count === 1 ? [] : [await startSource('主网关', () => refuses(401))];
    const snap = defineTool({
      name: 'ring',
      description: '拍一张',
      input: z.object({}),
      execute: () => Promise.resolve(new TextAndImages({ text: '拍好了', images: [picture] })),
    });
    const { call } = await work([...others, last], {
      tools: installTools([snap], {}).tools,
      fileStore: unreadableFiles(1),
    });
    expect(call).toMatchObject({ outcome: 'completed' });
    expect(rowsOf(call).at(-1)).toBe('id-b model-b 2 300/120/30/3');
  },
);

it('概括：去掉关思考的参数再发的是同一行', async () => {
  const main = await startSource('主网关', () => refuses(400));
  const backup = await startSource('备用', () => says(1));
  const { sources, model } = parts([main, backup]);
  const store = createMemoryStore();
  await generateGist({
    conversationId: 'c1',
    store,
    settings: { model, sources, maxRetries: 2 },
    prompts: testPrompts('你是测试助手'),
    text: '明天几点去看书',
    limit: 12,
    logger: recordingLogger().logger,
  });
  const [call] = await store.calls();
  expect(rowsOf(call)).toEqual(['id-a model-a 2 other', 'id-b model-b 1 100/40/10/1']);
});
