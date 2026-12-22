import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type Logger, type Message } from '../../core/index.js';
import { closeAll, serve } from '../../net/test-server.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import { testService } from '../test-kit.js';
import type {
  EmbeddingTestResponse,
  HistoryStatusResponse,
  SettingsPatchError,
  SettingsResponse,
} from '../types.js';
import { embeddingConfigOf } from './embedding.js';
import { createHistoryIndex } from './indexer.js';
import { openSearchDb } from './search-db.js';

// 向量服务的设置、测试连接（POST /api/settings/history/test）、索引的状态（GET /api/settings/history）：经服务
// 装配（testService），真设置文件、真核心存储和 search.db，本地的假向量服务

afterEach(closeAll);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const embedKey = 'sk-embed-0123456789abcdef';
const silent: Logger = { info: () => {}, warn: () => {}, error: () => {} };

type Behavior = 'ok' | 'hang' | 'unauthorized' | 'garbage' | 'echo-key' | 'drop' | 'not-found';

/** 假的向量服务：回 3 维的向量；能挂着、回 401（说明里带着 key）、回不是向量的东西 */
async function embeddingServer(behavior: { now: Behavior }) {
  const calls: Array<{ model: string; input: string[]; auth?: string }> = [];
  const server = await serve((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const parsed = JSON.parse(body) as { model: string; input: string[] };
      calls.push({
        model: parsed.model,
        input: parsed.input,
        ...(request.headers.authorization ? { auth: request.headers.authorization } : {}),
      });
      if (behavior.now === 'hang') return;
      if (behavior.now === 'drop') {
        request.socket.destroy();
        return;
      }
      if (behavior.now === 'not-found') {
        response.writeHead(404, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'model not found' } }));
        return;
      }
      if (behavior.now === 'unauthorized' || behavior.now === 'echo-key') {
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            error: {
              message:
                behavior.now === 'echo-key'
                  ? `invalid key ${request.headers.authorization?.slice(7)}`
                  : 'invalid key',
            },
          }),
        );
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(
          behavior.now === 'garbage'
            ? { data: [{ embedding: [] }] }
            : {
                data: parsed.input.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
                usage: { prompt_tokens: 1 },
              },
        ),
      );
    });
  });
  return { baseURL: `${server.origin}/v1`, calls };
}

