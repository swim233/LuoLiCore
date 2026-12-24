import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import type { TelegramSettings } from './config.js';
import type { FakeTelegram } from './fake-api.js';
import type { MenuPluginCommand, MenuTiming } from './menu.js';
import {
  recordingLogger,
  replying,
  startTestTelegram,
  testTelegramSettings,
  testToken,
  waitUntil,
} from './test-kit.js';

// 指令菜单按人显示（ADR-0040）：经过真的适配器和本地假的 Bot API

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** /hello 谁都能用，/restart 仅限 owner */
const hello = { name: 'hello', description: '打个招呼', ownerOnly: false };
const restart = { name: 'restart', description: '重新启动', ownerOnly: true };

/** 白名单里两个群、owner 是 11，也在私聊白名单里；别的设置照 testTelegramSettings。各个等待时间调小 */
async function start({
  settings: overrides = {},
  plugins = [hello, restart],
  timing = {},
  backlog,
}: {
  settings?: Partial<TelegramSettings>;
  plugins?: MenuPluginCommand[];
  timing?: Partial<MenuTiming>;
  backlog?: (api: FakeTelegram) => void;
} = {}) {
  const { logger, entries } = recordingLogger();
  const settings = testTelegramSettings({
    chats: new Set(['-1001', '-1002']),
    users: new Set(['11']),
    usage: false,
    ...overrides,
  });
  const state = { plugins };
  const listeners = new Set<() => void>();
  const { api, app, stop, close } = await startTestTelegram(replying('收到'), {
    settings,
    logger,
    backlog,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    commands: {
      has: () => false,
      list: () => state.plugins,
      run: async () => ({ ok: true }),
    },
    menuTiming: { delayMs: 20, retryMs: 10, ...timing },
  });
  running.push(close);
  const calls = () =>
    api.calls.filter(({ method }) => method === 'setMyCommands' || method === 'deleteMyCommands');
  let taken = 0;
  return {
    api,
    app,
    entries,
    settings,
    stop,
    calls,
    /** 上次取以后发的请求：登记还是撤掉、给谁、有哪几条指令 */
    sent: () => {
      const fresh = calls().slice(taken);
      taken += fresh.length;
      return fresh.map(({ method, body }) => {
        const { scope, commands } = body as {
          scope: Record<string, unknown>;
          commands?: Array<{ command: string }>;
        };
        return [
          method === 'setMyCommands' ? '登记' : '撤掉',
          Object.values(scope).join(' '),
          ...(commands ? [commands.map(({ command }) => command).join(' ')] : []),
        ].join(' | ');
      });
    },
    /** 改设置，等这次变化引起的登记做完 */
    async change(values: Partial<TelegramSettings>) {
      Object.assign(settings, values);
      for (const listener of listeners) listener();
      await sleep(60);
      await app.menuSettled();
    },
    /** 只改设置，不等 */
    changeNow(values: Partial<TelegramSettings>) {
      Object.assign(settings, values);
      for (const listener of listeners) listener();
    },
    /** 插件的指令换成这些，等登记做完 */
    async changePlugins(next: MenuPluginCommand[]) {
      state.plugins = next;
      app.commandsChanged();
      await sleep(60);
      await app.menuSettled();
    },
    logs: (msg: string) => entries.filter((entry) => entry.msg === msg).map(({ fields }) => fields),
  };
}

const members = 'usage hello';
const privates = 'compact clear dismiss usage hello';
const everything = 'compact clear dismiss usage hello restart';

