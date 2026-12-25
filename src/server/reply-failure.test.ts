import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { createModel, openSqliteStorage, type ModelSource } from '../core/index.js';
import { fixturePrompts } from '../core/test-prompts.js';
import { closeAll } from '../net/test-server.js';
import { imageBytes, startFakeTelegram } from '../telegram/fake-api.js';
import { recordingLogger, testTelegramSettings, testToken } from '../telegram/test-kit.js';
import {
  answer,
  gate,
  httpEndpoint,
  httpError,
  modelService,
  sleep,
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
  return { ...t, api, telegram, settings, ask, inOwnChat: () => ask(privateWith(owner), owner) };
}

const says = (status: number, error: object) => httpError(status, JSON.stringify({ error }));

/** 流里先说半句，再接着发 rest（原文）；'cut' 是断开连接，'stall' 是不再出声 */
const half =
  (rest: string): Route =>
  (call) => {
    const head = JSON.stringify({
      id: 'x',
      object: 'chat.completion.chunk',
      created: 0,
      model: call.model,
      choices: [{ index: 0, delta: { role: 'assistant', content: '我觉' }, finish_reason: null }],
    });
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(`data: ${head}\n\n`));
        await sleep(20);
        if (rest === 'cut') return controller.error(new Error('断开'));
        if (rest === 'stall') return;
        controller.enqueue(encoder.encode(rest));
        controller.close();
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  };

const neverAnswers: Route = () => new Promise<never>(() => {});

/**
 * 一个没有东西在听的本地地址。小于 1024 的端口要有权限才能开，不会被别的用例占走；开一个再关掉的会
 */
const refusedURL = 'http://127.0.0.1:2';

