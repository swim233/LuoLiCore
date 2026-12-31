import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createMemoryStorage, type Message, type Storage } from '../../core/index.js';
import { closeAll, serve } from '../../net/test-server.js';
import { observeStorage } from '../observed-storage.js';
import type { SettingValues } from '../settings/definitions.js';
import { recordingLogger, waitUntil } from '../test-kit.js';
import { history } from './history.js';
import { createComponentHost } from './host.js';

// 检索历史消息的接线：真的 search.db、真的宿主，向量服务是本机的。索引本身见 history/ 的测试

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-history-component-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function start(path: string, values: Partial<SettingValues> = {}, redact = (text: string) => text) {
  const { logger, entries } = recordingLogger();
  const lines: string[] = [];
  const host = createComponentHost({
    components: [history],
    logger,
    report: (line) => lines.push(line),
  });
  cleanups.push(() => host.stop());
  const inner = createMemoryStorage();
  const storage = observeStorage(inner, (change) => host.bus.emit('storage:changed', change));
  host.provide('paths', { search: path, requests: ':memory:' });
  host.provide('settings', {
    values: () => values as SettingValues,
    addEffect: () => () => {},
  });
  host.provide('storage', storage);
  host.provide('replyActive', () => false);
  host.provide('redact', redact);
  return { host, inner, storage, lines, entries };
}

let ids = 0;
/** 新建一个会话，写一条，再切到新的一段：语义检索只算已经结束的段 */
async function write(storage: Storage, text: string): Promise<void> {
  const id = await storage.createConversation({ platform: 'web' });
  const message: Message = {
    id: `m${++ids}`,
    role: 'user',
    parts: [{ type: 'text', text }],
    metadata: { createdAt: '2026-12-03T13:02:00.000Z', author: { id: 'u1', name: '小明' } },
  };
  const store = await storage.openConversation(id);
  await store.add(message);
  await store.addSegment({ startSeq: 2, startReason: 'idle', priorSummary: '摘要' });
}

it('写入的消息跟着进索引，启动之前写的等占住端口以后对账；停了以后关掉', async () => {
  const { host, inner, storage } = start(join(tempDir(), 'search.db'));
  await write(inner, '以前写的');
  await host.settled();
  const { index } = host.get('history')!;
  const messages = () => index.vectors.status()?.messages;

  await write(storage, '刚写的');
  await index.settled();
  expect(messages()).toBe(1);
  host.run();
  await waitUntil(() => messages() === 2);

  await host.stop();
  expect(index.reader()).toBeUndefined();
});

it('改了向量服务的设置：照新的配置重来；改别的不理会', async () => {
  let requests = 0;
  const server = await serve((_request, response) => {
    requests++;
    response.writeHead(500);
    response.end();
  });
  const values: Partial<SettingValues> = {};
  const { host, storage } = start(join(tempDir(), 'search.db'), values);
  await host.settled();
  host.run();
  const { index } = host.get('history')!;
  await write(storage, '去香山看红叶');
  await index.settled();
  await index.reconcile();
  expect(index.vectors.status()?.vectors.state).toBe('disabled');

  Object.assign(values, {
    LUOLI_EMBEDDING_BASE_URL: `${server.origin}/v1`,
    LUOLI_EMBEDDING_MODEL: 'some-embedding',
    LUOLI_EMBEDDING_QUERY_PREFIX: '',
    LUOLI_EMBEDDING_DOCUMENT_PREFIX: '',
  });
  host.bus.emit('settings:changed', { names: ['LUOLI_NAME'] });
  await index.vectors.idle();
  expect(requests).toBe(0);
  host.bus.emit('settings:changed', { names: ['LUOLI_EMBEDDING_MODEL'] });
  await waitUntil(() => requests > 0);
});

it('向量服务的报错里带着密钥：日志、给设置页的状态里都抹掉', async () => {
  const key = 'sk-embedding-0123456789';
  const server = await serve((_request, response) => {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: `密钥 ${key} 无效` } }));
  });
  const { host, storage, entries } = start(
    join(tempDir(), 'search.db'),
    {
      LUOLI_EMBEDDING_BASE_URL: `${server.origin}/v1`,
      LUOLI_EMBEDDING_MODEL: 'some-embedding',
      LUOLI_EMBEDDING_API_KEY: key,
      LUOLI_EMBEDDING_QUERY_PREFIX: '',
      LUOLI_EMBEDDING_DOCUMENT_PREFIX: '',
    },
    (text) => text.replaceAll(key, '***'),
  );
  await host.settled();
  host.run();
  const { index } = host.get('history')!;
  await write(storage, '去香山看红叶');
  const vectors = () => index.vectors.status()?.vectors;
  await waitUntil(() => vectors()?.state === 'failed');

  for (const text of [vectors(), entries].map((value) => JSON.stringify(value))) {
    expect(text).toContain('密钥 *** 无效');
    expect(text).not.toContain(key);
  }
});

it('无法打开 search.db：说清是哪个文件、为什么、影响什么，文件不动', async () => {
  const path = join(tempDir(), 'search.db');
  writeFileSync(path, 'not sqlite '.repeat(200));
  const { host, lines, entries } = start(path);
  await host.settled();
  const reason = `无法打开检索数据库（${path}）：file is not a database`;
  expect(lines).toEqual([`[模块：历史消息检索] 启动失败：${reason}`]);
  expect(await host.started()).toEqual([
    '启动完成，1 个模块未启动：',
    '  [模块：历史消息检索]',
    `    原因：${reason}`,
    '    影响：所有会话均无法检索更早的历史消息，聊天记录不受影响',
  ]);
  expect(entries.map(({ msg }) => msg)).toEqual([
    'search.open_failed',
    'components.failed',
    'components.ready',
  ]);
  expect(host.get('history')).toBeUndefined();
});
