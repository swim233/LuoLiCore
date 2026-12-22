import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore, openRequestLog } from '../../core/index.js';
import type { SettingsPatchError, SettingsTestResponse } from '../types.js';
import {
  answer,
  hanging,
  httpError,
  modelService,
  sleep,
  waitUntil,
  type EndpointCall,
} from './test-model.js';

// 测试连接 POST /api/settings/test（ADR-0016）：拿送来的接口三项（没送的用当前的）发一次最小的请求，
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
      LUOLI_BASE_URL: 'http://b.test/v1',
      LUOLI_API_KEY: keyB,
      LUOLI_MODEL: 'model-b',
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

  it('没送的项用当前的值；values 是空的时测当前的三项', async () => {
    const { testConnection, endpoints, patch } = await setup({
      routes: {
        'a.test': (call) => answer(call, 'pong'),
        'b.test': (call) => answer(call, 'pong'),
      },
    });
    await patch({ LUOLI_MODEL: 'model-a2' });

    expect((await testConnection({})).body).toMatchObject({ ok: true, model: 'model-a2' });
    expect((await testConnection({ LUOLI_BASE_URL: 'http://b.test/v1' })).body).toMatchObject({
      ok: true,
    });
    // 只送了 key：地址、模型照当前的；null 是「恢复以后的值」
    await testConnection({ LUOLI_API_KEY: keyB, LUOLI_MODEL: null });

    expect(endpoints.calls.map((call) => [call.host, call.model, call.authorization])).toEqual([
      ['a.test', 'model-a2', `Bearer ${keyA}`],
      ['b.test', 'model-a2', `Bearer ${keyA}`],
      ['a.test', 'model-a', `Bearer ${keyB}`],
    ]);
  });

  it('401：带状态码和服务说的原因', async () => {
    const { testConnection } = await setup({
      routes: {
        'a.test': () => httpError(401, JSON.stringify({ error: { message: 'Invalid API key' } })),
      },
    });

    const { status, body } = await testConnection({});

    expect(status).toBe(200);
    expect(body).toEqual({
      ok: false,
      durationMs: expect.any(Number),
      error: '请求失败（401）：Invalid API key',
    });
  });

  it('500：带服务说的原因；服务没说原因时只有状态码', async () => {
    const { testConnection } = await setup({
      routes: {
        'a.test': () => httpError(500, JSON.stringify({ error: { message: 'upstream exploded' } })),
        'b.test': () => new Response('', { status: 500, statusText: 'Internal Server Error' }),
      },
    });

    expect(failed((await testConnection({})).body)).toBe('请求失败（500）：upstream exploded');
    expect(failed((await testConnection({ LUOLI_BASE_URL: 'http://b.test/v1' })).body)).toBe(
      '请求失败（500）',
    );
  });

  it('连不上：一行说明', async () => {
    const { testConnection } = await setup({ routes: {} });

    const error = failed((await testConnection({ LUOLI_BASE_URL: 'http://nowhere.test/v1' })).body);

    expect(error).not.toBe('');
    expect(error).not.toContain('\n');
    expect(error).not.toMatch(/^请求失败（/);
  });

  it('超时：中止请求，回「N 秒内未完成」（时限在测试里改短）', async () => {
    const { testConnection, endpoints } = await setup({
      routes: { 'a.test': hanging },
      connectionTimeoutMs: 50,
    });

    const { body } = await testConnection({});

    expect(failed(body)).toBe('0.05 秒内未完成');
    expect(endpoints.calls[0]!.signal?.aborted).toBe(true);
  });

  it('客户端断开时请求被中止', async () => {
    const { service, endpoints, logs } = await setup({ routes: { 'a.test': hanging } });
    const controller = new AbortController();

    const pending = Promise.resolve(
      service.request('/api/settings/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values: {} }),
        signal: controller.signal,
      }),
    ).catch(() => undefined);
    await waitUntil(() => endpoints.calls.length === 1);
    controller.abort();
    await pending;

    await waitUntil(() => endpoints.calls[0]!.signal?.aborted === true);
    await waitUntil(() => logs('settings.test').length === 1);
    expect(logs('settings.test')[0]!.fields).toMatchObject({ ok: false, errorType: 'aborted' });
  });
});

