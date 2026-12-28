import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSecrets } from '../../core/index.js';
import { closeAll } from '../../net/test-server.js';
import type { Env } from '../../shared/config.js';
import { parseServerConfig } from '../config.js';
import type {
  ModelSourceAddResponse,
  ModelSourcesResponse,
  SettingsEvent,
  SettingsPatchError,
  SourceModelsAddResponse,
} from '../types.js';
import { readSettingsFile } from './file.js';
import { trackModelSecrets } from './runtime.js';
import {
  answer,
  brokenItems,
  httpEndpoint,
  modelService,
  parseTestConfig,
  sleep,
  storedSources,
  waitUntil,
} from './test-model.js';

// 模型来源：由接口那七项合出一个、存成设置文件里单独的一块、启动时的检查，和改它的几个接口

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
  vi.useRealTimers();
});

async function setup(options: Partial<Parameters<typeof modelService>[0]> = {}) {
  const t = await modelService({ routes: { 'a.test': (call) => answer(call, '好') }, ...options });
  cleanups.push(t.cleanup);
  return t;
}

/** 装一套，另加一个来源「备用」（model-b、model-c） */
async function withSpare(options?: Parameters<typeof setup>[0]) {
  const t = await setup(options);
  const { body } = await t.sources('POST', 'model-sources', {
    name: '备用',
    baseURL: 'http://b.test/v1',
    models: [{ id: 'model-b' }, { id: 'model-c' }],
  });
  return { ...t, spare: (body as ModelSourceAddResponse).id };
}

/** 接口回的样子里的各来源、各用途 */
const stateOf = (body: unknown) => (body as ModelSourcesResponse).modelSources;
/** 不过的各项写成「名字 代号：说法」 */
const problemsOf = (body: unknown) =>
  (body as SettingsPatchError).problems!.map(
    ({ name, code, text, item }) => `${name}${item ? `[${item}]` : ''} ${code}：${text}`,
  );

