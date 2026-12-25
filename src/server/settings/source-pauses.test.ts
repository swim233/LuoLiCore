import { afterEach, describe, expect, it } from 'vitest';
import { generateGist, runWorker, type FailureKind, type SourceList } from '../../core/index.js';
import { createMemoryStore } from '../../core/storage/memory.js';
import { testPrompts } from '../../core/test-prompts.js';
import { fakeClock, recordingLogger } from '../test-kit.js';
import type {
  LiveEvent,
  ModelPurpose,
  ModelSourcesResponse,
  ModelSourcesStatus,
  SettingsEvent,
} from '../types.js';
import {
  captionSource,
  conversationSource,
  gistSource,
  mergeSource,
  workerSource,
} from './runtime.js';
import { createSourcePauses } from './source-pauses.js';
import {
  answer,
  gate,
  httpError,
  modelService,
  waitUntil,
  type EndpointCall,
  type Route,
} from './test-model.js';

// 用哪几家模型来源：照设置排的先后，各用途另选的模型，失败以后的暂停。经真的设置、会话管理和接口走一遍，来源是按主机名分的假服务

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const start = '2026-12-25T00:00:00.000Z';
const minutes = (count: number) => count * 60_000;
const after = (ms: number) => new Date(new Date(start).getTime() + ms).toISOString();

const sourceOf = (letter: string, name: string) => ({
  id: letter,
  name,
  baseURL: `http://${letter}.test/v1`,
  apiKey: `sk-${letter}-0123456789`,
  models: [{ id: `model-${letter}` }, { id: `mini-${letter}` }],
  currentModel: `model-${letter}`,
});
const names = { a: '主网关', b: '备用', c: '第三家' } as const;
type Letter = keyof typeof names;

/** 几个来源各照 routes 回；没有写的当作连不上。asked 是各来源收到的请求，写成「主机 模型」 */
async function setup(
  letters: readonly Letter[],
  routes: Partial<Record<Letter, Route>>,
  {
    purposes = {},
    ...options
  }: { purposes?: object } & Partial<Parameters<typeof modelService>[0]> = {},
) {
  const clock = fakeClock(start);
  const t = await modelService({
    file: {
      modelSources: { sources: letters.map((id) => sourceOf(id, names[id])), purposes },
    },
    routes: Object.fromEntries(Object.entries(routes).map(([id, route]) => [`${id}.test`, route])),
    clock,
    ...options,
  });
  cleanups.push(t.cleanup);
  /** 这之后收到的请求 */
  const asked = async (run: () => Promise<unknown>) => {
    const before = t.endpoints.calls.length;
    await run();
    return t.endpoints.calls.slice(before).map(({ host, model }) => `${host[0]} ${model}`);
  };
  /** 接口给的各来源的状态 */
  const status = async () => {
    const { sources, using } = (await t.get()).modelSources!;
    const paused = sources.flatMap((source) =>
      source.paused ? [[source.id, source.paused.until] as const] : [],
    );
    return { using, paused: Object.fromEntries(paused) };
  };
  const pushed = () => t.events.of('model-sources').map(({ data }) => data as ModelSourcesStatus);
  return { ...t, clock, asked, status, pushed };
}

const namesOf = ({ sources }: SourceList) =>
  sources.map(({ id, model }) => `${id} ${model.modelId}`);

const good: Route = (call) => answer(call, '好');

