import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type Logger, type Message } from '../../core/index.js';
import { closeAll, serve } from '../../net/test-server.js';
import { parseServerConfig } from '../config.js';
import { readSettingsFile } from '../settings/file.js';
import { testService } from '../test-kit.js';
import type { EmbeddingTestResponse, HistoryStatusResponse, SettingsResponse } from '../types.js';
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

type Behavior = 'ok' | 'hang' | 'echo-key';

/** 假的向量服务：回 3 维的向量；能挂着、回 401（说明里带着 key） */
async function embeddingServer(behavior: { now: Behavior }) {
  const calls: Array<{ model: string; input: string[]; auth?: string; userAgent?: string }> = [];
  const server = await serve((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const parsed = JSON.parse(body) as { model: string; input: string[] };
      calls.push({
        model: parsed.model,
        input: parsed.input,
        ...(request.headers.authorization ? { auth: request.headers.authorization } : {}),
        userAgent: request.headers['user-agent'],
      });
      if (behavior.now === 'hang') return;
      if (behavior.now === 'echo-key') {
        const message = `invalid key ${request.headers.authorization?.slice(7)}`;
        response.writeHead(401, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message } }));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          data: parsed.input.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
          usage: { prompt_tokens: 1 },
        }),
      );
    });
  });
  return { baseURL: `${server.origin}/v1`, calls };
}

/** searchDb 为 false：search.db 打不开（不给索引） */
async function setup({ searchDb = true }: { searchDb?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-embedding-api-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const settingsDir = join(dir, 'settings');
  mkdirSync(settingsDir);
  const path = join(settingsDir, 'settings.json');
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'http://a.test/v1',
      LUOLI_MODEL: 'model-a',
      LUOLI_API_KEY: 'sk-model-key-0123456789',
      LUOLI_SETTINGS_FILE: path,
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
    settings: { current: settings },
  });

  const json = (method: string, url: string, body: unknown) =>
    service.request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const patch = async (values: Record<string, unknown>) => {
    const response = await json('PATCH', '/api/settings', { values });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const testEmbedding = async (values: Record<string, unknown>) => {
    const response = await json('POST', '/api/settings/history/test', { values });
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
    expect(server.calls).toEqual([
      {
        model: 'eg2',
        input: ['ping'],
        auth: `Bearer ${embedKey}`,
        userAgent: 'LuoLiCore/1.0',
      },
    ]);
    expect(t.file()).toEqual({ ok: true });
    expect(t.settings.values().LUOLI_EMBEDDING_BASE_URL).toBeUndefined();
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