const legacyNames = [
  'LUOLI_BASE_URL',
  'LUOLI_API_KEY',
  'LUOLI_MODEL_HEADERS',
  'LUOLI_MODEL',
  'LUOLI_SESSION_HEADER',
  'LUOLI_FILES_API',
  'LUOLI_FILES_API_DAYS',
];
describe('没有单独存着来源时，由接口那七项合出一个', () => {
  it('只有环境变量、只在设置文件里、两边都有：和生效的值一样；启动、读设置都不写设置文件', async () => {
    const gateway = {
      LUOLI_BASE_URL: 'https://gateway.example.com/v1',
      LUOLI_API_KEY: 'sk-gateway-0123456789',
      LUOLI_MODEL_HEADERS: 'X-Demo-Team: team-a',
      LUOLI_MODEL: 'org/model-g',
      LUOLI_SESSION_HEADER: 'off',
      LUOLI_FILES_API: 'on',
      LUOLI_FILES_API_DAYS: '30',
    };
    const fromGateway = {
      id: 'default',
      name: '默认',
      baseURL: gateway.LUOLI_BASE_URL,
      apiKey: gateway.LUOLI_API_KEY,
      headers: gateway.LUOLI_MODEL_HEADERS,
      models: [{ id: 'org/model-g', contextLimit: null, images: true }],
      currentModel: 'org/model-g',
      sessionHeader: false,
      filesApi: true,
      filesApiDays: 30,
    };
    const none = Object.fromEntries(legacyNames.map((name) => [name, '']));

    const envOnly = await setup({ env: gateway });
    expect(envOnly.parsed.settings.modelSources()).toEqual({
      sources: [fromGateway],
      purposes: {},
    });
    await envOnly.get();
    expect(existsSync(envOnly.path)).toBe(false);

    const fileOnly = await setup({ env: none, file: gateway });
    expect(fileOnly.parsed.settings.modelSources().sources).toEqual([fromGateway]);
    const before = readFileSync(fileOnly.path, 'utf8');
    await fileOnly.get();
    // 改别的设置也不把来源存成一块
    await fileOnly.patch({ LUOLI_MAX_STEPS: 80 });
    expect(JSON.parse(readFileSync(fileOnly.path, 'utf8'))).toEqual({
      ...(JSON.parse(before) as object),
      LUOLI_MAX_STEPS: '80',
    });

    // 设置文件里的盖过环境变量里的，没写的退回去
    const both = await setup({
      env: gateway,
      file: { LUOLI_MODEL: 'model-in-file', LUOLI_API_KEY: '' },
    });
    expect(both.parsed.settings.modelSources().sources).toEqual([
      {
        ...fromGateway,
        apiKey: undefined,
        models: [{ id: 'model-in-file', contextLimit: null, images: true }],
        currentModel: 'model-in-file',
      },
    ]);
  });

  it('设置文件里已有网关的地址、key、附加请求头、模型，环境变量里另有一套：第一次改来源、重启以后，发出去的请求头和请求体都不变', async () => {
    // 消息的 time 写到分钟：几次请求不停在同一刻，跨过一分钟就不同
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T02:00:00.000Z') });
    const server = await httpEndpoint((call) => answer(call, '好'));
    const env = {
      LUOLI_BASE_URL: 'https://other.example.com/v1',
      LUOLI_API_KEY: 'sk-other-0123456789',
      LUOLI_MODEL: 'other-model',
    };
    const first = await setup({
      endpoint: globalThis.fetch,
      env,
      file: {
        LUOLI_BASE_URL: `${server.baseURL}/`,
        LUOLI_API_KEY: 'sk-gateway-0123456789',
        LUOLI_MODEL_HEADERS: 'X-Demo-Team: team-a\nUser-Agent: my-client/2.0',
        LUOLI_MODEL: 'org/model-g',
        LUOLI_NAME: '小璃',
      },
    });
    await first.send('你好');
    expect((await first.patchSource({ name: '网关' })).status).toBe(200);
    await first.send('你好');
    const restarted = await setup({
      endpoint: globalThis.fetch,
      env: { ...env, ...brokenItems },
      file: JSON.parse(readFileSync(first.path, 'utf8')) as Record<string, unknown>,
    });
    await restarted.send('你好');

    // 每个会话的 session id 不同，别的都一样
    const requests = server.calls.map(({ path, headers, body }) => {
      const { 'x-session-id': sessionId, ...rest } = Object.fromEntries(headers);
      expect(sessionId).toBeTruthy();
      return { path, headers: rest, body };
    });
    expect(requests).toHaveLength(3);
    expect(requests[0]).toMatchObject({
      path: '/v1/chat/completions',
      headers: {
        authorization: 'Bearer sk-gateway-0123456789',
        'x-demo-team': 'team-a',
        'user-agent': 'my-client/2.0',
      },
      body: { model: 'org/model-g' },
    });
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toEqual(requests[0]);
  });
});

