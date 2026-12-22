import type { MockLanguageModelV4 } from 'ai/test';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, type Storage } from '../core/index.js';
import type { TelegramPluginCommands } from './bot.js';
import type { FakeTelegram } from './fake-api.js';
import {
  historyOf,
  recordingLogger,
  replying,
  startTestTelegram,
  testTelegramSettings,
  waitUntil,
  type LogEntry,
} from './test-kit.js';

// Telegram 里插件的指令（ADR-0030）：经过真的适配器和本地假的 Bot API；插件的指令换成测试里给的

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const otherGroup: TelegramChat = { id: -1002, type: 'supergroup', title: '别的群' };
// alice 是 owner（见 testTelegramSettings）
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const builtinMenu = [
  { command: 'compact', description: '压缩上下文：之前的对话并成摘要' },
  { command: 'clear', description: '清空上下文：忘掉之前的对话，不能撤销' },
  { command: 'usage', description: '查看上下文的占用情况' },
];

type Run = Parameters<TelegramPluginCommands['run']>[1] & { name: string };

/**
 * 测试里的插件指令：/hello 回它拿到的参数；/quiet 不回；/boom 失败；/slow 到时；/admin 仅限 owner；/hold 等到被
 * 中止（中止了不回）。
 * list 是指令菜单里的（测试能改）
 */
function fakeCommands() {
  const runs: Run[] = [];
  const holds: Array<() => void> = [];
  const state = {
    list: [{ name: 'hello', description: '打个招呼' }] as Array<{
      name: string;
      description: string;
    }>,
  };
  const commands: TelegramPluginCommands & { list(): typeof state.list } = {
    has: (name) => ['hello', 'quiet', 'boom', 'slow', 'admin', 'hold'].includes(name),
    list: () => state.list,
    async run(name, request) {
      runs.push({ name, ...request });
      if (name === 'hello') return { ok: true, text: `你好，**${request.args || '大家'}**` };
      if (name === 'quiet') return { ok: true };
      if (name === 'boom') return { ok: false, error: '指令执行失败' };
      if (name === 'slow') return { ok: false, error: '指令执行超时', timedOut: true };
      if (name === 'admin') {
        return request.isOwner
          ? { ok: true, text: '办好了' }
          : { ok: false, error: '（没有权限）', denied: true };
      }
      await new Promise<void>((resolve) => {
        holds.push(resolve);
        request.signal?.addEventListener('abort', () => resolve());
      });
      return request.signal?.aborted
        ? { ok: false, error: '指令执行失败', aborted: true }
        : { ok: true, text: '等到了' };
    },
  };
  return { commands, runs, holds, state };
}

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

