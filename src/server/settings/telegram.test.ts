import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, type Storage } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import { parseServerConfig } from '../config.js';
import { recordingLogger, testService } from '../test-kit.js';
import { startTelegramFrontend } from '../telegram.js';
import type {
  ServiceStatus,
  SettingItem,
  SettingsEvent,
  SettingsPatchError,
  SettingsPatchResponse,
  SettingsResponse,
} from '../types.js';
import { readSettingsFile } from './file.js';

// Telegram 的九项运行中生效（ADR-0016）：经接口改了以后 Telegram 前端的行为跟着变；唤醒词变了推 status；
// 列表存规范的写法；白名单里的 id 带名称

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await sleep(10);
  }
}

/** 每次都回答 text 的模型 */
function answering(text: string): MockLanguageModelV4 {
  return new MockLanguageModelV4({
    doStream: async () => {
      const chunks: StreamPart[] = [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: text },
        { type: 'text-end', id: 't' },
        {
          type: 'finish',
          finishReason: { unified: 'stop', raw: undefined },
          usage: {
            inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
        },
      ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
}

/**
 * 装一套：设置文件在临时目录里；env 里设了 token 时 Telegram 算启动了（telegram 时真的接上假的 Bot API，
 * 照服务的接法：配置里的设置现取、设置改了时通知）。连着一个 SSE 的面板
 */
async function setup({
  env = {},
  file,
  telegram = false,
  storage = createMemoryStorage(),
}: {
  env?: Env;
  /** 启动前设置文件里的内容（原样写进去） */
  file?: Record<string, string>;
  /** 接上 Telegram 前端（假的 Bot API） */
  telegram?: boolean;
  storage?: Storage;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-telegram-'));
  cleanups.push(() => {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const api = telegram ? await startFakeTelegram() : undefined;
  if (api) cleanups.push(() => api.close());
  const parsed = parseServerConfig(
    {
      LUOLI_BASE_URL: 'https://api.example.com/v1',
      LUOLI_MODEL: 'some-model',
      LUOLI_SETTINGS_FILE: path,
      // 等待合并调到最短（1 秒）
      LUOLI_TELEGRAM_WAIT_SECONDS: '1',
      LUOLI_TELEGRAM_MAX_WAIT_SECONDS: '1',
      ...(api ? { LUOLI_TELEGRAM_TOKEN: token, LUOLI_TELEGRAM_API_URL: api.url } : {}),
      ...env,
    },
    { systemUser: () => 'alice', file: readSettingsFile(path) },
  );
  if (!parsed.ok) throw new Error(parsed.error);
  const model = answering('好的');
  const service = await testService({
    storage,
    model,
    // 启动了 Telegram（唤醒词取设置里的）
    ...(parsed.config.telegram ? { telegram: { wakeWords: [] } } : {}),
    settings: { current: parsed.settings },
  });
  const events = await panel(service.request);
  let frontend: Awaited<ReturnType<typeof startTelegramFrontend>> | undefined;
  if (api && parsed.config.telegram) {
    frontend = await startTelegramFrontend({
      config: parsed.config.telegram,
      sessions: service.sessions!,
      storage: service.observed,
      logger: recordingLogger().logger,
      live: service.live,
      status: service.status,
      events: service.events,
      pollTimeoutSeconds: 1,
    });
    const started = frontend;
    cleanups.push(() => started.stop());
  }
  const patch = async (values: unknown) => {
    const response = await service.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ values }),
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const get = async () =>
    (await (await service.request('/api/settings')).json()) as SettingsResponse;
  const health = async () => (await (await service.request('/api/health')).json()) as ServiceStatus;
  const logs = (msg: string) => service.entries.filter((entry) => entry.msg === msg);
  return {
    service,
    api,
    frontend,
    model,
    path,
    events,
    patch,
    get,
    health,
    logs,
    fileContent: () => readSettingsFile(path),
  };
}

/** 连上 SSE，在后台一直读，收到的事件按顺序记下 */
async function panel(request: (path: string) => Response | Promise<Response>) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel().catch(() => {}));
  const decoder = new TextDecoder();
  const received: Array<{ event: string; data: unknown }> = [];
  let buffer = '';
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
          const lines = buffer.slice(0, at).split('\n');
          buffer = buffer.slice(at + 2);
          const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines
            .filter((line) => line.startsWith('data: '))
            .map((line) => line.slice(6))
            .join('\n');
          if (event) received.push({ event, data: JSON.parse(data) });
        }
      }
    } catch {
      // 测试结束时取消
    }
  })();
  await waitUntil(() => received.length > 0);
  return { received, of: (event: string) => received.filter((item) => item.event === event) };
}