describe('存成设置文件里单独的一块', () => {
  it('第一次改来源：写进合出来的那一个连同修改（0600），原来的七项去掉，别的项照旧；重启以后一样，环境变量里的七项删掉、写错都能启动', async () => {
    const { patchSource, path, parsed, logs, get } = await setup({
      env: { LUOLI_API_KEY: 'sk-in-env-0123456789' },
      file: { LUOLI_MODEL: 'model-in-file', LUOLI_NAME: '小璃', LUOLI_FILES_API_DAYS: '30' },
    });

    expect((await patchSource({ name: ' 网关 ' })).status).toBe(200);

    const content = readSettingsFile(path);
    expect(content).toEqual({
      ok: true,
      content: {
        LUOLI_NAME: '小璃',
        modelSources: {
          sources: [
            {
              id: 'default',
              name: '网关',
              baseURL: 'http://a.test/v1',
              // 环境变量里的 key 抄了进来
              apiKey: 'sk-in-env-0123456789',
              models: [{ id: 'model-in-file', contextLimit: null, images: true }],
              currentModel: 'model-in-file',
              sessionHeader: true,
              filesApi: false,
              filesApiDays: 30,
            },
          ],
          purposes: {},
        },
      },
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(logs('settings.sources_changed').map((entry) => entry.fields)).toEqual([
      { changed: { default: ['name'] } },
    ]);
    expect((await get()).items.map(({ name }) => name)).not.toContain('LUOLI_MODEL');

    for (const env of [{}, brokenItems] as Env[]) {
      const again = parseTestConfig(path, { LUOLI_MAX_RETRIES: '0', ...env });
      expect(again.settings.modelSources()).toEqual(parsed.settings.modelSources());
      expect(again.settings.values()).toEqual(parsed.settings.values());
      expect(again.settings.values()).toMatchObject({
        LUOLI_MODEL: 'model-in-file',
        LUOLI_NAME: '小璃',
      });
    }
  });

  it('两样都有时以单独的一块为准，七项哪里的写错都不管；下次保存（改别的设置也算）时去掉，来源一直留着', async () => {
    const written = await withSpare();
    await written.sources('PUT', 'model-purposes/title', {
      choice: { source: written.spare, model: 'model-c' },
    });
    const { modelSources } = JSON.parse(readFileSync(written.path, 'utf8')) as {
      modelSources: object;
    };

    const { parsed, patch, path } = await setup({
      env: brokenItems,
      file: { ...brokenItems, modelSources },
    });
    expect(parsed.settings.modelSources()).toEqual(modelSources);
    expect((await patch({ LUOLI_MAX_STEPS: 80 })).status).toBe(200);
    expect((await patch({ LUOLI_KEEP_MESSAGES: 5 })).status).toBe(200);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      LUOLI_MAX_STEPS: '80',
      LUOLI_KEEP_MESSAGES: '5',
      modelSources,
    });
  });

  it('接口地址里本来就写着 *** 的：改一次别的、存下以后再启动，照样能用', async () => {
    const env = { LUOLI_BASE_URL: 'http://a.test/v1?mode=***' };
    const first = await setup({ env });
    expect((await first.patchSource({ name: '网关' })).status).toBe(200);

    const { send, endpoints } = await setup({
      file: JSON.parse(readFileSync(first.path, 'utf8')) as Record<string, unknown>,
    });
    await send('一');
    expect(endpoints.calls.map(({ url }) => url)).toEqual([
      `${env.LUOLI_BASE_URL}/chat/completions`,
    ]);
  });

  it('启动时有误：和别的项一起列全，写明第几个来源的哪一项，不带值', () => {
    const good = {
      id: 's1',
      name: '甲',
      baseURL: 'http://a.test/v1',
      models: [{ id: 'model-a', contextLimit: null, images: true }],
      currentModel: 'model-a',
    };
    const errorOf = (modelSources: unknown, others: Record<string, unknown> = {}) => {
      const parsed = parseServerConfig(
        { LUOLI_SETTINGS_FILE: '/srv/settings.json' },
        {
          systemUser: () => 'alice',
          file: { ok: true, content: { ...others, modelSources } },
        },
      );
      if (parsed.ok) throw new Error('应当有误');
      return parsed.error.split('\n').slice(1);
    };

    expect(
      errorOf(
        {
          sources: [
            good,
            {
              ...good,
              name: '甲',
              baseURL: 'ftp://secret-host',
              apiKey: 'sk-secret\nkey',
              headers: 'secret without colon',
              models: [
                { id: 'model-a', contextLimit: 1500 },
                { id: '', images: 'yes' },
              ],
              currentModel: 'secret-model',
              filesApiDays: 3,
              secretField: 1,
            },
            { ...good, id: 's3', name: '丙', currentModel: 'secret-model' },
            { id: 's4', name: '丁', models: [good.models[0], good.models[0]] },
            'secret',
          ],
          purposes: {
            title: { source: 'secret', model: 'model-a' },
            worker: { source: 's1', model: 'secret' },
            cooking: null,
          },
        },
        { LUOLI_MAX_STEPS: '1' },
      ),
    ).toEqual([
      '- LUOLI_MAX_STEPS 须为不小于 2 的整数',
      '- 第 2 个来源的接口地址：须以 http:// 或 https:// 开头',
      '- 第 2 个来源的第 1 个模型：须为 1000 的整数倍，且不小于 1000',
      '- 第 2 个来源的第 2 个模型：须填写',
      '- 第 2 个来源的第 2 个模型：值的类型有误',
      '- 第 2 个来源的 API key：不可包含换行等控制字符',
      '- 第 2 个来源的附加请求头：第 1 行须写作「名称: 值」',
      '- 第 2 个来源的文件保留时间：仅可为 1、7 或 30',
      '- 第 2 个来源的 secretField：不认识的项',
      '- 第 2 个来源的名称：此名称已在使用',
      '- 第 2 个来源的 id 重复',
      '- 第 3 个来源的当前模型：此模型已不存在',
      '- 第 4 个来源的接口地址：须填写',
      '- 第 4 个来源的当前模型：须填写',
      '- 第 4 个来源的模型重复',
      '- 第 5 个来源须为一个 JSON 对象',
      '- 标题与 worker 摘要：此来源已不存在',
      '- worker：此模型已不存在',
      '- 不认识的项 modelSources.purposes.cooking',
    ]);
    expect(errorOf({ sources: [] })).toEqual(['- 须至少保留一个来源']);
    expect(errorOf('secret')).toEqual(['- modelSources 须为一个 JSON 对象']);
    expect(errorOf({ sources: {}, purposes: [], secretField: 1 })).toEqual([
      '- 不认识的项 modelSources.secretField',
      '- modelSources.sources 须为一个 JSON 数组',
      '- modelSources.purposes 须为一个 JSON 对象',
    ]);
  });
});