describe('回复失败时 Telegram 上写什么', () => {
  const refused = 'connect ECONNREFUSED 127.0.0.1:';
  type Options = NonNullable<Parameters<typeof setup>[0]>;
  it.each<
    [name: string, options: () => Options | Promise<Options>, reason: string, detail?: unknown]
  >([
    [
      '内容过滤',
      () => ({ route: () => says(400, { message: 'refused', code: 'content_filter' }) }),
      '内容被模型服务拒绝（400）',
      'refused',
    ],
    [
      '余额不足',
      () => ({ route: () => says(402, { message: 'Insufficient Balance' }) }),
      '模型服务余额不足（402）',
      'Insufficient Balance',
    ],
    [
      '401',
      () => ({ route: () => says(401, { message: 'Invalid key' }) }),
      'API key 无效或无权限（401）',
      'Invalid key',
    ],
    [
      '404',
      () => ({ route: () => says(404, { message: 'no such model' }) }),
      '接口地址或模型有误（404）',
      'no such model',
    ],
    [
      '429',
      () => ({ route: () => says(429, { message: 'Rate limit reached' }) }),
      '请求过于频繁（429）',
      'Rate limit reached',
    ],
    ['503，回的是网页', () => ({ route: () => httpError(503, '<html>') }), '模型服务出错（503）'],
    [
      '400',
      () => ({ route: () => says(400, { message: 'prompt is too long' }) }),
      '请求失败（400）',
      'prompt is too long',
    ],
    [
      '连不上',
      () => ({ baseURL: () => refusedURL }),
      '无法连接模型服务',
      expect.stringContaining(refused),
    ],
    [
      '等不到第一段',
      () => ({ route: neverAnswers, env: { LUOLI_FIRST_CHUNK_TIMEOUT: '1' } }),
      '等待模型输出超时：1 秒内没有收到第一段输出',
    ],
    [
      '说到一半停住',
      () => ({ route: half('stall'), env: { LUOLI_CHUNK_TIMEOUT: '1' } }),
      '等待模型输出超时：两段输出之间超过 1 秒',
    ],
    ['说到一半断开', () => ({ route: half('cut') }), '模型输出中断', 'other side closed'],
    [
      '流里报错',
      () => ({ route: half('data: {"error":{"message":"upstream closed"}}\n\n') }),
      '模型输出中断',
      'upstream closed',
    ],
    [
      '没有结束原因',
      () => ({ route: half('data: [DONE]\n\n') }),
      '模型输出中断',
      'Response stream ended without a finish reason.',
    ],
    [
      '提示词文件写错',
      () => {
        const dir = mkdtempSync(join(tmpdir(), 'luoli-reply-failure-'));
        cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
        cpSync(fixturePrompts, join(dir, 'prompts'), { recursive: true });
        mkdirSync(join(dir, 'override'));
        writeFileSync(join(dir, 'override', 'summary-scope-recent.md'), '{{kept}}');
        return { prompts: { dir: join(dir, 'prompts'), overrideDir: join(dir, 'override') } };
      },
      '内部错误',
      expect.stringMatching(/^提示词文件有误：.*summary-scope-recent\.md/),
    ],
  ])('%s：说明只在 owner 自己的私聊里', async (_name, options, reason, detail) => {
    const { ask, inOwnChat } = await setup(await options());
    const first = `（回复失败：${reason}）`;

    const [line, ...rest] = (await inOwnChat()).split('\n');
    expect(line).toBe(first);
    expect(rest).toEqual(detail === undefined ? [] : [detail]);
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

  it('重试过的写最后一次的', async () => {
    let calls = 0;
    const { inOwnChat } = await setup({
      env: { LUOLI_MAX_RETRIES: '1' },
      route: () =>
        calls++ === 0
          ? says(503, { message: 'overloaded' })
          : says(429, { message: 'Rate limit reached' }),
    });

    expect(await inOwnChat()).toBe('（回复失败：请求过于频繁（429））\nRate limit reached');
    expect(calls).toBe(2);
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

  it('图换成占位以后不再试前面因为别的原因失败的，它们的原因照样写出来；拒收过的写最后一遍的', async () => {
    const main = await source('主网关', 'main');
    let calls = 0;
    const second = await source('第二家', 'second', () => {
      calls++;
      return says(503, { message: 'overloaded' });
    });
    const originals: boolean[] = [];
    const backup = await source('备用', 'backup', (call) => {
      const original = JSON.stringify(call.body).includes('image_url');
      originals.push(original);
      return original
        ? says(400, { message: 'cannot read image' })
        : says(403, { message: 'no permission' });
    });
    const { api, telegram } = await setup({
      env: { LUOLI_MAX_RETRIES: '0' },
      sourceList: { sources: [main.made, second.made, backup.made] },
    });
    api.addFile('p', imageBytes('image/jpeg', 'p'));
    api.push({
      chat: privateWith(owner),
      from: owner,
      caption: '看图',
      photo: [{ file_id: 'p', file_unique_id: 'p', width: 800, height: 600 }],
    });
    await waitUntil(() => api.delivered.length > 0, 8000);
    await telegram.bot.idle();
    expect(api.delivered.map(({ text }) => text)).toEqual([
      [
        '（回复失败：API key 无效或无权限（403））',
        `主网关：无法连接模型服务，connect ECONNREFUSED ${main.address}`,
        '第二家：模型服务出错（503），overloaded',
        '备用：API key 无效或无权限（403），no permission',
      ].join('\n'),
    ]);
    expect(originals).toEqual([true, false]);
    expect(calls).toBe(1);
  });

  it.each([1, 2])('流里报错、后面还有字，共 %i 家：重来以后说完的发出来，不提示', async (count) => {
    const events = [
      { error: { message: '断了' } },
      { choices: [{ index: 0, delta: { content: '多的' }, finish_reason: null }] },
    ];
    const broken = () =>
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
        headers: { 'content-type': 'text/event-stream' },
      });
    let calls = 0;
    const main = await source('主网关', 'main', (call) =>
      count === 1 && calls++ === 2 ? answer(call, '在的') : broken(),
    );
    const backup = await source('备用', 'backup', (call) => answer(call, '在的'));
    const { inOwnChat } = await setup({
      env: { LUOLI_MAX_RETRIES: '2' },
      sourceList: { sources: count === 1 ? [main.made] : [main.made, backup.made] },
    });
    expect(await inOwnChat()).toBe('在的');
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

  it('地址里的用户名、密码抹掉', async () => {
    const { inOwnChat } = await setup({
      baseURL: (served) => served.replace('http://', 'http://fu:fpw-secret-4242@'),
    });

    const text = await inOwnChat();
    expect(text).toContain('***');
    expect(text).not.toContain('fpw-secret-4242');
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
