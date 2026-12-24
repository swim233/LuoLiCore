import type { ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { closeAll, serve, type Handler } from '../../net/test-server.js';
import type { ModelListResponse, SettingsPatchError } from '../types.js';
import { modelService, waitUntil } from './test-model.js';

// 获取模型列表 POST /api/settings/model-sources/fetch-models：请求本地的假服务，认各种写法，各种失败

const keyA = 'sk-key-a-0123456789';
const team = 'team-a1b2c3d4e5f6';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

/** 装一套，存着的来源就指着假服务；fetchModels 默认取它的，body 是没保存的几项 */
async function setup(handler: Handler, options: { connectionTimeoutMs?: number } = {}) {
  const server = await serve(handler);
  const t = await modelService({
    routes: {},
    env: { LUOLI_BASE_URL: `${server.origin}/v1`, LUOLI_MODEL_HEADERS: `X-Demo-Team: ${team}` },
    ...options,
  });
  cleanups.push(t.cleanup);
  const fetchModels = async (body: object = {}) => {
    const response = await t.sources('POST', 'model-sources/fetch-models', {
      source: 'default',
      ...body,
    });
    return { ...response, body: response.body as ModelListResponse };
  };
  const logged = () => t.logs('settings.fetch_models').map((entry) => entry.fields);
  return { ...t, server, fetchModels, logged };
}

const json = (response: ServerResponse, content: unknown, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(content));
};

describe('请求', () => {
  it('GET <地址>/models，带存着的 key、附加请求头和 LuoLiCore/1.0，不带会话请求头；末尾有没有斜杠都对；不保存、不推事件', async () => {
    const { fetchModels, server, events, parsed } = await setup((_request, response) =>
      json(response, { data: [{ id: 'model-a' }] }),
    );
    const before = parsed.settings.modelSources();

    expect(await fetchModels()).toMatchObject({
      status: 200,
      body: { result: 'ok', models: [{ id: 'model-a' }] },
    });
    await fetchModels({ baseURL: `${server.origin}/v1/` });

    expect(server.requests.map(({ path }) => path)).toEqual(['/v1/models', '/v1/models']);
    const { headers } = server.requests[0]!;
    expect(headers).toMatchObject({
      authorization: `Bearer ${keyA}`,
      'x-demo-team': team,
      'user-agent': 'LuoLiCore/1.0',
    });
    expect(headers).not.toHaveProperty('x-session-id');
    expect(parsed.settings.modelSources()).toEqual(before);
    expect(events.of('settings')).toEqual([]);
  });

  it('没保存的几项盖过存着的，空字符串是没有；会话请求头开着时附加请求头里同名的一行不发；新来源只要地址，不带存着的 key、附加请求头', async () => {
    const { fetchModels, sources, server } = await setup((_request, response) =>
      json(response, { data: [{ id: 'model-a' }] }),
    );

    await fetchModels({
      apiKey: 'sk-key-b-9876543210',
      headers: 'User-Agent: my-client/2.0\nx-session-id: mine',
    });
    expect(server.requests[0]!.headers).not.toHaveProperty('x-session-id');
    await fetchModels({ apiKey: '' });
    const created = await sources('POST', 'model-sources/fetch-models', {
      baseURL: `${server.origin}/v1`,
    });

    expect(created.body).toMatchObject({ result: 'ok' });
    expect(
      server.requests.map(({ headers }) => [
        headers.authorization,
        headers['x-demo-team'],
        headers['user-agent'],
      ]),
    ).toEqual([
      ['Bearer sk-key-b-9876543210', undefined, 'my-client/2.0'],
      [undefined, team, 'LuoLiCore/1.0'],
      [undefined, undefined, 'LuoLiCore/1.0'],
    ]);
  });

  it('不合规的不发请求：400，写法同改来源；不收模型', async () => {
    const { sources, server } = await setup((_request, response) => json(response, []));

    const { status, body } = await sources('POST', 'model-sources/fetch-models', {
      apiKey: 1,
      model: 'model-a',
    });

    expect(status).toBe(400);
    expect((body as SettingsPatchError).error).toBe('无法获取模型列表：3 项有误');
    expect((body as SettingsPatchError).problems!.map(({ name, code }) => [name, code])).toEqual([
      ['apiKey', 'type'],
      ['model', 'unknown'],
      ['baseURL', 'required'],
    ]);
    expect(server.requests).toEqual([]);
  });
});