describe('添加、修改、删除、调整先后', () => {
  it('添加：排在最后，第一个模型是当前的，重复的模型留前面的；开关类的用默认的；推一次事件', async () => {
    const { sources, events, logs, path } = await setup();

    const { status, body } = await sources('POST', 'model-sources', {
      name: ' 备用 ',
      baseURL: 'http://user:pw@b.test/v1',
      apiKey: 'sk-key-b-9876543210',
      headers: '',
      models: [
        { id: ' org/model-b ', contextLimit: 128000, images: false },
        { id: 'model-c' },
        { id: 'org/model-b' },
      ],
    });

    expect(status).toBe(200);
    const { id } = body as ModelSourceAddResponse;
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(stateOf(body).sources.map((source) => source.id)).toEqual(['default', id]);
    expect(stateOf(body).sources[1]).toEqual({
      id,
      name: '备用',
      baseURL: 'http://***:***@b.test/v1',
      apiKeySet: true,
      headersSet: false,
      models: [
        { id: 'org/model-b', contextLimit: 128000, images: false },
        { id: 'model-c', contextLimit: null, images: true },
      ],
      currentModel: 'org/model-b',
      sessionHeader: false,
      filesApi: false,
      filesApiDays: 7,
    });
    expect(storedSources(path)[1]).toMatchObject({ baseURL: 'http://user:pw@b.test/v1' });
    await waitUntil(() => events.of('settings').length === 1);
    expect((events.of('settings')[0]!.data as SettingsEvent).modelSources).toEqual(stateOf(body));
    expect(logs('settings.sources_changed').map((entry) => entry.fields)).toEqual([
      { added: [id] },
    ]);
  });

  it('不合规：问题一次列全，什么都不存；重名不分大小写；请求体的形状不对时只有 error', async () => {
    const { sources, path } = await setup();
    const add = async (body: object) => {
      const response = await sources('POST', 'model-sources', body);
      expect(response.status).toBe(400);
      return problemsOf(response.body);
    };

    expect(await add({ id: 'x', name: '名'.repeat(41), baseURL: 'b.test', apiKey: 1 })).toEqual([
      'id unknown：不认识的项',
      'name too-long：不可超过 40 个字符',
      expect.stringMatching(/^baseURL /),
      'apiKey type：值的类型有误',
      'models required：须填写',
    ]);
    expect(await add({ models: [] })).toEqual([
      'name required：须填写',
      'baseURL required：须填写',
      'models required：须填写',
    ]);
    const spare = { name: 'Spare', baseURL: 'http://b.test/v1' };
    expect(
      await add({
        ...spare,
        models: [
          { id: 'ok' },
          { id: 'x'.repeat(201) },
          { id: 'b', contextLimit: 500 },
          { id: 'c', contextLimit: 1500 },
          { id: 'd', contextLimit: '1000' },
          'e',
          { id: ' ' },
        ],
      }),
    ).toEqual([
      'models[2] too-long：不可超过 200 个字符',
      'models[3] context-limit：须为 1000 的整数倍，且不小于 1000',
      'models[4] context-limit：须为 1000 的整数倍，且不小于 1000',
      'models[5] type：值的类型有误',
      'models[6] type：值的类型有误',
      'models[7] required：须填写',
    ]);
    const many = Array.from({ length: 201 }, (_, index) => ({ id: `m${index}` }));
    expect(await add({ ...spare, models: many })).toEqual(['models too-many：模型最多 200 个']);
    expect(existsSync(path)).toBe(false);

    const models = [{ id: 'model-b' }];
    expect((await sources('POST', 'model-sources', { ...spare, models })).status).toBe(200);
    expect(await add({ ...spare, name: ' sPARE ', models })).toEqual([
      'name name-taken：此名称已在使用',
    ]);
    const renamed = await sources('PATCH', 'model-sources/default', { name: 'SPARE' });
    expect(problemsOf(renamed.body)).toEqual(['name name-taken：此名称已在使用']);
    // 只改自己的大小写不算重名
    expect((await sources('PATCH', 'model-sources/default', { name: '默认 A' })).status).toBe(200);
    expect((await sources('PATCH', 'model-sources/default', { name: '默认 a' })).status).toBe(200);

    expect(await sources('POST', 'model-sources', [])).toMatchObject({
      status: 400,
      body: { error: '请求体有误，应为 JSON 对象' },
    });
  });

  it('最多 20 个；最后一个删不掉；没有这个来源是 404', async () => {
    const { sources, get } = await setup();
    const add = (index: number) =>
      sources('POST', 'model-sources', {
        name: `来源 ${index}`,
        baseURL: 'http://b.test/v1',
        models: [{ id: 'm' }],
      });
    for (let index = 2; index <= 20; index++) expect((await add(index)).status).toBe(200);
    const extra = await add(21);
    expect([extra.status, problemsOf(extra.body)]).toEqual([400, ['id too-many：来源最多 20 个']]);

    const [last, ...others] = (await get()).modelSources!.sources;
    for (const { id } of others) {
      expect((await sources('DELETE', `model-sources/${id}`)).status).toBe(200);
    }
    const kept = await sources('DELETE', `model-sources/${last!.id}`);
    expect([kept.status, problemsOf(kept.body)]).toEqual([
      400,
      ['id last-source：须至少保留一个来源'],
    ]);
    for (const [method, path, body] of [
      ['DELETE', '', undefined],
      ['PATCH', '', { name: '改名' }],
      ['POST', '/models', { models: [{ id: 'x' }] }],
      ['PATCH', '/models', { model: 'm', images: false }],
      ['DELETE', '/models', { models: ['m'] }],
    ] as const) {
      const gone = await sources(method, `model-sources/${others[0]!.id}${path}`, body);
      expect([gone.status, problemsOf(gone.body)]).toEqual([
        404,
        ['id source-missing：此来源已不存在'],
      ]);
    }
  });

  it('改几项一起成败；空字符串清除 key、附加请求头；当前的模型须在这个来源里', async () => {
    const { sources, path, get } = await withSpare();
    const patch = (body: object) => sources('PATCH', 'model-sources/default', body);
    await patch({ headers: 'X-Demo-Team: team-a' });
    const before = readFileSync(path, 'utf8');

    const refused = await patch({
      name: '改名',
      currentModel: 'model-b',
      sessionHeader: 'off',
      filesApiDays: 3,
      models: [],
    });
    expect([refused.status, problemsOf(refused.body)]).toEqual([
      400,
      [
        'sessionHeader type：值的类型有误',
        'filesApiDays int-options：仅可为 1、7 或 30',
        'models unknown：不认识的项',
        'currentModel model-missing：此模型已不存在',
      ],
    ]);
    expect(readFileSync(path, 'utf8')).toBe(before);

    const done = await patch({
      apiKey: '',
      headers: ' ',
      sessionHeader: false,
      filesApi: true,
      filesApiDays: 1,
    });
    expect(done.status).toBe(200);
    expect((await get()).modelSources!.sources[0]).toMatchObject({
      name: '默认',
      apiKeySet: false,
      headersSet: false,
      sessionHeader: false,
      filesApi: true,
      filesApiDays: 1,
    });
    expect(storedSources(path)[0]).not.toHaveProperty('apiKey');
  });

  it('接口地址原样送回抹过的样子算没改；照着它改了别处、留着 *** 的拒收', async () => {
    const secretUrl = 'https://urlowner:hunter2@api.example.com/v1?api-key=sk-in-query';
    const { patchSource, path, parsed, get } = await setup({ env: { LUOLI_BASE_URL: secretUrl } });
    const shown = (await get()).modelSources!.sources[0]!.baseURL;
    expect(shown).toBe('https://***:***@api.example.com/v1?api-key=***');

    expect((await patchSource({ baseURL: ` ${shown} ` })).status).toBe(200);
    expect(existsSync(path)).toBe(false);
    expect((await patchSource({ baseURL: shown, name: '网关' })).status).toBe(200);
    expect(storedSources(path)[0]).toMatchObject({ name: '网关', baseURL: secretUrl });

    const edited = await patchSource({ baseURL: shown.replace('/v1', '/v2') });
    expect([edited.status, problemsOf(edited.body)]).toEqual([
      400,
      ['baseURL masked-url：地址中的 *** 是隐藏的原值，请填写完整的地址'],
    ]);
    expect(parsed.settings.modelSources().sources[0].baseURL).toBe(secretUrl);
  });

  it('调整先后：排在第一的用来回复；名单和现有的对不上时拒收', async () => {
    const { sources, spare, send, endpoints } = await withSpare({
      routes: {
        'a.test': (call) => answer(call, '甲'),
        'b.test': (call) => answer(call, '乙'),
      },
    });
    for (const ids of [['default'], ['default', spare, 'x'], ['default', spare, spare], []]) {
      const stale = await sources('PUT', 'model-sources/order', { ids });
      expect([stale.status, problemsOf(stale.body)]).toEqual([
        400,
        ['ids order-stale：来源已有变动，请重新调整顺序'],
      ]);
    }

    const { conversationId } = await send('一');
    const { body } = await sources('PUT', 'model-sources/order', { ids: [spare, 'default'] });
    expect(stateOf(body).sources.map(({ id }) => id)).toEqual([spare, 'default']);
    await send('二', conversationId);

    expect(endpoints.calls.map((call) => [call.host, call.model])).toEqual([
      ['a.test', 'model-a'],
      ['b.test', 'model-b'],
    ]);
    // 新加的来源默认不附加会话请求头，没有 key
    expect(endpoints.calls[0]!.headers.get('x-session-id')).toBeTruthy();
    expect(endpoints.calls[1]!.headers.get('x-session-id')).toBeNull();
    expect(endpoints.calls[1]!.authorization).toBeNull();
  });
});