async function start({
  model = replying('收到'),
  rich = true,
  storage = createMemoryStorage(),
}: { model?: MockLanguageModelV4; rich?: boolean; storage?: Storage } = {}) {
  const { logger, entries } = recordingLogger();
  const settings = testTelegramSettings({
    chats: new Set([String(group.id)]),
    users: new Set([String(alice.id), String(bob.id)]),
    rich,
    usage: false,
  });
  const fake = fakeCommands();
  const { api, app, stop, close } = await startTestTelegram(model, {
    settings,
    logger,
    storage,
    commands: fake.commands,
    menuDelay: 50,
  });
  running.push(close);
  return { api, app, storage, entries, settings, stop, model, ...fake };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 群里看到的：哪一种、文字、引用了哪条 */
const shown = (api: FakeTelegram) =>
  api.delivered.map(({ kind, text, replyTo }) => ({ kind, text, replyTo }));

/** 带 bot_command 实体的消息，和 Telegram 客户端发出的一样 */
const command = (chat: TelegramChat, text: string, from = alice) => ({
  chat,
  from,
  text,
  entities: [{ type: 'bot_command', offset: 0, length: text.split(/\s/)[0]!.length }],
});

const pluginLogs = (entries: LogEntry[]) =>
  entries.filter((entry) => entry.msg === 'telegram.plugin_command').map((entry) => entry.fields);

describe('认插件的指令、执行、回一句', () => {
  it('认得的：不记录、不触发，马上执行，引用指令回一句（排版同她的回复）；不认得的、带了参数的内置指令照普通消息', async () => {
    const { api, app, storage, runs, model } = await start();

    const [plain] = api.push({ chat: group, from: alice, text: '/hello' });
    await waitUntil(() => api.delivered.length === 1);
    const [withArgs] = api.push(command(group, '/HELLO@nori_test_bot 世界'));
    await waitUntil(() => api.delivered.length === 2);
    api.push(
      { chat: group, from: alice, text: '/hello@other_bot' },
      { chat: group, from: alice, text: '/nosuch 你好' },
      command(group, '/clear 现在'),
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 3);
    await app.bot.idle();
    await sleep(50);

    expect(shown(api)).toEqual([
      { kind: 'rich', text: '你好，大家', replyTo: plain },
      { kind: 'rich', text: '你好，世界', replyTo: withArgs },
    ]);
    // 粗体照她的回复排成富文本
    expect(api.delivered[0]!.rich).toEqual({
      blocks: [{ type: 'paragraph', text: ['你好，', { type: 'bold', text: '大家' }] }],
    });
    expect(runs.map(({ name, args, platform, author }) => [name, args, platform, author])).toEqual([
      ['hello', '', 'telegram', 'Alice'],
      ['hello', '世界', 'telegram', 'Alice'],
    ]);
    // 认得的不进历史；别的照普通消息记录，没有唤醒词，不回复
    expect((await historyOf(storage, group.id)).map((message) => message.text)).toEqual([
      '/hello@other_bot',
      '/nosuch 你好',
      '/clear 现在',
    ]);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('富文本关着：回的文字是普通消息（原文）；不回的不发；出错、到时回固定的一句；日志记结果和用时，不记参数和回的字', async () => {
    const { api, app, entries } = await start({ rich: false });

    const ids = api.push(
      command(group, '/hello 秘密的参数'),
      command(group, '/quiet'),
      command(group, '/boom'),
      command(group, '/slow'),
    );
    await waitUntil(() => api.delivered.length === 3);
    await app.bot.idle();
    await sleep(50);

    expect(shown(api).sort((a, b) => a.replyTo! - b.replyTo!)).toEqual([
      { kind: 'plain', text: '你好，**秘密的参数**', replyTo: ids[0] },
      { kind: 'plain', text: '指令执行失败', replyTo: ids[2] },
      { kind: 'plain', text: '指令执行超时', replyTo: ids[3] },
    ]);
    const logs = pluginLogs(entries);
    expect(logs.map(({ command, result }) => [command, result]).sort()).toEqual(
      [
        ['hello', 'done'],
        ['quiet', 'done'],
        ['boom', 'failed'],
        ['slow', 'timeout'],
      ].sort(),
    );
    expect(logs[0]).toMatchObject({ chatId: String(group.id), byId: String(alice.id) });
    expect(typeof logs[0]!.ranMs).toBe('number');
    expect(JSON.stringify(entries)).not.toContain('秘密');
  });

  it('只在白名单里认；这个聊天有会话时带上会话 id', async () => {
    const { api, app, storage, runs } = await start({ model: replying('在呢') });

    api.push({ chat: otherGroup, from: alice, text: '/hello' });
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await waitUntil(() => api.delivered.length === 1);
    api.push({ chat: group, from: alice, text: '/hello' });
    await waitUntil(() => api.delivered.length === 2);
    await app.bot.idle();

    const found = await storage.findConversation('telegram', String(group.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.conversationId).toBe(found!.id);
  });

  it('不排队：她正在回复时来的指令马上执行，先回', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { api, app } = await start({ model: replying({ text: '慢慢回', gate }) });

    const [trigger] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await sleep(150);
    const [hello] = api.push({ chat: group, from: alice, text: '/hello' });
    await waitUntil(() => api.delivered.length === 1);
    release();
    await waitUntil(() => api.delivered.length === 2);
    await app.bot.idle();

    expect(shown(api)).toEqual([
      { kind: 'rich', text: '你好，大家', replyTo: hello },
      { kind: 'rich', text: '慢慢回', replyTo: trigger },
    ]);
  });

  it('告诉指令的表发的人是不是 owner：群里、私聊里一样，以匿名管理员的身份发的不是，没有填写 owner 时谁都不是；没有权限的引用指令回一句普通消息，日志记 denied', async () => {
    const { api, app, runs, entries, settings } = await start();
    const privateChat: TelegramChat = { id: bob.id, type: 'private', first_name: 'Bob' };
    const send = async (message: ReturnType<typeof command> & { sender_chat?: TelegramChat }) => {
      const count = api.delivered.length;
      const [id] = api.push(message);
      await waitUntil(() => api.delivered.length === count + 1);
      return id;
    };

    await send(command(group, '/admin'));
    const inGroup = await send(command(group, '/admin', bob));
    const inPrivate = await send(command(privateChat, '/admin', bob));
    await send({ ...command(group, '/admin'), sender_chat: group });
    settings.owner = undefined;
    await send(command(group, '/admin'));
    await app.bot.idle();

    expect(runs.map(({ isOwner }) => isOwner)).toEqual([true, false, false, false, false]);
    expect(shown(api).slice(0, 3)).toEqual([
      { kind: 'rich', text: '办好了', replyTo: expect.any(Number) },
      { kind: 'plain', text: '（没有权限）', replyTo: inGroup },
      { kind: 'plain', text: '（没有权限）', replyTo: inPrivate },
    ]);
    const logs = pluginLogs(entries);
    expect(logs.map(({ result }) => result)).toEqual(['done', ...Array(4).fill('denied')]);
    expect(logs[1]).toEqual({
      chatId: String(group.id),
      command: 'admin',
      byId: String(bob.id),
      result: 'denied',
    });
  });

  it('过期的不执行；退出时正在执行的中止，不回', async () => {
    const { api, runs, entries, stop } = await start();

    api.push({
      chat: group,
      from: alice,
      text: '/hello',
      date: Math.floor(Date.now() / 1000) - 7200,
    });
    api.push({ chat: group, from: alice, text: '/hold' });
    await waitUntil(() => runs.length === 1);
    await sleep(50);
    await stop();

    expect(runs.map(({ name }) => name)).toEqual(['hold']);
    expect(runs[0]!.signal?.aborted).toBe(true);
    expect(api.delivered).toEqual([]);
    expect(pluginLogs(entries).map(({ command, result }) => [command, result])).toEqual([
      ['hello', 'stale'],
      ['hold', 'aborted'],
    ]);
  });
});

describe('指令菜单', () => {
  it('启动时登记内置的和插件的；插件的指令变了，一会儿没再变就重新登记一次，没变时不登记', async () => {
    const { api, app, state } = await start();
    await app.commandsRegistered;
    const menus = () =>
      api.calls
        .filter((call) => call.method === 'setMyCommands')
        .map((call) => (call.body as { commands: unknown }).commands);
    expect(menus()).toEqual([[...builtinMenu, { command: 'hello', description: '打个招呼' }]]);

    state.list = [
      { name: 'hello', description: '打个招呼' },
      { name: 'weather', description: '查天气\n（和风天气）' },
    ];
    app.commandsChanged();
    await sleep(10);
    app.commandsChanged();
    await sleep(120);
    await app.menuSettled();
    // 没变：不登记
    app.commandsChanged();
    await sleep(120);
    await app.menuSettled();

    expect(menus()).toEqual([
      [...builtinMenu, { command: 'hello', description: '打个招呼' }],
      [
        ...builtinMenu,
        { command: 'hello', description: '打个招呼' },
        { command: 'weather', description: '查天气 （和风天气）' },
      ],
    ]);
  });
});