describe('认得的写法', () => {
  it('最外层是数组也行；id 去空白、去重，没有的、过长的丢掉，次序照对方的', async () => {
    const { fetchModels, logged } = await setup((_request, response) =>
      json(response, [
        { id: 'org/model-b' },
        { id: ' model-a ' },
        { name: '没有 id' },
        { id: '' },
        { id: 7 },
        null,
        { id: 'org/model-b', context_window: 9000 },
        { id: 'x'.repeat(201) },
      ]),
    );

    expect((await fetchModels()).body).toEqual({
      result: 'ok',
      models: [{ id: 'org/model-b' }, { id: 'model-a' }],
    });
    expect(logged()).toEqual([
      { result: 'ok', count: 2, durationMs: expect.any(Number), statusCode: 200 },
    ]);
  });

  it('上下文长度取第一个正整数，往下取到 1000 的整数倍；支不支持图片看 input_modalities；对方没给、不认得的不写', async () => {
    const entries = [
      [{ context_window: 131072, input_modalities: ['text', 'image'] }, 131000, true],
      [{ context_length: 65536, architecture: { input_modalities: ['text'] } }, 65000, false],
      [{ context_window: 0, context_length: 32000 }, 32000],
      [{ context_window: '128000', context_length: 1999.5 }],
      [{ context_window: 999, input_modalities: 'image' }],
      [
        { input_modalities: ['text'], architecture: { input_modalities: ['image'] } },
        undefined,
        false,
      ],
      [{ input_modalities: null, architecture: { input_modalities: ['image'] } }, undefined, true],
    ] as Array<[object, number?, boolean?]>;
    const { fetchModels } = await setup((_request, response) =>
      json(response, { data: entries.map(([fields], index) => ({ id: `m${index}`, ...fields })) }),
    );

    expect((await fetchModels()).body).toEqual({
      result: 'ok',
      models: entries.map(([, contextLimit, images], index) => ({
        id: `m${index}`,
        ...(contextLimit === undefined ? {} : { contextLimit }),
        ...(images === undefined ? {} : { images }),
      })),
    });
  });

  it('最多 5000 个', async () => {
    const { fetchModels } = await setup((_request, response) =>
      json(response, { data: Array.from({ length: 5001 }, (_, index) => ({ id: `m${index}` })) }),
    );
    const { body } = await fetchModels();
    expect(body.result === 'ok' && body.models.length).toBe(5000);
  });
});

describe('没有列表', () => {
  it('404、405、501、不认得的写法、超过 5 MB：unsupported；空的：empty', async () => {
    let respond: Handler = () => {};
    const { fetchModels, logged } = await setup((request, response) => respond(request, response));
    const resultOf = async (handler: Handler) => {
      respond = handler;
      return (await fetchModels()).body;
    };

    for (const status of [404, 405, 501]) {
      expect(await resultOf((_, response) => json(response, { error: 'x' }, status))).toEqual({
        result: 'unsupported',
      });
    }
    for (const text of ['<html></html>', '{"models":[]}', '"x"', 'null', '[{"name":"x"}]', '']) {
      expect(await resultOf((_, response) => void response.end(text)), text).toEqual({
        result: 'unsupported',
      });
    }
    const large = JSON.stringify({ data: [{ id: 'model-a', note: 'x'.repeat(5 * 1024 * 1024) }] });
    expect(await resultOf((_, response) => void response.end(large))).toEqual({
      result: 'unsupported',
    });
    for (const content of [[], { data: [] }]) {
      expect(await resultOf((_, response) => json(response, content))).toEqual({ result: 'empty' });
    }
    expect(logged()[0]).toEqual({
      result: 'unsupported',
      durationMs: expect.any(Number),
      statusCode: 404,
    });
  });
});

