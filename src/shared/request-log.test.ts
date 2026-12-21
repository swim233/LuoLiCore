import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createConversation,
  createMemoryFileStore,
  createModel,
  createSecrets,
  openRequestLog,
  type FileStore,
  type Logger,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { dataPaths } from './config.js';
import { openRequestLogging, type RequestLogging } from './request-log.js';
import { fixedSettings } from '../core/test-kit.js';
import { createMemoryStore } from '../core/storage/memory.js';

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'luolicore-request-logging-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** openai-compatible 的服务端：回一个「好」 */
const server = async () =>
  new Response(
    `data: ${JSON.stringify({
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'm',
      choices: [{ index: 0, delta: { role: 'assistant', content: '好' }, finish_reason: 'stop' }],
    })}\n\ndata: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } },
  );

const noSecrets = createSecrets();

/** 经 logging 的 fetch 跑一轮回复（会话 c1，用户说 text） */
async function replyThrough(
  logging: RequestLogging,
  fileStore: FileStore,
  logger: Logger,
  text = '你好',
) {
  const conversation = createConversation({
    settings: fixedSettings({
      model: createModel({ baseURL: 'http://fake.test/v1', modelId: 'm', fetch: logging.fetch }),
    }),
    prompts: testPrompts('你是测试助手'),
    store: createMemoryStore(),
    fileStore,
    logger,
    conversationId: 'c1',
  });
  await conversation.append({ author: { name: 'Alice' }, text });
  for await (const part of conversation.reply()) void part;
  await conversation.close();
}

/** 读出数据库里的请求（只读，另开一个连接） */
async function recorded(path: string, fileStore: FileStore) {
  const reader = openRequestLog({ path, fileStore, readOnly: true });
  try {
    return await reader.list();
  } finally {
    reader.close();
  }
}

describe('打开请求记录', () => {
  it('关着：不建数据库，请求照常发出，日志记一条 enabled: false', async () => {
    const dir = await tempDir();
    const { logger, entries } = recordingLogger();
    const fileStore = createMemoryFileStore();

    const logging = openRequestLogging({
      path: join(dir, 'requests.db'),
      state: { enabled: false, retentionDays: 30 },
      fileStore,
      logger,
      secrets: noSecrets,
      fetch: server,
    });
    await replyThrough(logging, fileStore, logger);
    await logging.close();

    expect(await readdir(dir)).toEqual([]);
    expect(entries.filter((entry) => entry.msg.startsWith('requests.'))).toEqual([
      { level: 'info', msg: 'requests.open', fields: { enabled: false } },
    ]);
  });

  it('默认打开：数据库建在主库旁边', async () => {
    const dir = await tempDir();
    const { requestsDbPath } = dataPaths({ LUOLI_DB: join(dir, 'luoli.db') });

    const logging = openRequestLogging({
      path: requestsDbPath,
      state: { enabled: true, retentionDays: 30 },
      fileStore: createMemoryFileStore(),
      logger: recordingLogger().logger,
      secrets: noSecrets,
    });
    await logging.close();

    expect(await readdir(dir)).toContain('requests.db');
  });

  it('打开时：建目录与数据库，记下回复的请求；关闭时写完再关；立即清理一次', async () => {
    const dir = await tempDir();
    const path = join(dir, 'nested', 'requests.db');
    const { logger, entries } = recordingLogger();
    const fileStore = createMemoryFileStore();

    const logging = openRequestLogging({
      path,
      state: { enabled: true, retentionDays: 30 },
      fileStore,
      logger,
      secrets: noSecrets,
      fetch: server,
    });
    await replyThrough(logging, fileStore, logger);
    // 不单独等写入：close 负责
    await logging.close();

    expect(existsSync(path)).toBe(true);
    expect(
      (await recorded(path, fileStore)).map((record) => [
        record.conversationId,
        record.purpose,
        record.outcome,
      ]),
    ).toEqual([['c1', 'reply', 'completed']]);
    expect(entries.find((entry) => entry.msg === 'requests.open')).toEqual({
      level: 'info',
      msg: 'requests.open',
      fields: { enabled: true, retentionDays: 30, path },
    });
    expect(entries.filter((entry) => entry.msg === 'requests.cleanup')).toHaveLength(1);
  });

  it('保留天数为 0 时不清理', async () => {
    const path = join(await tempDir(), 'requests.db');
    const { logger, entries } = recordingLogger();

    const logging = openRequestLogging({
      path,
      state: { enabled: true, retentionDays: 0 },
      fileStore: createMemoryFileStore(),
      logger,
      secrets: noSecrets,
    });
    await logging.close();

    expect(entries.map((entry) => entry.msg)).toEqual(['requests.open']);
  });

  it('打不开时抛错，消息里有路径', async () => {
    const dir = await tempDir();
    // 目录的位置上是一个文件：建不了目录
    await writeFile(join(dir, 'blocked'), '');
    const path = join(dir, 'blocked', 'requests.db');

    expect(() =>
      openRequestLogging({
        path,
        state: { enabled: true, retentionDays: 30 },
        fileStore: createMemoryFileStore(),
        logger: recordingLogger().logger,
        secrets: noSecrets,
      }),
    ).toThrow(`打开请求记录失败（${path}）`);
  });
});

describe('运行中切换请求记录', () => {
  async function setup(state: { enabled: boolean; retentionDays: number }) {
    const dir = await tempDir();
    const path = join(dir, 'requests.db');
    const { logger, entries } = recordingLogger();
    const fileStore = createMemoryFileStore();
    const logging = openRequestLogging({
      path,
      state,
      fileStore,
      logger,
      secrets: noSecrets,
      fetch: server,
    });
    cleanups.push(() => logging.close());
    const reply = (text?: string) => replyThrough(logging, fileStore, logger, text);
    const rows = async () => (existsSync(path) ? (await recorded(path, fileStore)).length : 0);
    return { dir, path, logging, entries, reply, rows };
  }

  it('和现在一样时没有要做的事', async () => {
    const t = await setup({ enabled: true, retentionDays: 30 });

    expect(t.logging.prepare({ enabled: true, retentionDays: 30 })).toBeUndefined();
  });

  it('关 → 开：准备时就打开数据库；生效以后的请求记上；之前的不记', async () => {
    const t = await setup({ enabled: false, retentionDays: 30 });
    await t.reply('关着时');

    const change = t.logging.prepare({ enabled: true, retentionDays: 30 })!;
    expect(existsSync(t.path)).toBe(true);
    // 还没生效：照旧不记
    await t.reply('准备好、还没生效');
    await change.commit();
    await t.reply('开了以后');
    await t.logging.close();

    expect(await t.rows()).toBe(1);
    expect(t.logging.state()).toEqual({ enabled: true, retentionDays: 30 });
    expect(t.entries.filter((entry) => entry.msg === 'requests.open').at(-1)!.fields).toEqual({
      enabled: true,
      retentionDays: 30,
      path: t.path,
    });
  });

  it('关 → 开，放弃：刚打开的关掉，仍是关着的', async () => {
    const t = await setup({ enabled: false, retentionDays: 30 });

    const change = t.logging.prepare({ enabled: true, retentionDays: 30 })!;
    change.abort();
    await t.reply();

    expect(t.logging.state().enabled).toBe(false);
    expect(await t.rows()).toBe(0);
    // 关掉了：删得掉，再打开也没有锁着
    await rm(t.path);
  });

  it('关 → 开，打不开：抛错，消息里有路径，什么都没变', async () => {
    const dir = await tempDir();
    await writeFile(join(dir, 'blocked'), '');
    const path = join(dir, 'blocked', 'requests.db');
    const logging = openRequestLogging({
      path,
      state: { enabled: false, retentionDays: 30 },
      fileStore: createMemoryFileStore(),
      logger: recordingLogger().logger,
      secrets: noSecrets,
      fetch: server,
    });

    expect(() => logging.prepare({ enabled: true, retentionDays: 30 })).toThrow(
      `打开请求记录失败（${path}）`,
    );
    expect(logging.state()).toEqual({ enabled: false, retentionDays: 30 });
    await logging.close();
  });

  it('开 → 关：生效以后的请求不记，已有的记录还在；正在写的写完才关；再打开接着记', async () => {
    const t = await setup({ enabled: true, retentionDays: 30 });
    await t.reply('开着时');

    const off = t.logging.prepare({ enabled: false, retentionDays: 30 })!;
    await off.commit();
    expect(await t.rows()).toBe(1);
    await t.reply('关了以后');
    expect(await t.rows()).toBe(1);
    expect(t.entries.some((entry) => entry.msg === 'requests.close')).toBe(true);

    const on = t.logging.prepare({ enabled: true, retentionDays: 30 })!;
    await on.commit();
    await t.reply('又开了');
    await t.logging.close();
    expect(await t.rows()).toBe(2);
  });

  it('开着改保留天数：马上按新的清一次；改成 0 不再清；关着时只记下，打开时用', async () => {
    const t = await setup({ enabled: true, retentionDays: 0 });
    const cleanups = () => t.entries.filter((entry) => entry.msg === 'requests.cleanup').length;
    expect(cleanups()).toBe(0);

    await t.logging.prepare({ enabled: true, retentionDays: 7 })!.commit();
    await vi.waitFor(() => expect(cleanups()).toBe(1));
    expect(t.logging.state()).toEqual({ enabled: true, retentionDays: 7 });

    await t.logging.prepare({ enabled: true, retentionDays: 0 })!.commit();
    await t.logging.prepare({ enabled: false, retentionDays: 0 })!.commit();
    await t.logging.prepare({ enabled: false, retentionDays: 3 })!.commit();
    expect(cleanups()).toBe(1);
    expect(
      t.entries.filter((entry) => entry.msg === 'requests.retention').map((e) => e.fields),
    ).toEqual([{ retentionDays: 7 }, { retentionDays: 0 }]);

    await t.logging.prepare({ enabled: true, retentionDays: 3 })!.commit();
    await vi.waitFor(() => expect(cleanups()).toBe(2));
    expect(t.entries.filter((entry) => entry.msg === 'requests.open').at(-1)!.fields).toEqual({
      enabled: true,
      retentionDays: 3,
      path: t.path,
    });
  });

  it('关闭以后不能再切换', async () => {
    const t = await setup({ enabled: false, retentionDays: 30 });
    await t.logging.close();

    expect(() => t.logging.prepare({ enabled: true, retentionDays: 30 })).toThrow();
    expect(existsSync(t.path)).toBe(false);
  });
});