describe('谁看到什么', () => {
  it('群里的成员、能私聊的人、每个群里的 owner、和她私聊的 owner 各一份；内置的在前，说明压成一行、最多 256 个字，一份最多 100 条', async () => {
    const compact = { command: 'compact', description: '压缩上下文：之前的对话并成摘要' };
    const clear = { command: 'clear', description: '清空上下文：忘掉之前的对话，不能撤销' };
    const dismiss = {
      command: 'dismiss',
      description: '移除消息：将被回复的消息移出上下文，不能撤销',
    };
    const usage = { command: 'usage', description: '查看上下文的占用情况' };
    const weather = { name: 'weather', description: '查天气\n（和风天气）', ownerOnly: false };
    const long = { name: 'long', description: '长'.repeat(300), ownerOnly: true };
    const { app, calls, logs, changePlugins } = await start({ plugins: [weather, long] });
    await app.commandsRegistered;

    const open = { command: 'weather', description: '查天气 （和风天气）' };
    const all = [
      compact,
      clear,
      dismiss,
      usage,
      open,
      { command: 'long', description: '长'.repeat(256) },
    ];
    expect(calls()).toEqual(
      [
        { commands: [usage, open], scope: { type: 'default' } },
        { commands: [compact, clear, dismiss, usage, open], scope: { type: 'all_private_chats' } },
        { commands: all, scope: { type: 'chat_member', chat_id: -1001, user_id: 11 } },
        { commands: all, scope: { type: 'chat_member', chat_id: -1002, user_id: 11 } },
        { commands: all, scope: { type: 'chat', chat_id: 11 } },
      ].map((body) => ({ method: 'setMyCommands', token: testToken, body })),
    );
    expect(logs('telegram.commands_registered')).toEqual([{ menus: 5 }]);

    await changePlugins(Array.from({ length: 120 }, (_, i) => ({ ...hello, name: `hello${i}` })));
    expect(
      calls()
        .slice(5)
        .map(({ body }) => (body as { commands: unknown[] }).commands.length),
    ).toEqual(Array(5).fill(100));
  });

  it('没有填写 owner 时只有前两份；owner 不在私聊白名单里时没有私聊的那一份', async () => {
    const without = await start({ settings: { owner: undefined } });
    await without.app.commandsRegistered;
    expect(without.sent()).toEqual([
      `登记 | default | ${members}`,
      `登记 | all_private_chats | ${privates}`,
    ]);

    const outside = await start({ settings: { users: new Set(['22']) } });
    await outside.app.commandsRegistered;
    expect(outside.sent().slice(2)).toEqual([
      `登记 | chat_member -1001 11 | ${everything}`,
      `登记 | chat_member -1002 11 | ${everything}`,
    ]);
  });
});

describe('变了才重新登记，只动变了的那几份', () => {
  it('换 owner 先撤旧的、再登记新的；清空 owner、移出和加进群、移出私聊白名单只动该动的；改别的设置什么都不发', async () => {
    const { app, sent, change, logs } = await start();
    await app.commandsRegistered;
    sent();

    await change({ owner: '22' });
    expect(sent()).toEqual([
      '撤掉 | chat_member -1001 11',
      '撤掉 | chat_member -1002 11',
      '撤掉 | chat 11',
      `登记 | chat_member -1001 22 | ${everything}`,
      `登记 | chat_member -1002 22 | ${everything}`,
    ]);
    await change({ users: new Set(['11', '22']) });
    expect(sent()).toEqual([`登记 | chat 22 | ${everything}`]);
    await change({ chats: new Set(['-1002', '-1003']) });
    expect(sent()).toEqual([
      '撤掉 | chat_member -1001 22',
      `登记 | chat_member -1003 22 | ${everything}`,
    ]);
    await change({ users: new Set(['11']) });
    expect(sent()).toEqual(['撤掉 | chat 22']);
    await change({ rich: false, wakeWords: ['小璃'] });
    expect(sent()).toEqual([]);
    await change({ owner: undefined });
    expect(sent()).toEqual(['撤掉 | chat_member -1002 22', '撤掉 | chat_member -1003 22']);

    expect(logs('telegram.commands_registered')).toEqual([
      { menus: 5 },
      { menus: 2, removed: 3 },
      { menus: 1 },
      { menus: 1, removed: 1 },
      { menus: 0, removed: 1 },
      { menus: 0, removed: 2 },
    ]);
  });

  it('插件的指令变了，一会儿没再变才登记一次；仅限 owner 的只动 owner 的几份；没变时不发', async () => {
    const { app, sent, changePlugins, calls } = await start({
      plugins: [hello],
      settings: { chats: new Set(['-1001']) },
    });
    await app.commandsRegistered;
    sent();

    app.commandsChanged();
    await sleep(5);
    await changePlugins([hello, restart]);
    expect(sent()).toEqual([
      `登记 | chat_member -1001 11 | ${everything}`,
      `登记 | chat 11 | ${everything}`,
    ]);
    await changePlugins([restart]);
    expect(sent()).toEqual([
      '登记 | default | usage',
      '登记 | all_private_chats | compact clear dismiss usage',
      '登记 | chat_member -1001 11 | compact clear dismiss usage restart',
      '登记 | chat 11 | compact clear dismiss usage restart',
    ]);
    const count = calls().length;
    await changePlugins([restart]);
    expect(calls()).toHaveLength(count);
  });

  it('一份一份排着发；前一轮还没做完时又变了几次，做完以后只照最新的再来一轮', async () => {
    let release!: () => void;
    const { app, sent, calls, changeNow } = await start({
      settings: { chats: new Set(['-1001']), users: new Set() },
      backlog: (api) => (release = api.holdSetCommands()),
    });
    await waitUntil(() => calls().length === 1);
    changeNow({ owner: '22' });
    await sleep(40);
    changeNow({ owner: '33' });
    await sleep(40);
    // 第一份还没回应：后面的都没发
    expect(sent()).toEqual([`登记 | default | ${members}`]);

    release();
    await app.menuSettled();
    // 启动时的那一轮已经算好了要登记哪几份，照样做完
    expect(sent()).toEqual([
      `登记 | all_private_chats | ${privates}`,
      `登记 | chat_member -1001 11 | ${everything}`,
      '撤掉 | chat_member -1001 11',
      `登记 | chat_member -1001 33 | ${everything}`,
    ]);
  });
});

