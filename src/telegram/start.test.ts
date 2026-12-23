import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeTelegram } from './fake-api.js';
import type { StartRetry } from './start.js';
import {
  recordingLogger,
  replying,
  startTestTelegram,
  testTelegramSettings,
  testToken,
  waitUntil,
} from './test-kit.js';

// 启动时连不上：隔多久再试、哪些不再发、哪些错误不重试、中止。经真的适配器和本地假的 Bot API；等的时间换成可控的

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const unavailable = { status: 502, description: 'Bad Gateway' };
const unauthorized = { status: 401, description: 'Unauthorized' };

/** 照 prepare 安排好的失败启动，不等它；hold 时每次等着重试都停在那里 */
function start(prepare: (api: FakeTelegram) => void, { hold = false } = {}) {
  const { logger, entries } = recordingLogger();
  const stopping = new AbortController();
  const pauses: number[] = [];
  const retries: StartRetry[] = [];
  const hookups: number[] = [];
  let api!: FakeTelegram;
  const starting = startTestTelegram(replying('在'), {
    settings: testTelegramSettings({ chats: new Set([String(group.id)]) }),
    logger,
    backlog: (fake) => {
      api = fake;
      prepare(fake);
    },
    timeouts: { startMs: 150 },
    signal: stopping.signal,
    onStartRetry: (retry) => retries.push(retry),
    startPause: async (ms, signal) => {
      pauses.push(ms);
      if (!hold) return;
      await new Promise((_, reject) =>
        signal!.addEventListener('abort', () => reject(signal!.reason as Error)),
      );
    },
    avatars: () => {
      hookups.push(pauses.length);
      return () => {};
    },
  });
  starting.then(
    ({ close }) => cleanups.push(close),
    () => {},
  );
  return {
    starting,
    stopping,
    entries,
    pauses,
    retries,
    hookups,
    /** 启动的两个请求，按收到的先后 */
    requests: () =>
      api.requests
        .map(({ method }) => method)
        .filter((method) => method === 'getMe' || method === 'deleteWebhook'),
    api: () => api,
  };
}

describe('启动时连不上 Telegram', () => {
  it('一直重试到连上：隔 2、5、10、15 秒，之后都是 15 秒，429 照给的时间等；成过的请求不再发；连上以后照常收发', async () => {
    const s = start((api) => {
      api.hang('getMe');
      api.failCalls('getMe', unavailable);
      api.hang('deleteWebhook');
      api.failCalls('deleteWebhook', unavailable, unavailable, {
        status: 429,
        description: 'Too Many Requests',
        retryAfter: 40,
      });
    });
    await s.starting;

    expect(s.pauses).toEqual([2000, 5000, 10_000, 15_000, 15_000, 40_000]);
    expect(s.requests()).toEqual([
      ...Array<string>(3).fill('getMe'),
      ...Array<string>(5).fill('deleteWebhook'),
    ]);
    const lines = s.entries.filter(({ msg }) => msg === 'telegram.start_retry');
    expect(lines.map(({ fields }) => [fields.attempt, fields.delayMs, fields.kind])).toEqual([
      [1, 2000, 'network'],
      [2, 5000, 'network'],
      [3, 10_000, 'network'],
      [4, 15_000, 'network'],
      [5, 15_000, 'network'],
      [6, 40_000, 'rate-limit'],
    ]);
    expect(s.retries.map(({ attempt }) => attempt)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(s.entries.find(({ msg }) => msg === 'telegram.start')?.fields).toMatchObject({
      botUserId: '999',
      attempts: 7,
    });
    expect(s.hookups).toEqual([6]);

    // 名字是 getMe 拿到的那个：群里 @ 它认得出
    const { api, app } = await s.starting;
    expect(app.link().username).toBe('nori_test_bot');
    const text = '@nori_test_bot 在吗';
    api.push({
      chat: group,
      from: alice,
      text,
      entities: [{ type: 'mention', offset: 0, length: 14 }],
    });
    await waitUntil(() => api.delivered.length === 1);
  });

  it('收下请求不回应的，从头到尾到了时限算没连上；原因里没有 token', async () => {
    const s = start((api) => api.hang('getMe'));
    const begun = Date.now();
    await s.starting;
    expect(Date.now() - begun).toBeLessThan(3000);
    expect(s.pauses).toEqual([2000]);
    expect(s.retries[0]!.reason).toMatch(/^Network error calling Telegram getMe: ./);
    expect(JSON.stringify([s.entries, s.retries])).not.toContain(testToken);
  });

  it('别的错误都接着试：Telegram 说的 400、403、407、408、409，代理自己回的 JSON（401、404 也是）；错的身份不记下来', async () => {
    const said = [400, 403, 407, 408, 409].map((status) => ({ status, description: '不行' }));
    const bodies: unknown[] = [null, [], {}, { message: 'Unauthorized' }, { ok: false }];
    const garbage = [
      ...bodies.flatMap((body) => [200, 401, 404, 407].map((status) => ({ status, body }))),
      { status: 200, body: { ok: true, result: null } },
      { status: 404, body: { ok: true, result: true } },
    ];
    const identities = [true, {}, { id: '1', username: 'x' }, { id: 1 }].map((result) => ({
      status: 200,
      body: { ok: true, result },
    }));
    const s = start((api) => {
      api.failCalls('getMe', ...said, ...garbage, ...identities);
      api.failCalls('deleteWebhook', ...said, ...garbage);
    });
    const { app } = await s.starting;

    const kinds = s.entries.flatMap(({ msg, fields }) =>
      msg === 'telegram.start_retry' ? [fields.kind] : [],
    );
    const [other, network] = [said.map(() => 'other'), garbage.map(() => 'network')];
    expect(kinds).toEqual([
      ...other,
      ...network,
      ...identities.map(() => 'network'),
      ...other,
      ...network,
    ]);
    expect(app.adapter.botUserId).toBe('999');
    expect(app.link().username).toBe('nori_test_bot');
  });

  it('Telegram 说 token 不对（401、404）：不重试，启动失败；试了几次以后才收到的也一样', async () => {
    for (const [refusal, message] of [
      [unauthorized, 'Unauthorized'],
      [{ status: 404, description: 'Not Found' }, 'getMe'],
    ] as const) {
      const wrong = start((api) => api.failCalls('getMe', refusal));
      await expect(wrong.starting).rejects.toThrow(message);
      expect(wrong.pauses).toEqual([]);
    }

    const later = start((api) => api.failCalls('getMe', unavailable, unauthorized));
    await expect(later.starting).rejects.toThrow('Unauthorized');
    expect(later.pauses).toEqual([2000]);
    expect(later.hookups).toEqual([]);
  });

  it('中止：等着再试的、请求途中的都马上放弃，之后不再发请求', async () => {
    const pausing = start((api) => api.failCalls('getMe', ...Array(9).fill(unavailable)), {
      hold: true,
    });
    await waitUntil(() => pausing.pauses.length === 1);
    const requesting = start((api) => api.hang('getMe', 9));
    await waitUntil(() => requesting.api()?.requests.length === 1);

    for (const s of [pausing, requesting]) {
      const begun = Date.now();
      s.stopping.abort();
      await expect(s.starting).rejects.toMatchObject({ name: 'AbortError' });
      expect(Date.now() - begun).toBeLessThan(100);
      expect(s.requests().filter((method) => method === 'getMe')).toHaveLength(1);
      expect(s.entries.some(({ msg }) => msg === 'telegram.start')).toBe(false);
    }
    expect(requesting.requests()).toEqual(['getMe']);
  });
});
