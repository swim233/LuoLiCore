import type { TelegramChat } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeTelegram } from '../../telegram/fake-api.js';
import type { TelegramSettings } from '../../telegram/config.js';
import { parsePublicUrl } from '../public-url.js';
import { startTelegramFrontend } from '../telegram.js';
import { recordingLogger, testService } from '../test-kit.js';
import type { PasskeyCreationOptions, PasskeyRequestOptions } from '../types.js';
import { createLoginNotifier } from './notify.js';
import { hashPassword } from './password.js';
import { fakePasskey } from './test-passkey.js';

// 登录通知（ADR-0034）：核心服务的登录接口（app.request()）接上真的 Telegram 前端，Bot API 是本地假的；看它收到的
// 消息。钟点按上海（UTC+8）

const password = 'correct horse battery staple';
const json = { 'content-type': 'application/json' };
const host = 'luoli.example.com';
const origin = 'https://luoli.example.com';
const chromeAndroid =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
/** 私聊白名单里的用户 */
const owner = '11';

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 等到条件成立（最多 2 秒） */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
}

/** notifyTo 为 null 时是没填登录通知 */
async function setup({ notifyTo = owner as string | null, telegram = true } = {}) {
  const clock = { now: Date.parse('2026-12-18T08:00:00.000Z') };
  const holder: { notify?: ReturnType<typeof createLoginNotifier>['notify'] } = {};
  const service = await testService({
    auth: {
      publicUrl: parsePublicUrl(origin)!,
      now: () => new Date(clock.now),
      notify: (event) => holder.notify?.(event),
    },
  });
  cleanups.push(() => service.sessions?.close(0, 300));
  service.webState.auth.setPassword(
    await hashPassword(password, { N: 1024, r: 8, p: 1 }),
    new Date(),
  );

  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  // 私聊白名单（测试里会往里加）
  const users = new Set([owner]);
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users,
    wakeWords: ['nori'],
    errorText: '（出了点问题）',
    staleMs: 60 * 60_000,
    rich: true,
    usage: true,
    waitMs: 50,
    maxWaitMs: 500,
  };
  const frontend = telegram
    ? await startTelegramFrontend({
        config: { token, apiUrl: api.url, settings: () => settings },
        sessions: service.sessions!,
        storage: service.observed,
        logger: recordingLogger().logger,
        live: service.live,
        status: service.status,
        events: service.events,
        tasks: service.tasks,
        pollTimeoutSeconds: 1,
      })
    : undefined;
  if (frontend) {
    cleanups.push(() => frontend.stop());
    await frontend.caughtUp;
  }
  const state: { notifyTo: string | undefined; closing: boolean } = {
    notifyTo: notifyTo ?? undefined,
    closing: false,
  };
  const { logger, entries } = recordingLogger();
  holder.notify = createLoginNotifier({
    userId: () => state.notifyTo,
    telegram: () => frontend?.bot,
    closing: () => state.closing,
    logger,
    timeZone: 'Asia/Shanghai',
  }).notify;

  const call = (
    path: string,
    {
      body,
      cookie,
      peer,
      method = 'POST',
    }: { body?: unknown; cookie?: string; peer?: string; method?: string } = {},
  ) =>
    service.bare(
      path,
      {
        method,
        headers: {
          host,
          origin,
          'user-agent': chromeAndroid,
          ...json,
          ...(cookie ? { cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      peer ? { incoming: { socket: { remoteAddress: peer } } } : undefined,
    );
  const loggedIn = async (peer = '203.0.113.5') => {
    const response = await call('/api/auth/login', { body: { password }, peer });
    expect(response.status).toBe(204);
    return response.headers.getSetCookie()[0]!.split(';')[0]!;
  };
  /** 私聊里收到的消息的正文，按先后 */
  const received = () =>
    api.delivered.filter((message) => message.chatId === owner).map((message) => message.text);

  return { service, api, state, entries, call, loggedIn, received, clock, users };
}

describe('登录通知', () => {
  it('每一种的原文：逐行，照原文发普通消息（富文本开着也不按 Markdown 转）；不进历史', async () => {
    const s = await setup();
    const device = fakePasskey();

    // 每一步等这一条到了再走下一步（发送不等，几条同时在路上时先后不定）
    const step = async (count: number) => until(() => s.received().length === count);
    // 密码登录
    const cookie = await s.loggedIn();
    await step(1);
    // 添加通行密钥，改个带符号的名字，再用它登录
    const creation = (await (
      await s.call('/api/auth/passkeys/options', { body: { currentPassword: password }, cookie })
    ).json()) as PasskeyCreationOptions;
    expect(
      (await s.call('/api/auth/passkeys', { body: device.register(creation, origin), cookie }))
        .status,
    ).toBe(201);
    await step(2);
    const name = '*书房* _电脑_ [a](b) `x` $y$ 1. 2.';
    await s.call(`/api/auth/passkeys/${device.id}`, { method: 'PATCH', body: { name }, cookie });
    const request = (await (
      await s.call('/api/auth/login/passkey/options', { body: {} })
    ).json()) as PasskeyRequestOptions;
    expect(
      (
        await s.call('/api/auth/login/passkey', {
          body: device.login(request, origin),
          peer: '2001:db8::7',
        })
      ).status,
    ).toBe(204);
    await step(3);
    // 改密码，删掉通行密钥
    const changed = await s.call('/api/auth/password', {
      body: { currentPassword: password, newPassword: 'another long password' },
      cookie,
    });
    const renewed = changed.headers.getSetCookie()[0]!.split(';')[0]!;
    await step(4);
    await s.call(`/api/auth/passkeys/${device.id}`, { method: 'DELETE', cookie: renewed });
    await step(5);

    const ua = '设备：Chrome · Android';
    expect(s.received()).toEqual([
      ['面板登录', '方式：密码', 'IP：203.0.113.5', ua].join('\n'),
      ['已添加通行密钥「Chrome · Android」', 'IP：127.0.0.1', ua].join('\n'),
      ['面板登录', `方式：通行密钥「${name}」`, 'IP：2001:db8::7', ua].join('\n'),
      ['面板密码已修改，其他设备已退出登录', 'IP：127.0.0.1', ua].join('\n'),
      [`已删除通行密钥「${name}」`, 'IP：127.0.0.1', ua].join('\n'),
    ]);
    expect(s.api.delivered.every((message) => message.kind === 'plain')).toBe(true);
    expect(s.api.delivered.every((message) => message.entities === undefined)).toBe(true);
    expect(await s.service.storage.listConversations('telegram')).toEqual([]);
    expect(s.entries.filter((entry) => entry.msg === 'auth.notified')).toHaveLength(5);
  });

  it('同一 IP 被锁、合计那一道停下：解除、恢复的钟点按时区，24 小时制', async () => {
    const s = await setup();
    const wrong = (peer: string) =>
      s.call('/api/auth/login', { body: { password: 'wrong password!!' }, peer });

    for (let i = 0; i < 5; i++) await wrong('203.0.113.5');
    await until(() => s.received().length === 1);
    s.clock.now += 32 * 60_000;
    for (let i = 0; i < 15; i++) await wrong(`198.51.100.${i}`);
    await until(() => s.received().length === 2);

    expect(s.received()).toEqual([
      ['密码登录已锁定', 'IP：203.0.113.5', '解除时间：16:15'].join('\n'),
      ['密码登录已暂停：各来源合计失败次数过多', '恢复时间：17:32', '通行密钥不受影响。'].join(
        '\n',
      ),
    ]);
  });

  it('没填、退出登录、正在退出时不发；不在私聊白名单里时发不出，只记日志（不记正文）', async () => {
    const s = await setup({ notifyTo: null });

    const cookie = await s.loggedIn();
    await s.call('/api/auth/logout', { body: {}, cookie });
    s.state.notifyTo = owner;
    s.state.closing = true;
    await s.loggedIn();
    s.state.closing = false;
    s.state.notifyTo = '22';
    await s.loggedIn();
    await until(() => s.entries.some((entry) => entry.msg === 'auth.notify_failed'));

    expect(s.api.delivered).toEqual([]);
    expect(s.entries.filter((entry) => entry.msg === 'auth.notify_failed')).toEqual([
      {
        level: 'warn',
        msg: 'auth.notify_failed',
        fields: { kind: 'login', reason: 'not-allowed' },
      },
    ]);
    // 再加进白名单就发得出
    s.users.add('22');
    await s.loggedIn();
    await until(() => s.api.delivered.length === 1);
    expect(s.api.delivered[0]).toMatchObject({ chatId: '22', kind: 'plain' });
  });

  it('没启动 Telegram 时不发，登录照常', async () => {
    const s = await setup({ telegram: false });

    await s.loggedIn();

    expect(s.api.delivered).toEqual([]);
    expect(s.entries).toEqual([]);
  });
});
