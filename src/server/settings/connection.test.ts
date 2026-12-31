import { afterEach, describe, expect, it } from 'vitest';
import type { SettingsTestResponse } from '../types.js';
import { answer, httpError, modelService } from './test-model.js';

// 测试连接 POST /api/settings/model-sources/test（ADR-0016）：拿送来的几项（没送的用来源存着的）发一次最小的请求，
// 不保存任何东西

const keyA = 'sk-key-a-0123456789';
const keyB = 'sk-key-b-9876543210';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(options: Parameters<typeof modelService>[0]) {
  const t = await modelService(options);
  cleanups.push(t.cleanup);
  return t;
}

const failed = (body: SettingsTestResponse) => {
  if (body.ok) throw new Error('应当不通');
  return body.error;
};

describe('通、不通', () => {
  it('通：回服务端报的模型名和用时；请求是最小的流式请求（一条 ping，没有 system、工具，最多 16 个 token）', async () => {
    const { testConnection, endpoints } = await setup({
      routes: { 'b.test': (call) => answer(call, 'pong', 'served-model-b') },
    });

    const { status, body } = await testConnection({
      baseURL: 'http://b.test/v1',
      apiKey: keyB,
      model: 'model-b',
    });

    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, model: 'served-model-b', durationMs: expect.any(Number) });
    expect(endpoints.calls).toHaveLength(1);
    const [call] = endpoints.calls;
    expect([call!.host, call!.path, call!.model, call!.authorization]).toEqual([
      'b.test',
      '/v1/chat/completions',
      'model-b',
      `Bearer ${keyB}`,
    ]);
    expect(call!.body).toMatchObject({
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 16,
      stream: true,
    });
    expect(call!.body.tools).toBeUndefined();
  });

  it('没送的项用来源存着的；什么都没送时测它当前的模型', async () => {
    const { testConnection, endpoints, patchSource } = await setup({
      routes: {
        'a.test': (call) => answer(call, 'pong'),
        'b.test': (call) => answer(call, 'pong'),
      },
    });
    await patchSource({ model: 'model-a2' });

    expect((await testConnection({})).body).toMatchObject({ ok: true, model: 'model-a2' });
    expect((await testConnection({ baseURL: 'http://b.test/v1' })).body).toMatchObject({
      ok: true,
    });
    // 只送了 key：地址、模型照存着的
    await testConnection({ apiKey: keyB });
    // 空字符串是没有 key
    await testConnection({ apiKey: '' });

    expect(endpoints.calls.map((call) => [call.host, call.model, call.authorization])).toEqual([
      ['a.test', 'model-a2', `Bearer ${keyA}`],
      ['b.test', 'model-a2', `Bearer ${keyA}`],
      ['a.test', 'model-a2', `Bearer ${keyB}`],
      ['a.test', 'model-a2', null],
    ]);
  });

  it('还没保存的新来源（没给 source）：只用送来的，不带存着的 key、附加请求头、会话请求头', async () => {
    const { sources, endpoints } = await setup({
      env: { LUOLI_MODEL_HEADERS: 'X-Demo-Team: team-a' },
      routes: { 'b.test': (call) => answer(call, 'pong') },
    });
    const test = (body: object) => sources('POST', 'model-sources/test', body);

    expect((await test({ baseURL: 'http://b.test/v1', model: 'model-b' })).body).toMatchObject({
      ok: true,
      model: 'model-b',
    });
    expect(endpoints.calls).toHaveLength(1);
    const { headers } = endpoints.calls[0]!;
    for (const name of ['authorization', 'x-demo-team', 'x-session-id']) {
      expect(headers.get(name)).toBeNull();
    }

    expect(await test({ apiKey: keyB })).toMatchObject({
      status: 400,
      body: {
        error: '未进行测试：2 项有误',
        problems: [
          { name: 'baseURL', code: 'required' },
          { name: 'model', code: 'required' },
        ],
      },
    });
    expect(await test({ source: 'nope', baseURL: 'http://b.test/v1' })).toMatchObject({
      status: 400,
      body: { problems: [{ name: 'source', code: 'source-missing', text: '此来源已不存在' }] },
    });
    expect(endpoints.calls).toHaveLength(1);
  });

  it('307：服务说的原因里带着 key（存着的、刚送来的）时抹掉', async () => {
    const { testConnection } = await setup({
      routes: {
        'a.test': () =>
          httpError(307, JSON.stringify({ error: { message: `old ${keyA} new ${keyB}` } })),
      },
    });

    expect(failed((await testConnection({ apiKey: keyB })).body)).toBe(
      '请求失败（307）：old *** new ***',
    );
  });
});