const itemOf = (items: readonly SettingItem[], name: string) =>
  items.find((item) => item.name === name)!;

describe('Telegram 的九项', () => {
  it('31 项都能在运行中改：一次送全部，都存进设置文件', async () => {
    const { patch, fileContent } = await setup();

    const { status } = await patch({
      LUOLI_NAME: '小璃',
      LUOLI_WEB_NAME: '小明',
      LUOLI_REQUEST_LOG: false,
      LUOLI_REQUEST_LOG_DAYS: 7,
      LUOLI_BASE_URL: 'https://other.example.com/v1',
      LUOLI_API_KEY: 'sk-other-0123456789',
      LUOLI_MODEL_HEADERS: 'X-Demo-Team: other-team',
      LUOLI_MODEL: 'other-model',
      LUOLI_SESSION_HEADER: false,
      LUOLI_MAX_RETRIES: 1,
      LUOLI_FIRST_CHUNK_TIMEOUT: 30,
      LUOLI_CHUNK_TIMEOUT: 20,
      LUOLI_MAX_STEPS: 10,
      LUOLI_REPLY_TIMEOUT: 300,
      LUOLI_TOOL_TIMEOUT: 30,
      LUOLI_TOOL_HISTORY_CHARS: 1000,
      LUOLI_IDLE_MINUTES: 60,
      LUOLI_COMPRESS_TOKENS: 100_000,
      LUOLI_KEEP_MESSAGES: 10,
      LUOLI_SUMMARY_MAX_CHARS: 800,
      LUOLI_MEMORY: false,
      LUOLI_MEMORY_CURATE: false,
      LUOLI_TELEGRAM_CHATS: ['-1001'],
      LUOLI_TELEGRAM_USERS: ['11'],
      LUOLI_WAKE_WORDS: ['小璃'],
      LUOLI_TELEGRAM_WAIT_SECONDS: 3,
      LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 9,
      LUOLI_TELEGRAM_STALE_MINUTES: 30,
      LUOLI_TELEGRAM_RICH: false,
      LUOLI_TELEGRAM_USAGE: false,
      LUOLI_TELEGRAM_ERROR_TEXT: '稍等',
    });

    expect(status).toBe(200);
    const file = fileContent();
    expect(file.ok && Object.keys(file.content ?? {})).toHaveLength(31);
  });

  // 等待合并最短也是 1 秒，这一条要等几轮，时限放宽
  it('经接口加进白名单、换唤醒词：Telegram 前端从下一条消息起照新的', async () => {
    const { api, patch, model } = await setup({ telegram: true });
    const api_ = api!;

    // 不在白名单里：不回复，也不发「正在输入」
    api_.push({ chat: group, from: alice, text: 'nori 在吗' });
    await sleep(300);
    expect(api_.calls.map((call) => call.method)).not.toContain('sendChatAction');

    expect((await patch({ LUOLI_TELEGRAM_CHATS: [String(group.id)] })).status).toBe(200);
    const [first] = api_.push({ chat: group, from: alice, text: 'nori 现在呢' });
    await waitUntil(() => api_.delivered.length === 1);
    expect(api_.delivered[0]).toMatchObject({ chatId: String(group.id), replyTo: first });

    expect((await patch({ LUOLI_WAKE_WORDS: ['小璃'] })).status).toBe(200);
    api_.push({ chat: group, from: alice, text: 'nori 旧的唤醒词' });
    const [second] = api_.push({ chat: group, from: alice, text: '小璃 新的唤醒词' });
    await waitUntil(() => api_.delivered.length === 2);
    await sleep(1300);
    expect(api_.delivered.map((message) => message.replyTo)).toEqual([first, second]);
    expect(model.doStreamCalls).toHaveLength(2);

    // 移出白名单：之后不回复
    expect((await patch({ LUOLI_TELEGRAM_CHATS: [] })).status).toBe(200);
    api_.push({ chat: group, from: alice, text: '小璃 移出以后' });
    await sleep(1300);
    expect(api_.delivered).toHaveLength(2);
  }, 15_000);

  it('改唤醒词：推 status，/api/health 里是新的；名称以外别的项不推', async () => {
    const { patch, events, health } = await setup({ env: { LUOLI_TELEGRAM_TOKEN: token } });
    expect((await health()).assistant.wakeWords).toEqual(['nori']);

    await patch({ LUOLI_MAX_STEPS: 80 });
    await patch({ LUOLI_WAKE_WORDS: ['Nori', '小璃'] });
    await waitUntil(() => events.of('settings').length === 2);
    await waitUntil(() => events.of('status').length === 1);

    expect((events.of('status')[0]!.data as ServiceStatus).assistant.wakeWords).toEqual([
      'nori',
      '小璃',
    ]);
    expect((await health()).assistant.wakeWords).toEqual(['nori', '小璃']);
  });

  it('没启动 Telegram 时改唤醒词：能存，不推 status，状态里照旧没有唤醒词', async () => {
    const { patch, events, health, fileContent } = await setup();

    expect((await patch({ LUOLI_WAKE_WORDS: ['小璃'] })).status).toBe(200);
    await waitUntil(() => events.of('settings').length === 1);
    await sleep(30);

    expect(fileContent()).toEqual({ ok: true, content: { LUOLI_WAKE_WORDS: '小璃' } });
    expect(events.of('status')).toEqual([]);
    expect((await health()).assistant.wakeWords).toEqual([]);
  });
});