describe('校验', () => {
  it('送的值不合规：400，problems 的样子同 PATCH，不发请求', async () => {
    const { testConnection, endpoints } = await setup({ routes: {} });

    const { status, body } = await testConnection({
      LUOLI_BASE_URL: 'ftp://example.com',
      LUOLI_MODEL: '',
      LUOLI_API_KEY: 5,
    });

    expect(status).toBe(400);
    expect(body).toEqual({
      error: '未进行测试：3 项有误',
      problems: [
        {
          name: 'LUOLI_BASE_URL',
          code: 'url-scheme',
          text: '须以 http:// 或 https:// 开头',
        },
        { name: 'LUOLI_API_KEY', code: 'type', text: '值的类型有误' },
        { name: 'LUOLI_MODEL', code: 'required', text: '须填写' },
      ],
    } satisfies SettingsPatchError);
    expect(endpoints.calls).toEqual([]);
  });

  it('地址原样送回抹过的样子：用当前的（原值）；照着它改了别处、留着 *** 的：400 masked-url，不发请求', async () => {
    const { testConnection, endpoints, get } = await setup({
      env: { LUOLI_BASE_URL: 'http://user:pw@a.test/v1?key=k1' },
      routes: { 'a.test': (call) => answer(call, 'pong') },
    });
    const shown = (await get()).items.find((item) => item.name === 'LUOLI_BASE_URL');
    expect(shown).toMatchObject({ value: 'http://***:***@a.test/v1?key=***' });

    const same = await testConnection({
      LUOLI_BASE_URL: 'http://***:***@a.test/v1?key=***',
      LUOLI_MODEL: 'model-x',
    });
    expect(same.body).toMatchObject({ ok: true });
    expect(endpoints.calls.map((call) => [call.url, call.model])).toEqual([
      ['http://user:pw@a.test/v1?key=k1/chat/completions', 'model-x'],
    ]);

    const edited = await testConnection({ LUOLI_BASE_URL: 'http://***:***@b.test/v1?key=***' });
    expect(edited.status).toBe(400);
    expect((edited.body as unknown as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_BASE_URL',
        code: 'masked-url',
        text: '地址中的 *** 是隐藏的原值，请填写完整的地址',
      },
    ]);
    expect(endpoints.calls).toHaveLength(1);
  });

  it('送了三项以外的名字：not-testable', async () => {
    const { testConnection, endpoints } = await setup({ routes: {} });

    const { status, body } = await testConnection({
      LUOLI_MODEL: 'model-b',
      LUOLI_MAX_STEPS: 80,
      LUOLI_FOO: 'x',
    });

    expect(status).toBe(400);
    expect((body as SettingsPatchError).problems).toEqual([
      {
        name: 'LUOLI_MAX_STEPS',
        code: 'not-testable',
        text: '测试连接仅可指定接口地址、API key、附加请求头、模型',
      },
      {
        name: 'LUOLI_FOO',
        code: 'not-testable',
        text: '测试连接仅可指定接口地址、API key、附加请求头、模型',
      },
    ]);
    expect(endpoints.calls).toEqual([]);
  });

  it('请求体不是 { values: { … } }：400', async () => {
    const { service } = await setup({ routes: {} });

    for (const body of ['[]', '{"values": 1}', 'not json']) {
      const response = await service.request('/api/settings/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      expect(response.status).toBe(400);
    }
  });
});

describe('不保存任何东西', () => {
  it('设置文件、当前的设置、模型调用表、请求记录、会话都没变，没有事件', async () => {
    const { testConnection, get, path, requestsPath, events, service, endpoints } = await setup({
      requestLog: true,
      routes: {
        'a.test': (call) => answer(call, 'pong'),
        'b.test': () => httpError(500, '{"error":{"message":"boom"}}'),
      },
    });
    const before = await get();
    const seen = events.received.length;

    await testConnection({ LUOLI_MODEL: 'model-x', LUOLI_API_KEY: keyB });
    await testConnection({ LUOLI_BASE_URL: 'http://b.test/v1' });
    await sleep(30);

    expect(endpoints.calls).toHaveLength(2);
    expect(existsSync(path)).toBe(false);
    expect(await get()).toEqual(before);
    expect(await service.storage.overviews()).toEqual([]);
    const zero = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 };
    expect(await service.storage.callSummary('2000-01-01T00:00:00.000Z')).toEqual({
      calls: 0,
      callsBefore: 0,
      replies: 0,
      failedReplies: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      tokensByPurpose: {
        reply: zero,
        summary: zero,
        curate: zero,
        caption: zero,
        merge: zero,
        worker: zero,
        title: zero,
      },
      byConversation: [],
      replyStarts: [],
      tokensByStart: [],
    });
    // 请求记录开着，但测试连接不经它
    await service.requestLogging!.close();
    const reader = openRequestLog({
      path: requestsPath,
      fileStore: createMemoryFileStore(),
      readOnly: true,
    });
    expect(await reader.list()).toEqual([]);
    reader.close();
    expect(events.received.slice(seen)).toEqual([]);
  });

  it('日志记一行 settings.test：通没通、用时、状态码或错误的类别；没有地址、模型、值', async () => {
    const { testConnection, logs } = await setup({
      routes: {
        'b.test': (call) => answer(call, 'pong'),
        'c.test': () => httpError(401, '{"error":{"message":"nope"}}'),
      },
      connectionTimeoutMs: 50,
    });

    await testConnection({ LUOLI_BASE_URL: 'http://b.test/v1', LUOLI_MODEL: 'model-b' });
    await testConnection({
      LUOLI_BASE_URL: 'http://c.test/v1',
      LUOLI_MODEL: 'model-c',
      LUOLI_API_KEY: keyB,
    });

    const lines = logs('settings.test').map((entry) => entry.fields);
    expect(lines).toEqual([
      { ok: true, durationMs: expect.any(Number) },
      {
        ok: false,
        durationMs: expect.any(Number),
        statusCode: 401,
        errorType: 'APICallError 401',
      },
    ]);
    const text = JSON.stringify(lines);
    for (const value of ['b.test', 'c.test', 'model-b', 'model-c', keyA, keyB, 'nope']) {
      expect(text).not.toContain(value);
    }
  });
});

describe('访问控制、退出', () => {
  it('正在退出：503；不是 JSON 415；Host 不对 403；都不发请求', async () => {
    const { service, testConnection, endpoints } = await setup({
      routes: { 'a.test': (call: EndpointCall) => answer(call, 'pong') },
    });

    const text = await service.request('/api/settings/test', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ values: {} }),
    });
    expect(text.status).toBe(415);
    const host = await service.app.request('/api/settings/test', {
      method: 'POST',
      headers: { host: 'evil.example:7310', 'content-type': 'application/json' },
      body: JSON.stringify({ values: {} }),
    });
    expect(host.status).toBe(403);

    service.closing();
    const { status, body } = await testConnection({});
    expect(status).toBe(503);
    expect(body).toEqual({ error: '核心服务正在退出' });
    expect(endpoints.calls).toEqual([]);
  });
});