describe('哪种失败暂停什么', () => {
  it.each<[FailureKind, number | undefined, 'source' | 'model' | undefined]>([
    ['unreachable', undefined, 'source'],
    ['balance', 402, 'source'],
    ['auth', 401, 'source'],
    ['auth', 403, 'model'],
    ['timeout', undefined, 'model'],
    ['not-found', 404, 'model'],
    ['rate-limit', 429, 'model'],
    ['server', 503, 'model'],
    ['content-filter', 400, undefined],
    ['interrupted', undefined, undefined],
    ['other', 400, undefined],
  ])('%s %s：%s', async (kind, statusCode, scope) => {
    const { parsed, clock } = await setup(['a', 'b'], {});
    const [source] = parsed.settings.modelSources().sources;
    let changes = 0;
    const pauses = createSourcePauses({
      settings: parsed.settings,
      onChange: () => changes++,
      logger: recordingLogger().logger,
      clock,
    });
    pauses.failed(source, 'model-a', kind, statusCode);
    const until = scope && new Date(after(minutes(5)));
    expect(pauses.pauseOf(source, 'model-a')?.until).toEqual(until);
    expect(pauses.pauseOf(source, 'mini-a')?.until).toEqual(scope === 'source' ? until : undefined);
    expect(changes).toBe(scope ? 1 : 0);

    // 别的模型成了：整个来源的恢复，只暂停一个模型的不动
    pauses.worked(source, 'mini-a');
    expect(pauses.pauseOf(source, 'model-a')?.until).toEqual(scope === 'model' ? until : undefined);
    pauses.worked(source, 'model-a');
    expect(pauses.pauseOf(source, 'model-a')?.until).toBeUndefined();
    expect(changes).toBe(scope ? 2 : 0);
  });
});