describe('来源里的模型', () => {
  it('添加：接在后面，已有的跳过、不改它的上限；超过 200 个时一个都不加', async () => {
    const { sources } = await setup();
    const add = (models: object[]) => sources('POST', 'model-sources/default/models', { models });

    const { body } = await add([
      { id: 'model-a', contextLimit: 8000, images: false },
      { id: 'org/model-b', contextLimit: 64000 },
      { id: 'org/model-b' },
    ]);
    expect((body as SourceModelsAddResponse).added).toEqual(['org/model-b']);
    expect(stateOf(body).sources[0]!.models).toEqual([
      { id: 'model-a', contextLimit: null, images: true },
      { id: 'org/model-b', contextLimit: 64000, images: true },
    ]);

    const many = Array.from({ length: 199 }, (_, index) => ({ id: `m${index}` }));
    expect(problemsOf((await add(many)).body)).toEqual(['models too-many：模型最多 200 个']);
    expect((await add(many.slice(1))).status).toBe(200);
    // 满了以后，全是已有的仍算成功
    expect((await add([{ id: 'model-a' }])).body).toMatchObject({ added: [] });
    expect(problemsOf((await add([])).body)).toEqual(['models required：须填写']);
  });

  it('改上限、支持图片，只改写了的；移除几个，已经没有的不管，有当前的模型时一个都不移除', async () => {
    const { sources, spare } = await withSpare();
    const path = `model-sources/${spare}/models`;
    const modelsOf = (body: unknown) => stateOf(body).sources[1]!.models;

    await sources('PATCH', path, { model: 'model-c', contextLimit: 32000 });
    const { body } = await sources('PATCH', path, { model: 'model-c', images: false });
    expect(modelsOf(body)[1]).toEqual({ id: 'model-c', contextLimit: 32000, images: false });
    const unlimited = await sources('PATCH', path, { model: 'model-c', contextLimit: null });
    expect(modelsOf(unlimited.body)[1]).toMatchObject({ contextLimit: null });
    const refused = await sources('PATCH', path, { model: 'x', contextLimit: 999, images: 1 });
    expect(problemsOf(refused.body)).toEqual([
      'model model-missing：此模型已不存在',
      'contextLimit context-limit：须为 1000 的整数倍，且不小于 1000',
      'images type：值的类型有误',
    ]);

    const current = await sources('DELETE', path, { models: ['model-c', 'model-b'] });
    expect([current.status, problemsOf(current.body)]).toEqual([
      400,
      ['models model-in-use：使用中的模型无法移除'],
    ]);
    const removed = await sources('DELETE', path, { models: ['gone', 'model-c'] });
    expect(modelsOf(removed.body).map(({ id }) => id)).toEqual(['model-b']);
  });
});