describe('失败', () => {
  const badRequest = { status: 400, description: 'Bad Request: chat not found' };
  const serverError = { status: 500, description: 'Internal Server Error' };
  const limited = (retryAfter: number) => ({
    status: 429,
    description: 'Too Many Requests',
    retryAfter,
  });

  it('token 不对：不拖住启动，照常回复，每份一行日志、没有 token，不重试', async () => {
    const unauthorized = { status: 401, description: 'Unauthorized' };
    const { api, app, sent, entries, logs } = await start({
      settings: { owner: undefined },
      backlog: (api) => {
        api.failMenus('default', unauthorized);
        api.failMenus('all_private_chats', unauthorized);
      },
    });
    await app.commandsRegistered;

    expect(sent()).toHaveLength(2);
    expect(logs('telegram.commands_failed')).toEqual([
      { method: 'setMyCommands', error: 'Unauthorized', scope: 'default' },
      { method: 'setMyCommands', error: 'Unauthorized', scope: 'all_private_chats' },
    ]);
    expect(logs('telegram.commands_registered')).toEqual([]);
    expect(JSON.stringify(entries)).not.toContain(testToken);
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await waitUntil(() => api.delivered.length === 1);
  });

  it('Telegram 还没回应登记时，启动已经完成、照常回复', async () => {
    let release!: () => void;
    const { api, app, logs } = await start({
      backlog: (api) => (release = api.holdSetCommands()),
    });

    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await waitUntil(() => api.delivered.length === 1);
    expect(logs('telegram.commands_registered')).toEqual([]);

    release();
    await app.commandsRegistered;
    expect(logs('telegram.commands_registered')).toEqual([{ menus: 5 }]);
  });

  it('被拒绝的一份不重试、不影响别的；改别的设置时不再试，owner、白名单变了时再试；从没登记成的不用撤，撤掉时被拒绝的不再撤', async () => {
    const { api, app, sent, change, logs } = await start({
      settings: { users: new Set() },
      backlog: (api) => api.failMenus('chat_member', badRequest, badRequest),
    });
    await app.commandsRegistered;
    expect(sent()).toHaveLength(4);
    expect(logs('telegram.commands_failed')).toEqual(
      ['-1001', '-1002'].map((chatId) => ({
        method: 'setMyCommands',
        error: badRequest.description,
        scope: 'chat_member',
        chatId,
      })),
    );
    expect(logs('telegram.commands_registered')).toEqual([{ menus: 2 }]);

    await change({ rich: false });
    expect(sent()).toEqual([]);
    await change({ chats: new Set(['-1002']) });
    expect(sent()).toEqual([`登记 | chat_member -1002 11 | ${everything}`]);

    api.failMenus('chat_member', badRequest);
    await change({ chats: new Set() });
    expect(sent()).toEqual(['撤掉 | chat_member -1002 11']);
    expect(logs('telegram.commands_failed').slice(2)).toEqual([
      {
        method: 'deleteMyCommands',
        error: badRequest.description,
        scope: 'chat_member',
        chatId: '-1002',
      },
    ]);
    await change({ users: new Set(['22']) });
    expect(sent()).toEqual([]);
  });

  it('撤掉时 5xx、429，重试完仍没成：下次变化时再撤；这时又要用了就重新登记，不当作还在', async () => {
    const { api, app, sent, change } = await start();
    await app.commandsRegistered;
    sent();

    for (const failure of [serverError, limited(0.01)]) {
      api.failMenus('chat_member', failure, failure, failure);
      await change({ chats: new Set(['-1002']) });
      expect(sent()).toEqual(Array(3).fill('撤掉 | chat_member -1001 11'));
      await change({ chats: new Set(['-1001', '-1002']) });
      expect(sent()).toEqual([`登记 | chat_member -1001 11 | ${everything}`]);

      api.failMenus('chat_member', failure, failure, failure);
      await change({ chats: new Set(['-1002']) });
      sent();
      await change({ chats: new Set(['-1002', '-1003']) });
      expect(sent()).toEqual([
        '撤掉 | chat_member -1001 11',
        `登记 | chat_member -1003 11 | ${everything}`,
      ]);
      await change({ chats: new Set(['-1001', '-1002']) });
      sent();
    }
  });

  it('5xx 等一会儿再试，最多重试 2 次，都没成才记一行；那边可能其实登记上了，不要了的时候照样撤', async () => {
    const { app, sent, change, logs } = await start({
      settings: { chats: new Set(['-1001']) },
      backlog: (api) => {
        api.failMenus('default', serverError, serverError);
        api.failMenus('chat_member', serverError, serverError, serverError);
      },
    });
    await app.commandsRegistered;

    expect(sent()).toEqual([
      ...Array(3).fill(`登记 | default | ${members}`),
      `登记 | all_private_chats | ${privates}`,
      ...Array(3).fill(`登记 | chat_member -1001 11 | ${everything}`),
      `登记 | chat 11 | ${everything}`,
    ]);
    expect(logs('telegram.commands_failed')).toEqual([
      {
        method: 'setMyCommands',
        error: expect.any(String),
        scope: 'chat_member',
        chatId: '-1001',
      },
    ]);
    expect(logs('telegram.commands_registered')).toEqual([{ menus: 3 }]);

    await change({ chats: new Set() });
    expect(sent()).toEqual(['撤掉 | chat_member -1001 11']);
  });

  it('429 照 Telegram 给的时间等，排在后面的跟着等；给得太久时最多等到上限', async () => {
    const startedAt = Date.now();
    const waits = await start({
      settings: { owner: undefined },
      backlog: (api) => api.failMenus('default', limited(0.3)),
    });
    await waits.app.commandsRegistered;
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(300);
    expect(waits.sent()).toEqual([
      `登记 | default | ${members}`,
      `登记 | default | ${members}`,
      `登记 | all_private_chats | ${privates}`,
    ]);
    expect(waits.logs('telegram.commands_failed')).toEqual([]);

    const capped = await start({
      settings: { owner: undefined },
      timing: { maxWaitMs: 30 },
      backlog: (api) => api.failMenus('default', limited(600)),
    });
    await capped.app.commandsRegistered;
    expect(capped.logs('telegram.commands_registered')).toEqual([{ menus: 2 }]);
  });
});

describe('停下', () => {
  it('正在等重试、正在等回应的都立即放弃，不拖住停下，后面的不再发，不记失败', async () => {
    const waiting = await start({
      backlog: (api) =>
        api.failMenus('default', {
          status: 429,
          description: 'Too Many Requests',
          retryAfter: 30,
        }),
    });
    const unanswered = await start({ backlog: (api) => void api.holdSetCommands() });

    for (const { stop, calls, logs, app } of [waiting, unanswered]) {
      await waitUntil(() => calls().length === 1);
      await sleep(50);
      const startedAt = Date.now();
      await stop();
      expect(Date.now() - startedAt).toBeLessThan(3000);
      app.commandsChanged();
      await sleep(60);
      expect(calls()).toHaveLength(1);
      expect(logs('telegram.commands_failed')).toEqual([]);
    }
  });
});