describe('暂停', () => {
  it('一个会话碰到第一家连不上，5 分钟内别的会话直接用备用；到时间再试第一家，又失败重新算；每次都推给面板、记日志', async () => {
    const { send, asked, status, clock, pushed, logs, events, endpoints } = await setup(
      ['a', 'b'],
      { b: good },
    );
    expect(await status()).toEqual({ using: 'a', paused: {} });
    expect(await asked(() => send('一'))).toEqual(['a model-a', 'b model-b']);
    expect(await status()).toEqual({ using: 'b', paused: { a: after(minutes(5)) } });

    // 因为暂停跳过的不提示
    const live = () => events.of('live').map(({ data }) => data as LiveEvent);
    const switches = () => live().filter(({ type }) => type === 'switch').length;
    await waitUntil(() => switches() === 1);
    clock.advance(minutes(4));
    expect(await asked(() => send('二'))).toEqual(['b model-b']);
    expect(switches()).toBe(1);

    clock.advance(minutes(1));
    expect(await status()).toEqual({ using: 'a', paused: {} });
    expect(await asked(() => send('三'))).toEqual(['a model-a', 'b model-b']);
    expect(await status()).toEqual({ using: 'b', paused: { a: after(minutes(10)) } });

    clock.advance(minutes(5));
    endpoints.routes['a.test'] = good;
    expect(await asked(() => send('四'))).toEqual(['a model-a']);

    await waitUntil(() => pushed().length === 4);
    expect(pushed().map(({ using, sources }) => [using, sources[0]!.paused?.until])).toEqual([
      ['b', after(minutes(5))],
      ['a', undefined],
      ['b', after(minutes(10))],
      ['a', undefined],
    ]);
    expect(logs('model.source_paused')).toMatchObject([
      {
        level: 'warn',
        fields: { sourceId: 'a', failure: 'unreachable', until: after(minutes(5)) },
      },
      { level: 'warn', fields: { sourceId: 'a', until: after(minutes(10)) } },
    ]);
    expect(logs('model.source_resumed').map(({ fields }) => fields.reason)).toEqual([
      'expired',
      'expired',
    ]);
  });

  describe('说得出是哪一家，不多说', () => {
    // 模型服务的说明里带着地址和 key 的一截
    const telling: Route = () =>
      httpError(401, JSON.stringify({ error: { message: 'bad key sk-a-…6789 at a.test' } }));
    const secrets = ['a.test', 'sk-a', 'bad key', 'model-a'];

    it('推给面板的状态只有 id、名称、失败的种类、到什么时候；没登录的什么都拿不到', async () => {
      const { send, events, service } = await setup(['a', 'b'], { a: telling, b: good });
      await send('一');
      await waitUntil(() => events.of('model-sources').length === 1);
      const [event] = events.of('model-sources');
      expect(event!.data).toEqual({
        using: 'b',
        sources: [
          { id: 'a', name: '主网关', paused: { until: after(minutes(5)), failure: 'auth' } },
          { id: 'b', name: '备用' },
        ],
      });
      for (const secret of secrets) expect(event!.raw).not.toContain(secret);
      for (const path of ['/api/events', '/api/settings']) {
        expect((await service.bare(path)).status, path).toBe(401);
      }
    });

    it('日志里只有来源的 id', async () => {
      const { send, logs, sources } = await setup(['a', 'b'], { a: telling, b: good });
      await send('一');
      await sources('PATCH', 'model-sources/a', { name: '甲' });
      const lines = [...logs('model.source_paused'), ...logs('model.source_resumed')];
      expect(lines.map(({ fields }) => fields)).toEqual([
        { sourceId: 'a', failure: 'auth', statusCode: 401, until: after(minutes(5)) },
        { sourceId: 'a', reason: 'changed' },
      ]);
      const [switched] = logs('model.switch');
      expect(switched!.fields).toMatchObject({ from: 'a', to: 'b' });
      for (const secret of ['主网关', '备用', 'a.test', 'sk-a', 'bad key']) {
        expect(JSON.stringify([lines, switched])).not.toContain(secret);
      }
    });
  });

  it('别家都失败了才试暂停着的；它成了马上恢复', async () => {
    const { send, asked, status, endpoints } = await setup(['a', 'b', 'c'], { b: good, c: good });
    await send('一');
    endpoints.routes['a.test'] = good;
    endpoints.routes['b.test'] = () => httpError(400, '{}');
    endpoints.routes['c.test'] = () => httpError(503, '{}');
    expect(await asked(() => send('二'))).toEqual(['b model-b', 'c model-c', 'a model-a']);
    expect(await status()).toMatchObject({ using: 'a', paused: { c: expect.any(String) } });
  });

  it('全都暂停着：照先后全试一遍；又失败的从那时起重新算 5 分钟', async () => {
    const down = () => httpError(401, '{}');
    const { send, asked, status, clock, logs } = await setup(['a', 'b'], { a: down, b: down });
    const both = (count: number) => ({
      using: 'a',
      paused: { a: after(minutes(count)), b: after(minutes(count)) },
    });
    await send('一');
    expect(await status()).toEqual(both(5));
    clock.advance(minutes(3));
    expect(await asked(() => send('二'))).toEqual(['a model-a', 'b model-b']);
    expect(await status()).toEqual(both(8));
    clock.advance(minutes(2));
    expect(await status()).toEqual(both(8));
    expect(logs('model.source_resumed')).toEqual([]);
  });

  it('只有一个来源时不暂停；另选了它的另一个模型也不', async () => {
    const { send, asked, status, pushed } = await setup(
      ['a'],
      { a: () => httpError(401, '{}') },
      { purposes: { worker: { source: 'a', model: 'mini-a' } } },
    );
    for (let i = 0; i < 2; i++) expect(await asked(() => send('一'))).toEqual(['a model-a']);
    expect(await status()).toEqual({ using: 'a', paused: {} });
    expect(pushed()).toEqual([]);
  });

  it('改了这个来源的任何一项就恢复，settings 事件里已经是恢复以后的；只调先后、改别家的不算；删到只剩一个时都恢复', async () => {
    const { send, sources, status, events, pushed, logs } = await setup(['a', 'b', 'c'], {
      c: good,
    });
    const both = { a: after(minutes(5)), b: after(minutes(5)) };
    await send('一');
    expect(await status()).toEqual({ using: 'c', paused: both });
    await sources('PUT', 'model-sources/order', { ids: ['b', 'a', 'c'] });
    const { body } = await sources('PATCH', 'model-sources/c', { name: '丙' });
    expect((await status()).paused).toEqual(both);
    // 改来源的回应里也带着
    const answered = (body as ModelSourcesResponse).modelSources;
    expect(answered.using).toBe('c');
    expect(answered.sources.map(({ id, paused }) => [id, paused?.until])).toEqual([
      ['b', both.b],
      ['a', both.a],
      ['c', undefined],
    ]);

    const count = pushed().length;
    await sources('PATCH', 'model-sources/a', { name: '甲' });
    expect(await status()).toEqual({ using: 'a', paused: { b: after(minutes(5)) } });
    expect(logs('model.source_resumed')).toHaveLength(1);
    await waitUntil(() => events.of('settings').length === 3);
    const { modelSources } = events.of('settings').at(-1)!.data as SettingsEvent;
    expect(modelSources).toMatchObject({ using: 'a' });
    expect(pushed()).toHaveLength(count);

    await sources('DELETE', 'model-sources/a');
    await sources('DELETE', 'model-sources/c');
    expect(await status()).toEqual({ using: 'b', paused: {} });
    expect(logs('model.source_resumed').map(({ fields }) => fields)).toEqual([
      { sourceId: 'a', reason: 'changed' },
      { sourceId: 'b', reason: 'changed' },
    ]);
  });

  it('改了来源以后，改之前发出的请求才失败、才成功的都不算', async () => {
    const waiting = gate();
    let status401 = true;
    const slow: Route = async (call) => {
      await waiting.wait();
      return status401 ? httpError(401, '{}') : answer(call, '好');
    };
    const { send, sources, status, endpoints, logs } = await setup(['a', 'b'], {
      a: slow,
      b: good,
    });
    const asking = send('一');
    await waitUntil(() => endpoints.calls.length === 1);
    await sources('PATCH', 'model-sources/a', { apiKey: 'sk-new-0123456789' });
    waiting.open();
    await asking;
    expect(await status()).toEqual({ using: 'a', paused: {} });
    expect(logs('model.source_paused')).toEqual([]);

    // 新的 key 是错的，用旧 key 发出去的才成功：不能因此恢复
    const again = gate();
    status401 = false;
    endpoints.routes['a.test'] = async (call: EndpointCall) => {
      if (call.authorization === 'Bearer sk-bad-0123456789') return httpError(401, '{}');
      await again.wait();
      return answer(call, '好');
    };
    const old = send('二');
    await waitUntil(() => endpoints.calls.at(-1)?.host === 'a.test');
    await sources('PATCH', 'model-sources/a', { apiKey: 'sk-bad-0123456789' });
    await send('三');
    again.open();
    await old;
    expect(await status()).toEqual({ using: 'b', paused: { a: after(minutes(5)) } });
  });

  it('用存着的设置测试连接成功就恢复；带着没保存的草稿测的、没测通的不算', async () => {
    const { send, sources, status, endpoints, pushed } = await setup(['a', 'b'], {
      a: () => httpError(401, '{}'),
      b: good,
    });
    await send('一');
    const test = (draft: object = {}) =>
      sources('POST', 'model-sources/test', { source: 'a', ...draft });
    const paused = { using: 'b', paused: { a: after(minutes(5)) } };
    expect((await test()).body).toMatchObject({ ok: false });
    endpoints.routes['a.test'] = good;
    expect((await test({ apiKey: 'sk-draft-0123456789' })).body).toMatchObject({ ok: true });
    expect(await status()).toEqual(paused);
    // 送回来的地址和存着的一样，不算草稿
    expect((await test({ baseURL: 'http://a.test/v1' })).body).toMatchObject({ ok: true });
    expect(await status()).toEqual({ using: 'a', paused: {} });
    await waitUntil(() => pushed().length === 2);
  });
});