describe('各用途选的模型', () => {
  it('选、改回「与回复相同」；没有的来源、模型，图片描述选不支持图片的：拒收；没有这个用途是 404', async () => {
    const { sources, spare } = await withSpare();
    await sources('PATCH', `model-sources/${spare}/models`, { model: 'model-c', images: false });
    const choose = (purpose: string, choice: unknown) =>
      sources('PUT', `model-purposes/${purpose}`, { choice });

    const chosen = { source: spare, model: 'model-c' };
    for (const purpose of ['title', 'merge', 'worker', 'summary']) {
      expect((await choose(purpose, chosen)).status).toBe(200);
    }
    for (const [choice, problem] of [
      [chosen, 'choice no-images：不支持图片'],
      [{ source: 'x', model: 'model-c' }, 'choice source-missing：此来源已不存在'],
      [{ source: spare, model: 'x' }, 'choice model-missing：此模型已不存在'],
      ['model-c', 'choice type：值的类型有误'],
    ] as const) {
      const refused = await choose('caption', choice);
      expect([refused.status, problemsOf(refused.body)]).toEqual([400, [problem]]);
    }
    const { body } = await choose('merge', null);
    expect(stateOf(body).purposes).toEqual({ title: chosen, worker: chosen, summary: chosen });

    expect(await choose('reply', null)).toMatchObject({ status: 404, body: { error: '未找到' } });
  });

  it('指着的模型移除了、来源删了，图片描述的模型改成了不支持图片：和那次修改一起改回「与回复相同」', async () => {
    const { sources, spare, logs } = await withSpare();
    const choose = (purpose: string, model: string) =>
      sources('PUT', `model-purposes/${purpose}`, { choice: { source: spare, model } });
    await choose('caption', 'model-c');
    await choose('title', 'model-c');
    await choose('worker', 'model-b');
    const models = `model-sources/${spare}/models`;

    const blind = await sources('PATCH', models, { model: 'model-c', images: false });
    expect(Object.keys(stateOf(blind.body).purposes)).toEqual(['title', 'worker']);
    expect(logs('settings.sources_changed').at(-1)!.fields).toEqual({
      changed: { [spare]: ['models'] },
      purposes: ['caption'],
    });
    const removed = await sources('DELETE', models, { models: ['model-c'] });
    expect(Object.keys(stateOf(removed.body).purposes)).toEqual(['worker']);
    const deleted = await sources('DELETE', `model-sources/${spare}`);
    expect(stateOf(deleted.body).purposes).toEqual({});
  });
});