async function setup({
  env = {},
  file,
  searchDb = true,
  timeoutMs,
}: {
  env?: Record<string, string>;
  /** 设置文件一开始的内容 */
  file?: Record<string, unknown>;
  /** false：search.db 打不开（不给索引） */
  searchDb?: boolean;
  timeoutMs?: number;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-embedding-api-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const settingsDir = join(dir, 'settings');
  mkdirSync(settingsDir);
  const path = join(settingsDir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'http://a.test/v1',
      LUOLI_MODEL: 'model-a',
      LUOLI_API_KEY: 'sk-model-key-0123456789',
      LUOLI_SETTINGS_FILE: path,
      ...env,
    },
    { systemUser: () => 'alice', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const settings = parsed.settings;
  const storage = openSqliteStorage(join(dir, 'luoli.db'));
  cleanups.push(() => storage.close());
  const index = searchDb
    ? createHistoryIndex({
        db: openSearchDb(join(dir, 'search.db')),
        storage,
        logger: silent,
        embedding: {
          config: () => embeddingConfigOf(settings.values()),
          timing: {
            batchSize: 8,
            batchTimeoutMs: 1000,
            retryFirstMs: 60_000,
            retryMaxMs: 60_000,
            rowsPerRead: 100,
          },
        },
      })
    : undefined;
  if (index) cleanups.push(() => index.close());
  const service = await testService({
    storage,
    ...(index ? { history: { index } } : { history: {} }),
    settings: {
      current: settings,
      ...(timeoutMs === undefined ? {} : { connectionTimeoutMs: timeoutMs }),
    },
  });

  const json = (method: string, url: string, body: unknown, init: RequestInit = {}) =>
    service.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...init,
    });
  const patch = async (values: Record<string, unknown>) => {
    const response = await json('PATCH', '/api/settings', { values });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const testEmbedding = async (values: Record<string, unknown>, init: RequestInit = {}) => {
    const response = await json('POST', '/api/settings/history/test', { values }, init);
    const text = await response.text();
    return { status: response.status, text, body: JSON.parse(text) as EmbeddingTestResponse };
  };
  const status = async () => {
    const response = await service.request('/api/settings/history');
    return (await response.json()) as HistoryStatusResponse;
  };
  const item = async (name: string) => {
    const response = await service.request('/api/settings');
    const body = (await response.json()) as SettingsResponse;
    return body.items.find((entry) => entry.name === name)!;
  };
  return {
    service,
    settings,
    storage,
    index,
    patch,
    testEmbedding,
    status,
    item,
    file: () => readSettingsFile(path),
  };
}

let seq = 0;
const said = (text: string): Message => ({
  id: `m${++seq}`,
  role: 'user',
  parts: [{ type: 'text', text }],
  metadata: {
    createdAt: new Date(Date.parse('2026-12-01T00:00:00Z') + seq * 60_000).toISOString(),
    author: { id: 'u1', name: '小明' },
  },
});

describe('向量服务的设置', () => {
  it('两个前缀：默认是 EmbeddingGemma 2 的写法；PATCH 空字符串是不要前缀（值是空的、来历是设置文件），null 恢复默认', async () => {
    const t = await setup();
    expect(await t.item('LUOLI_EMBEDDING_DOCUMENT_PREFIX')).toMatchObject({
      source: 'default',
      value: 'title: none | text:',
      default: 'title: none | text:',
    });
    expect(t.settings.values().LUOLI_EMBEDDING_QUERY_PREFIX).toBe('task: search result | query:');

    expect((await t.patch({ LUOLI_EMBEDDING_DOCUMENT_PREFIX: '' })).status).toBe(200);
    expect(t.file()).toMatchObject({ content: { LUOLI_EMBEDDING_DOCUMENT_PREFIX: '' } });
    expect(t.settings.values().LUOLI_EMBEDDING_DOCUMENT_PREFIX).toBe('');
    expect(await t.item('LUOLI_EMBEDDING_DOCUMENT_PREFIX')).toMatchObject({
      source: 'file',
      value: '',
    });

    expect((await t.patch({ LUOLI_EMBEDDING_DOCUMENT_PREFIX: null })).status).toBe(200);
    expect(t.settings.values().LUOLI_EMBEDDING_DOCUMENT_PREFIX).toBe('title: none | text:');
    expect(await t.item('LUOLI_EMBEDDING_DOCUMENT_PREFIX')).toMatchObject({ source: 'default' });
  });

  it('设置文件里写成空的是不要前缀，盖过环境变量；环境变量写空的算未设置，用默认值；别的文字项写成空的照旧用默认值', async () => {
    const fromFile = await setup({
      env: { LUOLI_EMBEDDING_QUERY_PREFIX: 'query:' },
      file: { LUOLI_EMBEDDING_QUERY_PREFIX: '', LUOLI_NAME: '' },
    });
    expect(fromFile.settings.values().LUOLI_EMBEDDING_QUERY_PREFIX).toBe('');
    expect(fromFile.settings.values().LUOLI_NAME).toBe('洛璃');

    const fromEnv = await setup({ env: { LUOLI_EMBEDDING_QUERY_PREFIX: '' } });
    expect(fromEnv.settings.values().LUOLI_EMBEDDING_QUERY_PREFIX).toBe(
      'task: search result | query:',
    );
  });

  it('key 是密钥：GET 只给有没有设置；在出错文字里抹成 ***', async () => {
    const behavior = { now: 'echo-key' as Behavior };
    const server = await embeddingServer(behavior);
    const t = await setup();
    expect(
      (
        await t.patch({
          LUOLI_EMBEDDING_BASE_URL: server.baseURL,
          LUOLI_EMBEDDING_MODEL: 'eg2',
          LUOLI_EMBEDDING_API_KEY: embedKey,
        })
      ).status,
    ).toBe(200);
    const item = await t.item('LUOLI_EMBEDDING_API_KEY');
    expect(item).toMatchObject({ kind: 'secret', set: true });
    expect(JSON.stringify(item)).not.toContain(embedKey);

    const { text } = await t.testEmbedding({});
    expect(text).not.toContain(embedKey);
    expect(text).toContain('***');
  });
});

describe('测试连接', () => {
  it('通：回返回的向量的维数和用时；只发一次、一段很短的文字，不加前缀；不保存任何东西', async () => {
    const server = await embeddingServer({ now: 'ok' });
    const t = await setup();
    const { status, body } = await t.testEmbedding({
      LUOLI_EMBEDDING_BASE_URL: server.baseURL,
      LUOLI_EMBEDDING_MODEL: 'eg2',
      LUOLI_EMBEDDING_API_KEY: embedKey,
    });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, dimensions: 3, durationMs: expect.any(Number) });
    expect(server.calls).toEqual([{ model: 'eg2', input: ['ping'], auth: `Bearer ${embedKey}` }]);
    expect(t.file()).toEqual({ ok: true });
    expect(t.settings.values().LUOLI_EMBEDDING_BASE_URL).toBeUndefined();
  });

  it('没送的项用当前的值；地址、模型合起来缺一项时 400，说明是哪一项；送了别的项、值不对时 400', async () => {
    const server = await embeddingServer({ now: 'ok' });
    const t = await setup();
    await t.patch({ LUOLI_EMBEDDING_MODEL: 'eg2' });

    const missing = await t.testEmbedding({});
    expect(missing.status).toBe(400);
    expect((missing.body as unknown as SettingsPatchError).problems).toEqual([
      expect.objectContaining({ name: 'LUOLI_EMBEDDING_BASE_URL' }),
    ]);

    expect(
      (await t.testEmbedding({ LUOLI_EMBEDDING_BASE_URL: server.baseURL })).body,
    ).toMatchObject({ ok: true });
    expect(server.calls.at(-1)!.model).toBe('eg2');

    const other = await t.testEmbedding({ LUOLI_MODEL: 'x' });
    expect(other.status).toBe(400);
    expect((other.body as unknown as SettingsPatchError).problems).toEqual([
      expect.objectContaining({ name: 'LUOLI_MODEL' }),
    ]);
    const badUrl = await t.testEmbedding({ LUOLI_EMBEDDING_BASE_URL: 'ftp://x' });
    expect(badUrl.status).toBe(400);
    expect(server.calls).toHaveLength(1);
  });

  it('不通：一句原因；连不上、超时、返回的不是向量各有说法，不重试', async () => {
    const behavior = { now: 'unauthorized' as Behavior };
    const server = await embeddingServer(behavior);
    const t = await setup({ timeoutMs: 300 });
    const values = { LUOLI_EMBEDDING_BASE_URL: server.baseURL, LUOLI_EMBEDDING_MODEL: 'eg2' };

    const unauthorized = await t.testEmbedding(values);
    expect(unauthorized.body).toMatchObject({ ok: false });
    expect(!unauthorized.body.ok && unauthorized.body.error).toContain('401');
    expect(server.calls).toHaveLength(1);

    behavior.now = 'hang';
    const slow = await t.testEmbedding(values);
    expect(slow.body).toMatchObject({ ok: false, error: '0.3 秒内未完成' });

    behavior.now = 'garbage';
    expect((await t.testEmbedding(values)).body).toMatchObject({
      ok: false,
      error: '返回的不是向量',
    });

    // 一个刚关掉的端口：拒绝连接
    const closed = createNetServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    const unreachable = await t.testEmbedding({
      ...values,
      LUOLI_EMBEDDING_BASE_URL: `http://127.0.0.1:${port}/v1`,
    });
    // 拒绝连接：审过的「无法连接到接口地址」；日志里另记原始的原因
    expect(unreachable.body).toEqual({
      ok: false,
      durationMs: expect.any(Number),
      error: '无法连接到接口地址',
    });
    expect(
      t.service.entries.filter((entry) => entry.msg === 'settings.embedding_test').at(-1)!.fields,
    ).toMatchObject({
      ok: false,
      errorType: 'CannotConnect',
      cause: expect.stringContaining('ECONNREFUSED'),
    });
  });

  it('连接被断开也是无法连接到接口地址；状态码照旧写成「请求失败（404）：…」', async () => {
    const behavior = { now: 'ok' as Behavior };
    const server = await embeddingServer(behavior);
    const t = await setup();
    const values = { LUOLI_EMBEDDING_BASE_URL: server.baseURL, LUOLI_EMBEDDING_MODEL: 'eg2' };
    behavior.now = 'drop';
    expect((await t.testEmbedding(values)).body).toMatchObject({
      ok: false,
      error: '无法连接到接口地址',
    });
    behavior.now = 'not-found';
    expect((await t.testEmbedding(values)).body).toMatchObject({
      ok: false,
      error: '请求失败（404）：model not found',
    });
  });

  it('核心服务正在退出：503，不请求', async () => {
    const server = await embeddingServer({ now: 'ok' });
    const t = await setup();
    t.service.closing();
    const { status } = await t.testEmbedding({
      LUOLI_EMBEDDING_BASE_URL: server.baseURL,
      LUOLI_EMBEDDING_MODEL: 'eg2',
    });
    expect(status).toBe(503);
    expect(server.calls).toHaveLength(0);
  });

  it('客户端断开：请求中止', async () => {
    const server = await embeddingServer({ now: 'hang' });
    const t = await setup();
    const controller = new AbortController();
    const pending = t
      .testEmbedding(
        { LUOLI_EMBEDDING_BASE_URL: server.baseURL, LUOLI_EMBEDDING_MODEL: 'eg2' },
        { signal: controller.signal },
      )
      .catch(() => 'aborted');
    const deadline = Date.now() + 2000;
    while (server.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const started = Date.now();
    controller.abort();
    await pending;
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('通了时后台等着再试的计算立刻重来', async () => {
    const behavior = { now: 'unauthorized' as Behavior };
    const server = await embeddingServer(behavior);
    const t = await setup();
    const { storage } = t;
    const id = await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1',
    });
    const store = await storage.openConversation(id);
    await store.add(said('周末去爬山'));
    await store.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
    await t.patch({ LUOLI_EMBEDDING_BASE_URL: server.baseURL, LUOLI_EMBEDDING_MODEL: 'eg2' });
    await t.index!.reconcile();
    await t.index!.vectors.idle();
    expect(await t.status()).toMatchObject({
      available: true,
      vectors: { state: 'failed', done: 0, total: 1 },
    });

    behavior.now = 'ok';
    expect((await t.testEmbedding({})).body).toMatchObject({ ok: true });
    await t.index!.vectors.idle();
    expect(await t.status()).toEqual({
      available: true,
      messages: 1,
      vectors: { state: 'ready', total: 1 },
    });
  });
});