describe('各用途另选的模型', () => {
  const choose = (purpose: string) => ({ [purpose]: { source: 'b', model: 'mini-b' } });

  it('标题填错了模型名：只暂停那一个模型，这个来源在面板上不算暂停，回复照用第一家', async () => {
    const { service, sourcesFor, send, asked, status } = await withLists('title', good);
    const { sources, onFailed } = service.sourcesFor!('title');
    onFailed!(sources[0], 'not-found', 404);
    expect(sourcesFor('title')).toEqual(['a model-a', 'b model-b', 'b mini-b']);
    expect(await status()).toEqual({ using: 'a', paused: {} });
    expect(await asked(() => send('一'))).toEqual(['a model-a']);
  });

  it.each(['caption', 'title', 'merge', 'worker', 'summary'] as const)(
    '%s：另选的排第一，后面是各来源当前的，照先后；别的用途不变',
    async (purpose) => {
      const { parsed, service } = await withLists(purpose, good);
      const { settings } = parsed;
      const sourcesFor = service.sourcesFor!;
      const conversation = conversationSource(settings, sourcesFor, () => ({
        tools: [],
        disabled: [],
      }));
      // 各用途交给核心的设置里的名单
      const lists: Record<string, SourceList | undefined> = {
        reply: conversation().sources,
        summary: conversation().summarySources?.(),
        worker: workerSource(conversation, sourcesFor)().sources,
        caption: captionSource(settings, sourcesFor)().sources,
        title: gistSource(settings, sourcesFor)().sources,
        merge: mergeSource(settings, sourcesFor)().sources,
      };
      const plain = ['a model-a', 'b model-b'];
      expect(
        Object.fromEntries(Object.entries(lists).map(([use, list]) => [use, namesOf(list!)])),
      ).toEqual({
        ...Object.fromEntries(Object.keys(lists).map((use) => [use, plain])),
        [purpose]: ['b mini-b', ...plain],
      });
    },
  );

  it('整理记忆和摘要用另选的模型，压缩前后的回复照用第一家；整理时它断了，摘要直接用别家', async () => {
    const t = await setup(
      ['a', 'b'],
      { a: good, b: good },
      { purposes: choose('summary'), memoryTools: true },
    );
    const { conversationId } = await t.send('一');
    const conversation = await t.service.sessions!.open(conversationId);
    const compact = () => conversation.compact({ by: { id: 'u-alice', name: 'Alice' } });
    expect(await t.asked(compact)).toEqual(['b mini-b', 'b mini-b']);
    expect(await t.asked(() => t.send('二', conversationId))).toEqual(['a model-a']);

    t.endpoints.routes['b.test'] = () => httpError(429, '{}');
    expect(await t.asked(compact)).toEqual(['b mini-b', 'a model-a', 'a model-a']);
  });

  it.each([
    [403, 'a'],
    [401, 'b'],
  ])('%i：回复碰到以后标题先问 %s，标题碰到以后回复也先问它', async (statusCode, next) => {
    const purposes = { title: { source: 'a', model: 'mini-a' } };
    // 403 只对那一个模型回，401 哪个模型都回
    const refusing =
      (model: string): Route =>
      (call) =>
        statusCode === 401 || call.model === model
          ? httpError(statusCode, '{}')
          : answer(call, '好');
    const first = await setup(['a', 'b'], { a: refusing('model-a'), b: good }, { purposes });
    await first.send('一');
    expect(first.service.sourcesFor!('title').sources[0].id).toBe(next);

    const second = await setup(['a', 'b'], { a: refusing('mini-a'), b: good }, { purposes });
    const gist = await generateGist({
      conversationId: 'c1',
      store: createMemoryStore(),
      settings: gistSource(second.parsed.settings, second.service.sourcesFor!)(),
      prompts: testPrompts('你是测试助手'),
      text: '在吗',
      limit: 12,
      logger: recordingLogger().logger,
    });
    expect(gist).toMatchObject({ outcome: 'titled' });
    expect((await second.status()).using).toBe(next);
    expect(second.logs('model.source_paused')[0]!.fields.modelId).toBe(
      statusCode === 403 ? 'mini-a' : undefined,
    );
  });

  it.each<[string, Route | undefined, FailureKind | undefined, string]>([
    ['连不上', undefined, 'unreachable', '请求模型失败'],
    ['401', () => httpError(401, '{}'), 'auth', '请求模型失败（状态码 401）'],
    ['余额不足', () => httpError(402, '{}'), 'balance', '请求模型失败（状态码 402）'],
    [
      '404',
      (call) => (call.model === 'mini-a' ? httpError(404, '{}') : answer(call, '好')),
      undefined,
      '',
    ],
  ])(
    '只有这一个来源，用途另选了它的别的模型，%s：整个来源用不了的只问一次、照常失败、写明原因，只是模型的改用它当前的',
    async (_, route, failure, reason) => {
      const chosen = { source: 'a', model: 'mini-a' };
      const t = await setup(['a'], route ? { a: route } : {}, {
        purposes: { title: chosen, worker: chosen },
      });
      const { settings } = t.parsed;
      const sourcesFor = t.service.sourcesFor!;
      const expected = failure === undefined ? ['a mini-a', 'a model-a'] : ['a mini-a'];
      const prompts = testPrompts('你是测试助手');

      const { logger, entries } = recordingLogger();
      const title = () =>
        generateGist({
          conversationId: 'c1',
          store: createMemoryStore(),
          settings: gistSource(settings, sourcesFor)(),
          prompts,
          text: '在吗',
          limit: 12,
          logger,
        }).then(({ outcome }) => expect(outcome).toBe(failure === undefined ? 'titled' : 'failed'));
      expect(await t.asked(title)).toEqual(expected);

      const conversation = conversationSource(settings, sourcesFor, () => ({
        tools: [],
        disabled: [],
      }));
      const work = () =>
        runWorker({
          conversation: { id: 'c1' },
          replyId: 'reply-1',
          triggers: [],
          store: createMemoryStore(),
          settings: workerSource(conversation, sourcesFor)(),
          prompts,
          instructions: '查清楚甲',
          tools: [],
          timeoutMs: 60_000,
          logger,
        }).then((result) =>
          expect(result).toMatchObject(
            failure === undefined
              ? { outcome: 'completed', conclusion: '好' }
              : { outcome: 'failed', reason },
          ),
        );
      const worked = await t.asked(work);
      // 连不上的算断了，会接着做：每次都从第一项来，仍不问后一项
      expect(new Set(worked)).toEqual(new Set(expected));
      if (route) expect(worked).toEqual(expected);
      // 失败的种类写进日志
      const failed = entries.filter(
        ({ msg, fields }) => !msg.startsWith('model.') && fields.failure,
      );
      expect(failed.map(({ fields }) => fields.failure)).toEqual(failure ? [failure, failure] : []);
      expect(await t.status()).toEqual({ using: 'a', paused: {} });
    },
  );

  it('选的就是某个来源当前的模型：不重复排；每一家带着这个模型的上下文上限、支不支持图片，没填的不限、算支持', async () => {
    const { sourcesFor, service, sources } = await withLists('title', good, {
      source: 'b',
      model: 'model-b',
    });
    expect(sourcesFor('title')).toEqual(['b model-b', 'a model-a']);

    const change = { model: 'model-b', contextLimit: 8000, images: false };
    await sources('PATCH', 'model-sources/b/models', change);
    const [chosen, other] = service.sourcesFor!('title').sources;
    expect(chosen).toMatchObject({ id: 'b', contextLimit: 8000, images: false });
    expect(other).toMatchObject({ id: 'a', images: true });
    expect(other).not.toHaveProperty('contextLimit');
  });

  async function withLists(purpose: string, b: Route, choice: object = choose(purpose)[purpose]!) {
    const t = await setup(['a', 'b'], { a: good, b }, { purposes: { [purpose]: choice } });
    const sourcesFor = (use: ModelPurpose) => namesOf(t.service.sourcesFor!(use));
    return { ...t, sourcesFor };
  }
});