describe('存、并发、退出', () => {
  it('没有变化：200，不写文件、不推事件、不记日志', async () => {
    const { sources, patchSource, path, events, logs } = await setup();

    for (const { status } of [
      await patchSource({ name: '默认', model: 'model-a', sessionHeader: true }),
      await patchSource({}),
      await sources('PUT', 'model-sources/order', { ids: ['default'] }),
      await sources('PUT', 'model-purposes/title', { choice: null }),
      await sources('DELETE', 'model-sources/default/models', { models: ['gone'] }),
    ]) {
      expect(status).toBe(200);
    }
    await sleep(20);
    expect(existsSync(path)).toBe(false);
    expect(events.of('settings')).toEqual([]);
    expect(logs('settings.sources_changed')).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)(
    '写设置文件失败：500，什么都不变，不推事件；之后仍能接着改',
    async () => {
      const { patchSource, parsed, settingsDir, path, events, logs, send, endpoints } =
        await setup();
      const before = parsed.settings.modelSources();
      chmodSync(settingsDir, 0o500);

      expect(await patchSource({ baseURL: 'http://b.test/v1' })).toMatchObject({
        status: 500,
        body: { error: '设置未保存：设置文件写入失败' },
      });
      expect(parsed.settings.modelSources()).toEqual(before);
      expect(parsed.settings.values().LUOLI_BASE_URL).toBe('http://a.test/v1');
      await send('一');
      expect(endpoints.calls.map((call) => call.host)).toEqual(['a.test']);
      expect(events.of('settings')).toEqual([]);
      expect(logs('settings.write_failed')).toHaveLength(1);

      chmodSync(settingsDir, 0o700);
      expect((await patchSource({ name: '网关' })).status).toBe(200);
      expect(storedSources(path)).toMatchObject([{ name: '网关', baseURL: 'http://a.test/v1' }]);
    },
  );

  it('同时来的几次修改（连同别的设置）都落下', async () => {
    const { sources, patch, path } = await setup();
    const add = (id: string) =>
      sources('POST', 'model-sources/default/models', { models: [{ id }] });

    const results = await Promise.all([
      add('model-b'),
      patch({ LUOLI_MAX_STEPS: 80 }),
      add('model-c'),
      sources('PATCH', 'model-sources/default', { name: '网关' }),
    ]);

    expect(results.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    const [source] = storedSources(path);
    expect(source).toMatchObject({
      name: '网关',
      models: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-c' }],
    });
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ LUOLI_MAX_STEPS: '80' });
  });

  it('正在退出：503；请求体超过 256 KB：413；都不存', async () => {
    const { service, sources, path } = await setup();
    const large = { name: 'x'.repeat(256 * 1024) };
    expect(await sources('PATCH', 'model-sources/default', large)).toMatchObject({
      status: 413,
      body: { error: '请求体太大' },
    });

    service.closing();
    for (const [method, url, body] of [
      ['POST', 'model-sources', {}],
      ['PATCH', 'model-sources/default', { name: '改名' }],
      ['DELETE', 'model-sources/default', undefined],
      ['PUT', 'model-purposes/title', { choice: null }],
      ['POST', 'model-sources/fetch-models', { source: 'default' }],
    ] as const) {
      expect(await sources(method, url, body)).toMatchObject({
        status: 503,
        body: { error: '核心服务正在退出' },
      });
    }
    expect(existsSync(path)).toBe(false);
  });

  it('改的过程中，接口、事件、日志里都没有 key、附加请求头的值、地址里的凭据；日志里也没有名称、地址、模型名；不是第一个的来源同样记进要抹的清单，再启动也是', async () => {
    const secrets = ['sk-key-n-0123456789', 'team-secret-0123', 'urlowner', 'hunter2-hunter2'];
    const [key, team, user, password] = secrets;
    const { sources, get, events, service, patchSource, path } = await setup();
    const url = `http://${user}:${password}@b.test/v1`;
    const fields = { baseURL: url, apiKey: key, headers: `X-Demo-Team: ${team}` };
    const added = await sources('POST', 'model-sources', {
      name: 'spare-name',
      ...fields,
      models: [{ id: 'spare-model' }],
    });
    // 这时只有排在第二的来源有它们
    expect(service.secrets.redact(secrets.join(' '))).toBe('*** *** *** ***');
    const restarted = createSecrets();
    trackModelSecrets(parseTestConfig(path, {}).settings, restarted);
    expect(restarted.redact(secrets.join(' '))).toBe('*** *** *** ***');
    const replies = [
      added,
      await patchSource(fields),
      // 不合规的也不带值
      await patchSource({ ...fields, name: '', headers: `X-Demo-Team ${team}` }),
      await patchSource({ ...fields, baseURL: `ftp://${user}:${password}@b.test` }),
    ];
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 400, 400]);
    await waitUntil(() => events.of('settings').length === 2);

    const logged = JSON.stringify(service.entries);
    const shown = [
      ...replies.map(({ text }) => text),
      JSON.stringify(await get()),
      ...events.received.map(({ raw }) => raw),
      logged,
    ].join('\n');
    for (const secret of secrets) expect(shown).not.toContain(secret);
    for (const value of ['spare-name', 'spare-model', 'b.test']) {
      expect(logged).not.toContain(value);
    }
  });
});
