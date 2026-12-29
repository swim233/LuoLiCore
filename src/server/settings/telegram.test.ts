import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import { recordingLogger, testService } from '../test-kit.js';
import { startTelegramFrontend } from '../telegram.js';
import { parseTestConfig, settingsApi, sleep, waitUntil } from './test-model.js';

// Telegram 的各项运行中生效（ADR-0016）：经接口改了以后 Telegram 前端的行为跟着变

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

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
 * 装一套：设置文件在临时目录里；Telegram 前端接上假的 Bot API，照服务的接法：配置里的设置现取、设置改了时通知
 */
async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-settings-telegram-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  const parsed = parseTestConfig(join(dir, 'settings.json'), {
    LUOLI_BASE_URL: 'https://api.example.com/v1',
    LUOLI_MODEL: 'some-model',
    // 等待合并调到最短（1 秒）
    LUOLI_TELEGRAM_WAIT_SECONDS: '1',
    LUOLI_TELEGRAM_MAX_WAIT_SECONDS: '1',
    LUOLI_TELEGRAM_TOKEN: token,
    LUOLI_TELEGRAM_API_URL: api.url,
  });
  const model = answering('好的');
  const service = await testService({
    model,
    // 启动了 Telegram（唤醒词取设置里的）
    telegram: { wakeWords: [] },
    settings: { current: parsed.settings },
  });
  const frontend = await startTelegramFrontend({
    config: parsed.config.telegram!,
    redact: service.secrets.redact,
    sessions: service.sessions!,
    storage: service.observed,
    logger: recordingLogger().logger,
    live: service.live,
    status: service.status,
    events: service.events,
    pollTimeoutSeconds: 1,
  });
  cleanups.push(() => frontend.stop());
  return { api, model, patch: settingsApi(service).patch };
}

describe('Telegram 的各项', () => {
  // 等待合并最短也是 1 秒，这一条要等几轮，时限放宽
  it('经接口加进白名单、换唤醒词：Telegram 前端从下一条消息起照新的', async () => {
    const { api, patch, model } = await setup();

    // 不在白名单里：不回复，也不发「正在输入」
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await sleep(300);
    expect(api.calls.map((call) => call.method)).not.toContain('sendChatAction');

    expect((await patch({ LUOLI_TELEGRAM_CHATS: [String(group.id)] })).status).toBe(200);
    const [first] = api.push({ chat: group, from: alice, text: 'nori 现在呢' });
    await waitUntil(() => api.delivered.length === 1, 5000);
    expect(api.delivered[0]).toMatchObject({ chatId: String(group.id), replyTo: first });

    expect((await patch({ LUOLI_WAKE_WORDS: ['小璃'] })).status).toBe(200);
    api.push({ chat: group, from: alice, text: 'nori 旧的唤醒词' });
    const [second] = api.push({ chat: group, from: alice, text: '小璃 新的唤醒词' });
    await waitUntil(() => api.delivered.length === 2, 5000);
    await sleep(1300);
    expect(api.delivered.map((message) => message.replyTo)).toEqual([first, second]);
    expect(model.doStreamCalls).toHaveLength(2);

    // 移出白名单：之后不回复
    expect((await patch({ LUOLI_TELEGRAM_CHATS: [] })).status).toBe(200);
    api.push({ chat: group, from: alice, text: '小璃 移出以后' });
    await sleep(1300);
    expect(api.delivered).toHaveLength(2);
  }, 15_000);
});