describe('等待合并不大于最长等待', () => {
  it('改的是哪一项问题就记在哪一项上；两项一起送仍然不对时记在等待合并上', async () => {
    // 默认 2 秒、8 秒
    const { patch } = await setup({
      env: { LUOLI_TELEGRAM_WAIT_SECONDS: '', LUOLI_TELEGRAM_MAX_WAIT_SECONDS: '' },
    });
    const problems = async (values: Record<string, number>) => {
      const { status, body } = await patch(values);
      expect(status).toBe(400);
      return (body as SettingsPatchError).problems!.map(({ name, code }) => `${name} ${code}`);
    };

    expect(await problems({ LUOLI_TELEGRAM_WAIT_SECONDS: 9 })).toEqual([
      'LUOLI_TELEGRAM_WAIT_SECONDS wait-order',
    ]);
    expect(await problems({ LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 1 })).toEqual([
      'LUOLI_TELEGRAM_MAX_WAIT_SECONDS max-wait-order',
    ]);
    expect(
      await problems({ LUOLI_TELEGRAM_WAIT_SECONDS: 10, LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 9 }),
    ).toEqual(['LUOLI_TELEGRAM_WAIT_SECONDS wait-order']);
    expect(
      (await patch({ LUOLI_TELEGRAM_WAIT_SECONDS: 9, LUOLI_TELEGRAM_MAX_WAIT_SECONDS: 20 })).status,
    ).toBe(200);
  });
});