describe('状态', () => {
  it('search.db 打不开：available 是 false；未启用、正在算、可用、不可用', async () => {
    expect(await (await setup({ searchDb: false })).status()).toEqual({ available: false });

    const behavior = { now: 'hang' as Behavior };
    const server = await embeddingServer(behavior);
    const t = await setup();
    const id = await t.storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1',
    });
    const store = await t.storage.openConversation(id);
    for (let i = 0; i < 9; i++) await store.add(said(`第${i}条`));
    await store.addSegment({ startSeq: 10, startReason: 'idle', priorSummary: '摘要' });
    await store.add(said('现在'));
    await t.index!.reconcile();
    expect(await t.status()).toEqual({
      available: true,
      messages: 10,
      vectors: { state: 'disabled' },
    });

    await t.patch({ LUOLI_EMBEDDING_BASE_URL: server.baseURL, LUOLI_EMBEDDING_MODEL: 'eg2' });
    const deadline = Date.now() + 2000;
    while (server.calls.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await t.status()).toEqual({
      available: true,
      messages: 10,
      vectors: { state: 'computing', done: 0, total: 2 },
    });

    // 挂着的那一批过了时限（1 秒）：减半重来，一块也超时才按失败处理；测试连接通了以后立刻重来
    await t.index!.vectors.idle();
    const failed = await t.status();
    expect(failed).toMatchObject({ vectors: { state: 'failed', error: '1 秒内未完成' } });
    behavior.now = 'ok';
    await t.testEmbedding({});
    await t.index!.vectors.idle();
    expect(await t.status()).toEqual({
      available: true,
      messages: 10,
      vectors: { state: 'ready', total: 2 },
    });
  });
});
