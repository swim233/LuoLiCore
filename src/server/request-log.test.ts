import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
import { openRequestLogging, type RequestLogging } from './request-log.js';
import { fixedSettings, recordingLogger } from '../core/test-kit.js';
import { createMemoryStore } from '../core/storage/memory.js';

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

/** 经 logging 的 fetch 跑一轮回复（会话 c1） */
async function replyThrough(logging: RequestLogging, fileStore: FileStore, logger: Logger) {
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
  await conversation.append({ author: { name: 'Alice' }, text: '你好' });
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
});
