import { afterEach, describe, expect, it } from 'vitest';
import { closeAll } from '../../net/test-server.js';
import type { SettingsTestResponse } from '../types.js';
import { answer, httpEndpoint, modelService } from './test-model.js';

// 地址里的凭据不从出错文字、日志里出来（ADR-0034）：Node 的 fetch 不收带用户名、密码的地址，抛的错里是整段原地址。
// 用真的本地 HTTP 服务和全局的 fetch，照服务的接法记秘密、抹出错文字；日志照服务的写法按秘密抹（logger 写盘前抹）

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

const password = 'fpw-secret-4242';
const token = 'ftok-31415';
const bareKey = 'sk-bare-key-271828';

async function setup(credentialed: (origin: string) => string) {
  const server = await httpEndpoint((call) => answer(call, 'pong'));
  const origin = server.baseURL.slice(0, -'/v1'.length);
  const t = await modelService({
    env: { LUOLI_BASE_URL: credentialed(origin) },
    routes: {},
    endpoint: globalThis.fetch,
  });
  cleanups.push(t.cleanup);
  /** 日志照服务的写法：每行写盘前按此刻记着的秘密抹 */
  const writtenLogs = () =>
    t.service.entries.map((entry) => t.service.secrets.redact(JSON.stringify(entry))).join('\n');
  return { ...t, origin, writtenLogs };
}

/** 一段文字里不出现地址里的凭据 */
function expectClean(text: string, label: string) {
  for (const secret of [password, token, bareKey]) expect(text, label).not.toContain(secret);
}

describe('地址里的凭据（ADR-0034）', () => {
  it('当前的地址带用户名、密码、查询值：测试连接的结果、回复出错的 errorText、日志里都没有原值', async () => {
    const { testConnection, send, writtenLogs, origin, service } = await setup(
      (base) => `${base.replace('http://', `http://fu:${password}@`)}/v1?token=${token}`,
    );

    const tested = await testConnection({});
    expect(tested.status).toBe(200);
    const result = tested.body as SettingsTestResponse;
    expect(result.ok).toBe(false);
    // 出错了，原因照给，只是地址那一段抹掉
    expect(result.ok ? '' : result.error).toContain('***');
    expectClean(tested.text, '测试连接');

    const { stream } = await send('你好');
    expect(stream).toContain('"type":"error"');
    expectClean(stream, '对话的流');

    // 记下的那一行里本来有原值（fetch 的错里是整段地址），写盘前抹掉
    expect(JSON.stringify(service.entries)).toContain(password);
    const logs = writtenLogs();
    expect(logs).toContain('reply.failed');
    expectClean(logs, '日志');
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('运行中改成带凭据的地址（PATCH）、测试连接时送来的地址：同样抹掉', async () => {
    const { testConnection, patch, send, writtenLogs, origin } = await setup(
      (base) => `${base}/v1`,
    );
    const withQuery = `${origin.replace('http://', `http://fu:${password}@`)}/v1?${bareKey}`;

    const tried = await testConnection({ LUOLI_BASE_URL: withQuery });
    expectClean(tried.text, '测试连接送来的地址');

    const changed = `${origin.replace('http://', `http://u:${token}@`)}/v1`;
    expect((await patch({ LUOLI_BASE_URL: changed })).status).toBe(200);
    const { stream } = await send('你好');
    expectClean(stream, '改了以后的对话');
    expectClean(writtenLogs(), '日志');
  });

  it('向量服务的地址同样：读设置只给抹过的，它的测试连接的结果里没有原值', async () => {
    const embeddingUrl = `http://eu:${password}@127.0.0.1:1/v1?key=${token}`;
    const server = await httpEndpoint((call) => answer(call, 'pong'));
    const t = await modelService({
      env: { LUOLI_BASE_URL: server.baseURL, LUOLI_EMBEDDING_BASE_URL: embeddingUrl },
      routes: {},
      endpoint: globalThis.fetch,
    });
    cleanups.push(t.cleanup);

    const item = (await t.get()).items.find((entry) => entry.name === 'LUOLI_EMBEDDING_BASE_URL');
    expect(item).toMatchObject({ value: 'http://***:***@127.0.0.1:1/v1?key=***' });
    expect(t.service.secrets.redact(embeddingUrl)).toBe('***');

    const sent = `http://eu:${password}@127.0.0.1:1/v2?${bareKey}`;
    const response = await t.service.request('/api/settings/history/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        values: { LUOLI_EMBEDDING_BASE_URL: sent, LUOLI_EMBEDDING_MODEL: 'embed-model' },
      }),
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toMatchObject({ ok: false });
    expectClean(text, '向量服务的测试连接');
  });

  it('没有凭据的地址不记进秘密：出错文字、日志里的地址照原样', async () => {
    const { testConnection, origin, service } = await setup((base) => `${base}/v9`);

    await testConnection({ LUOLI_BASE_URL: 'http://127.0.0.1:1/v1' });

    expect(service.secrets.redact(`${origin}/v9`)).toBe(`${origin}/v9`);
    expect(service.secrets.redact('http://127.0.0.1:1/v1')).toBe('http://127.0.0.1:1/v1');
  });
});
