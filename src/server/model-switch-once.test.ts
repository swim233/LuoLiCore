import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createCaptioner,
  createMemoryFileStore,
  createMemoryStorage,
  defineTool,
  runMemoryMerge,
  ToolError,
  type FileUploads,
  type ModelSource,
} from '../core/index.js';
import { createMemoryStore } from '../core/storage/memory.js';
import { logsOf, recordingLogger, until } from '../core/test-kit.js';
import { testPrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import {
  callsTool,
  cases,
  failsAt,
  half,
  inTurn,
  letters,
  parts,
  pass,
  refuses,
  says,
  startSource,
  timeouts,
  useClock,
  type Options,
  type Respond,
  type Started,
} from './test-sources.js';

// 描述图片（概括走的是同一段）、合并往事换来源，规矩同 model-switch.test.ts

afterAll(closeAll);

/** 描述图片、合并往事各做一次。result 是写出来的描述，或者怎么结束的 */
type Once = {
  result: string;
  reported: string[];
  entries: ReturnType<typeof recordingLogger>['entries'];
  calls: Awaited<ReturnType<ReturnType<typeof createMemoryStore>['calls']>>;
};
type OnceOptions = Options & { timeoutMs?: number; abortSignal?: AbortSignal };
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function newStore() {
  const storage = createMemoryStorage();
  const conversationId = await storage.createConversation({ platform: 'web' });
  return { storage, conversationId, store: await storage.openConversation(conversationId) };
}

/** 写同一张图的描述 times 次；给了 then 时名单再换成这几家写一次 */
async function describeImage(
  started: readonly Started[],
  {
    maxRetries = 2,
    timeoutMs = timeouts.firstChunkMs,
    abortSignal,
    times = 1,
    then,
    ...options
  }: OnceOptions & { times?: number; then?: readonly Started[] } = {},
): Promise<Once> {
  const { sources, model, reported } = parts(started, options);
  let list = sources;
  const { storage, conversationId, store } = await newStore();
  const fileStore = createMemoryFileStore();
  const { logger, entries } = recordingLogger();
  const captioner = createCaptioner({
    storage,
    fileStore,
    prompts: testPrompts('不该出现的人设'),
    settings: () => ({ enabled: true, model, sources: list, maxRetries }),
    logger,
    timeoutMs,
  });
  abortSignal?.addEventListener('abort', () => void captioner.close());
  const url = await fileStore.save({ data: png, mediaType: 'image/png' });
  const request = async () => {
    captioner.request([{ url, kind: 'image' }], { conversationId, store });
    // 比几家的时限加起来还久
    await captioner.wait([url], { timeoutMs: 10 * timeoutMs });
  };
  for (let time = 0; time < times; time++) await request();
  if (then) {
    expect((await captioner.lookup([url])).get(url)?.caption).toBeUndefined();
    list = parts(then).sources;
    await request();
  }
  await captioner.close();
  const caption = (await captioner.lookup([url])).get(url)?.caption;
  const result = caption?.text ?? caption?.status ?? '没有记';
  if (caption?.status === 'done') expect(caption.model).toBe((await store.calls()).at(-1)!.model);
  return { result, reported, entries, calls: await store.calls() };
}

/** 合并的工具第一次执行时要她重交，之后成功 */
async function mergeOnce(
  started: readonly Started[],
  { maxRetries = 2, timeoutMs, ...options }: Omit<OnceOptions, 'abortSignal'> = {},
): Promise<Once> {
  const { sources, model, reported } = parts(started, options);
  const { storage, conversationId, store } = await newStore();
  await storage.addMemory({
    conversationId,
    content: 'Alice 去过苏州',
    by: 'assistant',
    at: '2026-11-20T02:00:00.000Z',
  });
  const { logger, entries } = recordingLogger();
  let rings = 0;
  const definition = defineTool({
    name: 'ring',
    description: '测试用的合并工具',
    input: z.object({}),
    execute: () => {
      if (++rings === 1) throw new ToolError('请重交');
      return '已合并';
    },
  });
  const { outcome } = await runMemoryMerge({
    conversationId,
    store,
    settings: {
      model,
      sources,
      maxRetries,
      timeouts: { ...timeouts, toolMs: 1000 },
    },
    prompts: testPrompts('不该出现的人设'),
    digest: undefined,
    memories: await storage.listMemories(conversationId),
    tool: { definition, env: {} },
    logger,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  return { result: outcome, reported, entries, calls: await store.calls() };
}

/** 换来源的日志：从哪个模型到哪个、为什么、什么用途 */
const switches = ({ entries }: Pick<Once, 'entries'>) =>
  logsOf(entries, 'model.switch').map(({ fields }) => [
    fields.fromModel,
    fields.toModel,
    fields.failure,
    fields.purpose,
  ]);
/** 每次请求的日志写的是哪一家的 */
const asked = ({ entries }: Pick<Once, 'entries'>) =>
  logsOf(entries, 'model.attempt').map(({ fields }) => `${fields.sourceId} ${fields.modelId}`);
/** 各家最后一次请求的日志里写的失败，照先后，写成「主网关 auth」；最后成功的没有 */
function lastAttempts({ entries }: Pick<Once, 'entries'>, started: readonly Started[]): string[] {
  const attempts = logsOf(entries, 'model.attempt').map(({ fields }) => fields);
  return started.flatMap(({ source }) => {
    const failure = attempts.findLast(({ sourceId }) => sourceId === source.id)?.failure;
    return failure === undefined ? [] : [`${source.name} ${failure as string}`];
  });
}
const times = <T>(count: number, item: T): T[] => Array.from({ length: count }, () => item);
/** 收到的请求关没关思考 */
const thinking = ({ received }: Started) =>
  received.map(({ body }) => (body.thinking === undefined ? '没提' : '关'));

describe.concurrent('描述图片', () => {
  // 拒收（400）先去掉关思考的参数再发一次；503 重试满再换
  it.each([
    ['400', 2, ['关', '没提']],
    ['503', cases['503']!.requests, times(cases['503']!.requests, '关')],
  ] as const)('换来源：%s', async (name, requests, asks) => {
    const one = cases[name]!;
    for (const failing of [1, 2]) {
      const started = await Promise.all(
        ['主网关', '备用', '第三家']
          .slice(0, failing + 1)
          .map((source, at) =>
            startSource(source, () => (at < failing ? one.failure : says('铃铛'))),
          ),
      );
      const once = await describeImage(started);

      expect(once.result).toBe('铃铛');
      expect(started.map(({ received }) => received.length)).toEqual([
        ...times(failing, requests),
        1,
      ]);
      // 每家都先关着思考问
      expect(started.map(thinking)).toEqual([...times(failing, asks), ['关']]);
      expect(switches(once)).toEqual(
        [
          ['model-a', 'model-b', one.kind, 'caption'],
          ['model-b', 'model-c', one.kind, 'caption'],
        ].slice(0, failing),
      );
      const [last, ...before] = started.map(({ source }) => source).reverse();
      expect(once.reported).toEqual([
        ...before.reverse().map((source) => `${source.name} ${one.kind}`),
        `${last!.name} ok`,
      ]);
      expect(asked(once)).toEqual(
        started.flatMap(({ source, received }) =>
          times(received.length, `${source.id} ${source.model.modelId}`),
        ),
      );
      expect(once.calls).toMatchObject([
        {
          purpose: 'caption',
          outcome: 'completed',
          model: last!.model.modelId,
          attempts: failing * requests + 1,
          steps: 1,
        },
      ]);
    }
  });

  it('几家都失败，只有最后一家拒收：不记成读不了，日志和报出去的写最后一家的', async () => {
    const { failure, kind } = cases['400']!;
    const backup = await startSource('备用', () => failure);
    const alone = await startSource('备用', () => failure);
    const main = await startSource('主网关', () => refuses(402));
    const both = await describeImage([main, backup]);
    const single = await describeImage([alone]);

    // 只有一家时拒收就记成读不了；另一家是欠费，这张图也许它看得了
    expect(single.result).toBe('unreadable');
    expect(both.result).toBe('pending');
    expect(backup.received).toHaveLength(alone.received.length);
    // 报出去的和每次请求的日志写的一样
    expect(single.reported).toEqual([`备用 ${kind}`]);
    expect(both.reported).toEqual(['主网关 balance', ...single.reported]);
    expect(both.reported).toEqual(lastAttempts(both, [main, backup]));
    const [call] = single.calls;
    expect(both.calls).toMatchObject([
      { outcome: 'failed', error: call!.error, attempts: call!.attempts + 1, model: 'model-b' },
    ]);
  });
});

// 考时限的，用假时钟，不并发
describe('描述图片', () => {
  beforeEach(useClock);
  it('时限每家一份；等着重试时到了也换', async () => {
    const timeoutMs = 30_000;
    const slow: Respond = async (response, send) => {
      await pass(20_000);
      says('铃铛')(response, send);
    };
    const busy: Respond = (response, send) => {
      refuses(429, { message: 'busy' }, { 'retry-after-ms': '30000' })(response, send);
      return pass(timeoutMs);
    };
    for (const failure of [() => pass(timeoutMs), busy]) {
      const started = [
        await startSource('主网关', () => failure),
        await startSource('备用', () => slow),
      ];
      const once = await describeImage(started, { timeoutMs });
      expect(once.result).toBe('铃铛');
      expect(started.map(({ received }) => received.length)).toEqual([1, 1]);
      expect(switches(once)).toEqual([['model-a', 'model-b', 'timeout', 'caption']]);
    }
  });
});

it('描述：整个来源用不了时，跳过后面它的另一项', async () => {
  const main = await startSource('主网关', () => refuses(401));
  const backup = await startSource('备用', () => refuses(503));
  const third = await startSource('第三家', () => says('好了'));
  const result = await describeImage([main, backup, main, third], { maxRetries: 0 });
  expect(result.result).toBe('好了');
  expect(result.reported).toEqual(['主网关 auth', '备用 server', '第三家 ok']);
  expect(main.received).toHaveLength(1);

  // 后面只有它自己的：就当没有下一家，不再多试
  main.received.length = 0;
  const alone = await describeImage([main, main], { maxRetries: 0 });
  expect(alone.reported).toEqual(['主网关 auth']);
  expect(main.received).toHaveLength(1);
});

describe('描述图片的名单', () => {
  it('几家都拒收才记成读不了', async () => {
    const started = [
      await startSource('主网关', () => refuses(400)),
      await startSource('备用', () => refuses(413)),
    ];
    const once = await describeImage(started, { times: 2 });
    expect(once.result).toBe('unreadable');
    expect(started.map(({ received }) => received.length)).toEqual([2, 2]);
  });

  it('不支持图片的跳过；一家支持的都没有时不发请求、不算失败，加了支持的以后写得出来', async () => {
    const main = await startSource('主网关', () => says('不该请求'));
    const backup = await startSource('备用', () => says('一张图'));
    const noImages = (...names: string[]) => ({
      extras: (name: string) => ({ images: !names.includes(name) }),
    });
    const once = await describeImage([main, backup], noImages('主网关'));
    expect(once.result).toBe('一张图');
    expect(once.reported).toEqual(['备用 ok']);
    expect(logsOf(once.entries, 'caption.start')[0]!.fields.modelId).toBe('model-b');

    const none = await describeImage([main], { ...noImages('主网关'), times: 4, then: [backup] });
    expect(none.result).toBe('一张图');
    expect(logsOf(none.entries, 'caption.no_image_source').map(({ fields }) => fields)).toEqual(
      times(4, { conversationId: expect.any(String), image: expect.any(String), kind: 'image' }),
    );
    expect(none.calls).toHaveLength(1);
    expect(main.received).toEqual([]);
    expect(backup.received).toHaveLength(2);
  });

  it('文件 id 各用各的账号的；失效时在这一家用数据重发，不算失败', async () => {
    const forgotten: string[] = [];
    const uploads = (name: string): Partial<ModelSource> => {
      if (name === '第三家') return {};
      const fileUploads: FileUploads = {
        account: name,
        idOf: () => Promise.resolve(`file-${letters[name]!}`),
        forget: async (ids) => void forgotten.push(...ids),
      };
      return { fileUploads };
    };
    const expired = refuses(400, { message: 'file_ids do not exist' });
    const main = await startSource('主网关', () => refuses(401));
    const backup = await startSource('备用', inTurn(expired, refuses(401)));
    const third = await startSource('第三家', () => says('一张图'));
    const once = await describeImage([main, backup, third], { extras: uploads });

    expect(once.result).toBe('一张图');
    const sent = [main, backup, third].map(({ received }) =>
      received.map(({ body }) => {
        const text = JSON.stringify(body);
        return (
          /file-[ab]\b/.exec(text)?.[0] ?? (text.includes('data:image/png') ? '数据' : '没有图')
        );
      }),
    );
    expect(sent).toEqual([['file-a'], ['file-b', '数据'], ['数据']]);
    expect(forgotten).toEqual(['file-b']);
    expect(logsOf(once.entries, 'caption.file_refs_expired').map(({ fields }) => fields)).toEqual([
      expect.objectContaining({ sourceId: 'id-b', modelId: 'model-b' }),
    ]);

    // 失效的那次不占重试次数
    const busy = refuses(503);
    const retrying = await startSource('主网关', inTurn(expired, busy, busy, says('一张图')));
    const spare = await startSource('备用', () => says('不该请求'));
    const again = await describeImage([retrying, spare], { extras: uploads });
    expect(again.result).toBe('一张图');
    expect(spare.received).toEqual([]);
  });
});

// 考时限的，用假时钟，不并发
describe('合并往事', () => {
  beforeEach(useClock);
  it('整次的时限每家一份', async () => {
    // 比等第一段、两段之间的短。来源只拨过它：到时没有断开正在发的请求，就一直等下去
    const options = { timeoutMs: 30_000 };
    const stops = () => pass(options.timeoutMs);
    const slow: Respond = async (response, send) => {
      await pass(20_000);
      callsTool(response, send);
    };
    const main = await startSource('主网关', failsAt(2, stops));
    const backup = await startSource('备用', () => slow);
    const once = await mergeOnce([main, backup], options);
    expect(once.result).toBe('submitted');
    expect(switches(once)).toEqual([['model-a', 'model-b', 'timeout', 'merge']]);

    // 最后一家到了时限同样报，只报一次；说到一半卡住的也算
    for (const stuck of [stops, half(stops)]) {
      const last = await startSource('备用', () => stuck);
      const { result, reported } = await mergeOnce([main, last], options);
      expect(result).toBe('failed');
      expect(reported.filter((line) => !line.endsWith(' ok'))).toEqual([
        '主网关 timeout',
        '备用 timeout',
      ]);
    }
    const stuck = await startSource('备用', () => stops);
    const failed = await mergeOnce([main, stuck], options);
    expect(logsOf(failed.entries, 'memory_merge.failed')[0]!.fields).toMatchObject({
      failure: 'timeout',
      error: { message: '合并往事超过 30 秒的时限' },
    });
  });
});

it('合并往事不比上下文上限', async () => {
  const main = await startSource('主网关', () => (response, send) => {
    send({ id: 'x', choices: [], usage: { prompt_tokens: 5000, completion_tokens: 10 } });
    callsTool(response, send);
  });
  const backup = await startSource('备用', () => callsTool);
  const once = await mergeOnce([main, backup], {
    extras: (name) => (name === '主网关' ? { contextLimit: 100 } : {}),
  });
  expect(once.result).toBe('submitted');
  expect(once.calls).toMatchObject([{ steps: 2, model: 'model-a' }]);
  // 量到了大小，确实超过了上限
  expect(once.calls[0]!.inputTokens).toBeGreaterThan(100);
  expect([main, backup].map(({ received }) => received.length)).toEqual([2, 0]);
});

it('描述图片：在第一家等着重试时中止', async () => {
  const busy = refuses(429, { message: 'busy' }, { 'retry-after-ms': '30000' });
  const main = await startSource('主网关', () => busy);
  const backup = await startSource('备用', () => says('不该请求'));
  const controller = new AbortController();
  const pending = describeImage([main, backup], { abortSignal: controller.signal });
  await until(() => main.received.length === 1, 10_000);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const at = performance.now();
  controller.abort();
  const once = await pending;

  expect(performance.now() - at).toBeLessThan(500);
  expect(once.result).toBe('没有记');
  expect([main, backup].map(({ received }) => received.length)).toEqual([1, 0]);
  expect(once.calls).toMatchObject([{ outcome: 'aborted', attempts: 1 }]);
  expect(once.reported).toEqual([]);
});
