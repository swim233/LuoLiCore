import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { createModel, openSqliteStorage, type ModelSource } from '../core/index.js';
import { closeAll } from '../net/test-server.js';
import { startFakeTelegram } from '../telegram/fake-api.js';
import { recordingLogger, testTelegramSettings, testToken } from '../telegram/test-kit.js';
import {
  answer,
  gate,
  httpEndpoint,
  httpError,
  modelService,
  waitUntil,
  type Route,
} from './settings/test-model.js';
import { startTelegramFrontend } from './telegram.js';

// 回复失败时 Telegram 上写什么、谁看得到对方的说明、说明有没有从别处漏出去：真的本地 HTTP 服务当模型服务，
// 照服务的接法记秘密，经真的适配器发到本地假的 Bot API。那条消息怎么截短见 src/telegram/reply-failure.test.ts

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await closeAll();
});

const owner: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const privateWith = (user: TelegramUser): TelegramChat => ({
  id: user.id,
  type: 'private',
  first_name: user.first_name,
});

/** 模型服务照 route 回，Telegram 前端接上；owner 是 Alice */
async function setup({
  route = () => httpError(500, ''),
  baseURL = (served) => served,
  fetch = globalThis.fetch,
  ...options
}: {
  route?: Route;
  /** 模型的接口地址，默认就是本地那个服务的 */
  baseURL?: (served: string) => string;
  /** 请求模型用的 fetch，默认全局的 */
  fetch?: typeof globalThis.fetch;
} & Omit<Parameters<typeof modelService>[0], 'routes' | 'endpoint'> = {}) {
  const server = await httpEndpoint(route);
  const t = await modelService({
    ...options,
    env: { LUOLI_BASE_URL: baseURL(server.baseURL), ...options.env },
    routes: {},
    endpoint: fetch,
  });
  cleanups.push(t.cleanup);
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  const settings = testTelegramSettings({
    chats: new Set([String(group.id)]),
    users: new Set([String(owner.id), String(bob.id)]),
    owner: String(owner.id),
    waitMs: 5,
    maxWaitMs: 50,
  });
  const telegram = await startTelegramFrontend({
    config: { token: testToken, apiUrl: api.url, settings: () => settings },
    redact: t.service.secrets.redact,
    sessions: t.service.sessions!,
    storage: t.service.observed,
    logger: recordingLogger().logger,
    live: t.service.live,
    status: t.service.status,
    events: t.service.events,
    pollTimeoutSeconds: 1,
  });
  cleanups.push(() => telegram.stop());
  /** 在这个聊天里说一句，等她发出一条，返回那条的文字 */
  const ask = async (chat: TelegramChat, from: TelegramUser) => {
    const count = api.delivered.length;
    api.push({ chat, from, text: 'nori 在吗' });
    await waitUntil(() => api.delivered.length > count, 8000);
    await telegram.bot.idle();
    expect(api.delivered).toHaveLength(count + 1);
    return api.delivered.at(-1)!.text;
  };
  return { ...t, api, settings, ask, inOwnChat: () => ask(privateWith(owner), owner) };
}

const says = (status: number, error: object) => httpError(status, JSON.stringify({ error }));

/**
 * 一个没有东西在听的本地地址。小于 1024 的端口要有权限才能开，不会被别的用例占走；开一个再关掉的会
 */
const refusedURL = 'http://127.0.0.1:2';

describe('回复失败时 Telegram 上写什么', () => {
  it('401：说明只在 owner 自己的私聊里', async () => {
    const { ask, inOwnChat } = await setup({ route: () => says(401, { message: 'Invalid key' }) });
    const first = '（回复失败：API key 无效或无权限（401））';

    expect(await inOwnChat()).toBe(`${first}\nInvalid key`);
    // 群里由 owner 触发也一样
    expect(await ask(group, owner)).toBe(first);
    expect(await ask(privateWith(bob), bob)).toBe(first);
  });

  it('读写库出错', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-reply-failure-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    cleanups.push(() => storage.close());
    const { ask, inOwnChat } = await setup({ storage, route: (call) => answer(call, '在') });
    await inOwnChat();
    await ask(group, owner);
    const other = new DatabaseSync(path);
    cleanups.push(() => other.close());
    other.exec('ALTER TABLE segments RENAME TO gone');

    expect(await inOwnChat()).toBe('（回复失败：内部错误）\nno such table: segments');
    expect(await ask(group, owner)).toBe('（回复失败：内部错误）');
  });

  it('owner 照发出那一刻的设置看，没填写时谁都看不到说明', async () => {
    let waiting = gate();
    let requests = 0;
    const { settings, inOwnChat } = await setup({
      route: async () => {
        requests++;
        await waiting.wait();
        return says(429, { message: 'Rate limit reached' });
      },
    });
    /** 在私聊里问，回复已经开始、还没失败时改设置 */
    const askThen = async (change: () => void) => {
      waiting = gate();
      const before = requests;
      const asked = inOwnChat();
      await waitUntil(() => requests > before);
      change();
      waiting.open();
      return asked;
    };

    expect(await askThen(() => delete settings.owner)).toBe('（回复失败：请求过于频繁（429））');
    expect(await askThen(() => (settings.owner = String(owner.id)))).toBe(
      '（回复失败：请求过于频繁（429））\nRate limit reached',
    );
  });
});