describe('失败', () => {
  it('原因同回复失败的那几句，只请求一次；日志记状态码、种类和请求 id', async () => {
    let status = 401;
    const { fetchModels, logged, server } = await setup((_request, response) =>
      json(
        response,
        { error: { message: `bad key ${keyA} for ${team}`, request_id: `req-${status}` } },
        status,
      ),
    );
    const errorOf = async (next: number) => {
      status = next;
      const { body } = await fetchModels();
      return body.result === 'failed' ? body.error : body;
    };

    expect(await errorOf(401)).toBe('API key 无效或无权限');
    expect(await errorOf(403)).toBe('API key 无效或无权限');
    expect(await errorOf(402)).toBe('模型服务余额不足');
    expect(await errorOf(429)).toBe('请求过于频繁');
    // 对方的说明里带着密钥：抹掉
    const refused = await errorOf(400);
    expect(refused).toContain('***');
    expect(refused).not.toContain(keyA);
    expect(refused).not.toContain(team);

    expect(server.requests).toHaveLength(5);
    expect(
      logged().map(({ statusCode, failure, requestId }) => [statusCode, failure, requestId]),
    ).toEqual([
      [401, 'auth', 'req-401'],
      [403, 'auth', 'req-403'],
      [402, 'balance', 'req-402'],
      [429, 'rate-limit', 'req-429'],
      [400, 'other', 'req-400'],
    ]);
  });

  it('重定向：不跟随，附加请求头不会发到别处', async () => {
    const other = await serve((_request, response) => json(response, { data: [{ id: 'x' }] }));
    const { fetchModels } = await setup((_request, response) => {
      response.writeHead(302, { location: `${other.origin}/v1/models` }).end();
    });

    expect((await fetchModels()).body).toEqual({ result: 'failed', error: '请求失败（302）' });
    expect(other.requests).toEqual([]);
  });

  it('连不上、读到一半断开：无法连接模型服务；超时：N 秒内未完成（时限在测试里改短）', async () => {
    let respond: Handler = (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"data":[', () => response.destroy());
    };
    const { fetchModels, logged } = await setup((request, response) => respond(request, response), {
      connectionTimeoutMs: 200,
    });
    const unreachable = { result: 'failed', error: '无法连接模型服务' };

    expect((await fetchModels()).body).toEqual(unreachable);
    expect((await fetchModels({ baseURL: 'http://127.0.0.1:1/v1' })).body).toEqual(unreachable);
    // 开始回了、一直没回完也算超时
    respond = (_request, response) => {
      response.writeHead(200, { 'x-request-id': 'req-1' });
      response.write('{"data":[');
    };
    expect((await fetchModels()).body).toEqual({ result: 'failed', error: '0.2 秒内未完成' });

    expect(logged().map(({ failure, requestId }) => [failure, requestId])).toEqual([
      ['unreachable', undefined],
      ['unreachable', undefined],
      ['timeout', 'req-1'],
    ]);
  });

  it('客户端断开：请求中止', async () => {
    let closed = false;
    const { service, server, logged } = await setup((_request, response) => {
      response.on('close', () => (closed = true));
    });
    const controller = new AbortController();
    const pending = Promise.resolve(
      service.request('/api/settings/model-sources/fetch-models', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ source: 'default' }),
        signal: controller.signal,
      }),
    ).catch(() => undefined);
    await waitUntil(() => server.requests.length === 1);
    controller.abort();
    await pending;

    await waitUntil(() => closed && logged().length === 1);
    expect(logged()[0]).toMatchObject({ result: 'failed', failure: 'aborted' });
  });

  it('送来的 key、附加请求头、地址里的凭据先记进要抹的清单，之后别处出现也抹；日志里没有地址、模型名', async () => {
    const { fetchModels, service, server } = await setup((_request, response) =>
      json(response, { data: [{ id: 'listed-model' }] }),
    );
    const sent = ['sk-key-c-5555555555', 'team-c9d0e1f2a3b4', 'sk-in-query-0123'];
    await fetchModels({
      baseURL: `${server.origin}/v1?key=${sent[2]}`,
      apiKey: sent[0],
      headers: `X-Demo-Team: ${sent[1]}`,
    });

    expect(service.secrets.redact(sent.join(' '))).toBe('*** *** ***');
    const text = JSON.stringify(service.entries);
    for (const value of [...sent, 'listed-model', server.origin]) expect(text).not.toContain(value);
  });
});