describe('列表存规范的写法', () => {
  it('白名单的 id 规范、去重，唤醒词转小写、去掉空的；规范以后相同时不算变化', async () => {
    const { patch, path, events, logs } = await setup();

    const { status } = await patch({
      LUOLI_TELEGRAM_CHATS: [' -01001 ', '-1001', '22', ''],
      LUOLI_WAKE_WORDS: ['Nori', ' 小璃 ', ''],
    });
    expect(status).toBe(200);
    const saved = readFileSync(path, 'utf8');
    expect(JSON.parse(saved)).toEqual({
      LUOLI_TELEGRAM_CHATS: '-1001,22',
      LUOLI_WAKE_WORDS: 'nori,小璃',
    });
    await waitUntil(() => events.of('settings').length === 1);

    // 写法不同、规范以后相同
    const again = await patch({
      LUOLI_TELEGRAM_CHATS: ['-1001', '022'],
      LUOLI_WAKE_WORDS: ['NORI', '小璃'],
    });
    expect(again.status).toBe(200);
    await sleep(30);
    expect(readFileSync(path, 'utf8')).toBe(saved);
    expect(events.of('settings')).toHaveLength(1);
    expect(logs('settings.changed')).toHaveLength(1);
  });

  it('启动时设置文件里是手写的写法：送来规范以后相同的不算变化', async () => {
    const { patch, logs, path } = await setup({ file: { LUOLI_TELEGRAM_USERS: ' 011, 22,11' } });

    expect((await patch({ LUOLI_TELEGRAM_USERS: ['11', '22'] })).status).toBe(200);

    expect(logs('settings.changed')).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ LUOLI_TELEGRAM_USERS: ' 011, 22,11' });
  });
});

describe('白名单里 id 的名称', () => {
  async function storageWithChats() {
    const storage = createMemoryStorage();
    await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '-1001',
      title: '读书会',
    });
    await storage.createConversation({
      platform: 'telegram',
      platformConversationId: '11',
      title: '与 Alice 的私聊',
    });
    // 没有标题的会话、别的平台的会话不算
    await storage.createConversation({ platform: 'telegram', platformConversationId: '-1003' });
    await storage.createConversation({ platform: 'web', title: '-1002' });
    return storage;
  }

  it('有会话的 id 带名称（群名、私聊对方的显示名），没有的不带；GET、PATCH 的返回、settings 事件都有', async () => {
    const { get, patch, events, path } = await setup({
      storage: await storageWithChats(),
      env: { LUOLI_TELEGRAM_CHATS: '-1001,-1002,-1003', LUOLI_TELEGRAM_USERS: '11,22' },
    });

    const items = (await get()).items;
    expect(itemOf(items, 'LUOLI_TELEGRAM_CHATS')).toMatchObject({
      value: ['-1001', '-1002', '-1003'],
      names: { '-1001': '读书会' },
    });
    expect(itemOf(items, 'LUOLI_TELEGRAM_USERS')).toMatchObject({
      value: ['11', '22'],
      names: { '11': '与 Alice 的私聊' },
    });
    // 别的项没有 names
    expect(Object.keys(itemOf(items, 'LUOLI_WAKE_WORDS'))).not.toContain('names');

    const { body } = await patch({ LUOLI_TELEGRAM_CHATS: ['-1002'] });
    expect(itemOf((body as SettingsPatchResponse).items, 'LUOLI_TELEGRAM_CHATS')).toMatchObject({
      value: ['-1002'],
      names: {},
    });
    await waitUntil(() => events.of('settings').length === 1);
    const event = events.of('settings')[0]!.data as SettingsEvent;
    expect(itemOf(event.items, 'LUOLI_TELEGRAM_USERS')).toMatchObject({
      names: { '11': '与 Alice 的私聊' },
    });
    // 名称不进设置文件
    expect(readFileSync(path, 'utf8')).not.toContain('读书会');
  });

  it('读会话出错：接口照常，两个白名单不带 names，记一行日志', async () => {
    const storage = await storageWithChats();
    const failing: Storage = {
      ...storage,
      listConversations: async () => {
        throw new Error('数据库坏了');
      },
    };
    const { get, patch, logs } = await setup({
      storage: failing,
      env: { LUOLI_TELEGRAM_CHATS: '-1001' },
    });

    const response = await get();
    expect(Object.keys(itemOf(response.items, 'LUOLI_TELEGRAM_CHATS'))).not.toContain('names');
    const { status, body } = await patch({ LUOLI_TELEGRAM_USERS: ['11'] });
    expect(status).toBe(200);
    expect(
      Object.keys(itemOf((body as SettingsPatchResponse).items, 'LUOLI_TELEGRAM_USERS')),
    ).not.toContain('names');
    expect(logs('settings.names_failed').length).toBeGreaterThanOrEqual(2);
  });
});