describe('几家模型来源都失败', () => {
  /** 一家来源：照 route 回；没有时连不上 */
  async function source(name: string, id: string, route?: Route) {
    const baseURL = route ? (await httpEndpoint(route)).baseURL : `${refusedURL}/v1`;
    const made: ModelSource = {
      id,
      name,
      model: createModel({ baseURL, apiKey: `sk-${id}-0123456789`, modelId: id }),
    };
    return { made, address: new URL(baseURL).host };
  }

  it('每家一行只在 owner 自己的私聊里；群里、别人的私聊、没填写 owner 时只有第一行，没有任何一家的名称和地址', async () => {
    const main = await source('主网关', 'main');
    // 说明里也带着地址
    const backup = await source('备用', 'backup', (call) =>
      says(402, { message: `no balance at ${call.host}` }),
    );
    const { api, ask, inOwnChat, settings } = await setup({
      sourceList: { sources: [main.made, backup.made] },
    });
    const first = '（回复失败：模型服务余额不足（402））';

    expect(await inOwnChat()).toBe(
      [
        first,
        `主网关：无法连接模型服务，connect ECONNREFUSED ${main.address}`,
        `备用：模型服务余额不足（402），no balance at ${backup.address}`,
      ].join('\n'),
    );

    const before = api.calls.length;
    expect(await ask(group, owner)).toBe(first);
    expect(await ask(privateWith(bob), bob)).toBe(first);
    delete settings.owner;
    expect(await inOwnChat()).toBe(first);
    const sent = JSON.stringify(api.calls.slice(before));
    expect(sent).toContain('回复失败');
    for (const text of ['主网关', '备用', main.address, backup.address]) {
      expect(sent).not.toContain(text);
    }
  });
});

describe('说明里的秘密', () => {
  it('API key、附加请求头的值、bot token 都抹掉；换过 key 以后新旧都抹', async () => {
    const [oldKey, newKey, header] = ['sk-old-0123456789', 'sk-new-9876543210', 'gw-secret-778899'];
    const { inOwnChat, patchSource } = await setup({
      keyA: oldKey,
      env: { LUOLI_MODEL_HEADERS: `X-Gateway-Token: ${header}` },
      route: () =>
        says(400, { message: `old ${oldKey} new ${newKey} header ${header} bot ${testToken}` }),
    });

    expect(await inOwnChat()).toContain(`\nold *** new ${newKey} header *** bot ***`);
    expect((await patchSource({ apiKey: newKey })).status).toBe(200);
    expect(await inOwnChat()).toContain('\nold *** new *** header *** bot ***');
  });

  it('连不上的原因里带着地址里的用户名、密码、查询参数：抹掉，别的照写', async () => {
    const [password, token] = ['fpw-secret-4242', 'fq-secret-31415'];
    let cause = '';
    const { ask, inOwnChat } = await setup({
      baseURL: () => `https://gateway-user:${password}@gateway.example.com/v1?token=${token}`,
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: new Error(cause) });
      },
    });
    const first = '（回复失败：无法连接模型服务）';

    cause = `connect ECONNREFUSED gateway.example.com:443 (gateway-user:${password}, token=${token})`;
    expect(await inOwnChat()).toBe(
      `${first}\nconnect ECONNREFUSED gateway.example.com:443 (***:***, token=***)`,
    );
    cause = `cannot reach https://gateway-user:${password}@gateway.example.com/v1?token=${token}`;
    expect(await inOwnChat()).toBe(`${first}\ncannot reach ***`);
    expect(await ask(group, owner)).toBe(first);
  });

  it('说明不进网页聊天的流、实时事件和历史', async () => {
    const detail = 'Rate limit reached: see gateway-internal-page';
    const { inOwnChat, send, events, service } = await setup({
      route: () => says(429, { message: detail }),
    });

    expect(await inOwnChat()).toContain(detail);
    const { stream } = await send('你好');
    expect(stream).toContain('"type":"error"');
    await waitUntil(() => events.received.some(({ raw }) => raw.includes('请求过于频繁')));

    const info = await service.storage.findConversation('telegram', String(owner.id));
    const stored = await (await service.storage.openConversation(info!.id)).list();
    expect(stored.length).toBeGreaterThan(0);
    for (const text of [stream, JSON.stringify(events.received), JSON.stringify(stored)]) {
      expect(text).not.toContain('gateway-internal-page');
    }
  });
});
