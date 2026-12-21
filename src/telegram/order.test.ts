import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, it, type TestContext } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import {
  createConversation,
  createMemoryFileStore,
  createMemoryStorage,
  type Logger,
  type Storage,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { startTelegram } from './app.js';
import type { TelegramSettings } from './config.js';
import { imageBytes, startFakeTelegram, type FakeTelegram } from './fake-api.js';
import type { TelegramRaw } from './message.js';
import { fixedSettings } from '../core/test-kit.js';

/* 等在路上的消息、照先后记录（ADR-0020），经过真的适配器和本地假的 Bot API。Chat SDK 攒相册要 2 秒左右，
   这里的测试各自独立（各开一个假接口），并发着跑 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const privateChat: TelegramChat = { id: alice.id, type: 'private', first_name: 'Alice' };

/** 依次回复这些文字；记下每次请求的时刻 */
function replying(...texts: string[]) {
  const calledAt: number[] = [];
  const model = new MockLanguageModelV4({
    doStream: async () => {
      const text = texts[calledAt.length] ?? '（没有更多脚本）';
      calledAt.push(Date.now());
      const parts: StreamPart[] = [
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
      return { stream: simulateReadableStream({ chunks: parts }) };
    },
  });
  return { model, calledAt };
}

type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

/**
 * 启动一个 Telegram 前端。events 按先后记下：会话里写进了哪条消息（append 正文）、会话关闭（close）、
 * telegram.* 的日志（log 名字）。测试结束时停下、关掉假接口
 */
async function start(
  context: TestContext,
  model: MockLanguageModelV4,
  {
    storage = createMemoryStorage(),
    wait = { idleMs: 200, maxMs: 5000 },
    arrivalLimit,
    backlog,
  }: {
    storage?: Storage;
    wait?: { idleMs: number; maxMs: number };
    /** 在路上的更新最多算多久；默认是正式的 20 秒 */
    arrivalLimit?: number;
    /** 启动前就在假接口里的更新，相当于停机期间积压的 */
    backlog?: (api: FakeTelegram) => void;
  } = {},
) {
  const api = await startFakeTelegram();
  backlog?.(api);
  const entries: LogEntry[] = [];
  const events: Array<{ at: number; what: string }> = [];
  const note = (what: string) => events.push({ at: Date.now(), what });
  const record = (level: string) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
    if (msg.startsWith('telegram.')) note(`log ${msg}`);
  };
  const logger: Logger = { info: record('info'), warn: record('warn'), error: record('error') };
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users: new Set([String(alice.id)]),
    wakeWords: ['nori'],
    errorText: '（出了点问题）',
    staleMs: 60 * 60_000,
    rich: true,
    usage: false,
    waitMs: wait.idleMs,
    maxWaitMs: wait.maxMs,
  };
  const fileStore = createMemoryFileStore();
  const app = await startTelegram({
    config: { token, apiUrl: api.url, settings: () => settings },
    open: async (conversationId, { checkIdleOnCreate }) => {
      const conversation = createConversation({
        settings: fixedSettings({ model, maxRetries: 0 }),
        prompts: testPrompts('你是测试助手'),
        store: await storage.openConversation(conversationId),
        fileStore,
        logger,
        conversationId,
        checkIdleOnCreate,
      });
      return {
        ...conversation,
        append: async (input) => {
          const message = await conversation.append(input);
          note(`append ${input.text}`);
          return message;
        },
        close: async () => {
          note('close');
          await conversation.close();
        },
      };
    },
    storage,
    logger,
    pollTimeoutSeconds: 1,
    arrivalLimit,
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await app.stop();
  };
  context.onTestFinished(async () => {
    // 先放行还卡着的下载：轮询正等着它（处理相册时轮询等着），不放行就停不下来
    api.releaseFiles();
    await stop();
    await api.close();
  });
  return { api, app, storage, entries, events, stop };
}

/** 相册的一条：带一张图（登记成可下载的文件） */
function albumItem(
  api: FakeTelegram,
  {
    chat = privateChat,
    from = alice,
    group: mediaGroup = 'album',
    fileId,
    caption,
    delayMs = 0,
  }: {
    chat?: TelegramChat;
    from?: TelegramUser;
    group?: string;
    fileId: string;
    caption?: string;
    delayMs?: number;
  },
): Omit<TelegramRaw, 'message_id' | 'date'> {
  api.addFile(fileId, imageBytes('image/jpeg', fileId), { delayMs });
  return {
    chat,
    from,
    media_group_id: mediaGroup,
    photo: [{ file_id: fileId, width: 8, height: 8 }],
    ...(caption === undefined ? {} : { caption }),
  };
}

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 会话里的消息：谁说的、正文 */
async function historyOf(storage: Storage, chatId: number) {
  const info = await storage.findConversation('telegram', String(chatId));
  if (!info) return [];
  const store = await storage.openConversation(info.id);
  return (await store.list()).map((message) => ({
    role: message.role,
    text: message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
  }));
}

const texts = async (storage: Storage, chatId: number) =>
  (await historyOf(storage, chatId)).map((message) => message.text);

/** 某个时刻（events 里第一条以 what 开头的） */
const when = (events: Array<{ at: number; what: string }>, what: string) =>
  events.find((event) => event.what.startsWith(what))?.at;

const logged = (entries: LogEntry[], msg: string) => entries.filter((e) => e.msg === msg);

describe.concurrent('转发的相册和评论：只回复一次，照先后记录', () => {
  it('私聊：相册（下载慢于等待合并）在前、评论在后：只回复一次；历史是相册、评论、回复；回复引用评论', async (context) => {
    const { expect } = context;
    const { model } = replying('看到了', '不该出现');
    const { api, app, storage } = await start(context, model);

    const [, , comment] = api.push(
      albumItem(api, { fileId: 'a1', caption: '转发的相册', delayMs: 500 }),
      albumItem(api, { fileId: 'a2', delayMs: 500 }),
      { chat: privateChat, from: alice, text: '你看看这个' },
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await historyOf(storage, alice.id)).toEqual([
      { role: 'user', text: '转发的相册' },
      { role: 'user', text: '你看看这个' },
      { role: 'assistant', text: '看到了' },
    ]);
    expect(api.delivered[0]?.replyTo).toBe(comment);
  });

  it('私聊：评论在前、相册在后：只回复一次；历史是评论、相册、回复；记 telegram.round_held（arrived）', async (context) => {
    const { expect } = context;
    const { model } = replying('看到了', '不该出现');
    const { api, app, storage, entries } = await start(context, model);

    const [comment] = api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      albumItem(api, { fileId: 'b1', caption: '转发的相册' }),
      albumItem(api, { fileId: 'b2' }),
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '转发的相册', '看到了']);
    // 最后一条触发是相册（私聊里每条都触发），回复引用它的第一条
    expect(api.delivered[0]?.replyTo).toBe(comment! + 1);
    expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual(['arrived']);
  });

  it('同上，相册处理完时已经超过最长等待：仍然只回复一次，相册一记完马上开始回复', async (context) => {
    const { expect } = context;
    const { model, calledAt } = replying('看到了', '不该出现');
    const { api, app, storage, events } = await start(context, model, {
      wait: { idleMs: 400, maxMs: 600 },
    });

    api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      albumItem(api, { fileId: 'c1', caption: '转发的相册' }),
      albumItem(api, { fileId: 'c2' }),
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '转发的相册', '看到了']);
    // 不再等一次等待合并（400 毫秒）
    expect(calledAt[0]! - when(events, 'append 转发的相册')!).toBeLessThan(300);
  });

  it('带图的单条消息（下载慢于等待合并）在前、评论在后：只回复一次，历史的先后和消息 id 一致', async (context) => {
    const { expect } = context;
    const { model } = replying('看到了', '不该出现');
    const { api, app, storage } = await start(context, model);
    api.addFile('p1', imageBytes('image/jpeg', 'p1'), { delayMs: 500 });

    api.push(
      {
        chat: privateChat,
        from: alice,
        photo: [{ file_id: 'p1', width: 8, height: 8 }],
        caption: '一张图',
      },
      { chat: privateChat, from: alice, text: '你看看这个' },
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['一张图', '你看看这个', '看到了']);
  });

  it('评论在前、带图的单条消息（下载慢于等待合并）在后：只回复一次，历史的先后和消息 id 一致', async (context) => {
    const { expect } = context;
    const { model } = replying('看到了', '不该出现');
    const { api, app, storage } = await start(context, model);
    api.addFile('p2', imageBytes('image/jpeg', 'p2'), { delayMs: 500 });

    api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      {
        chat: privateChat,
        from: alice,
        photo: [{ file_id: 'p2', width: 8, height: 8 }],
        caption: '一张图',
      },
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '一张图', '看到了']);
  });
});

describe.concurrent('群里：只等触发者自己的，照先后记录', () => {
  it('甲触发，等待期间乙发了相册：不等乙的，到时间就回复；乙的相册记在回复后面，不引起第二次回复', async (context) => {
    const { expect } = context;
    const { model, calledAt } = replying('好', '不该出现');
    const { api, app, storage, entries } = await start(context, model);

    api.push({ chat: group, from: alice, text: '@nori_test_bot 在吗' });
    const pushedAt = Date.now();
    api.push(
      albumItem(api, { chat: group, from: bob, fileId: 'd1', caption: '乙的相册', delayMs: 300 }),
      albumItem(api, { chat: group, from: bob, fileId: 'd2', delayMs: 300 }),
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 3);
    await app.bot.idle();
    await sleep(300);

    expect(calledAt).toHaveLength(1);
    expect(calledAt[0]! - pushedAt).toBeLessThan(1000);
    expect(await texts(storage, group.id)).toEqual(['@nori_test_bot 在吗', '好', '乙的相册']);
    expect(logged(entries, 'telegram.round_held')).toEqual([]);
  });

  it('甲的相册在路上（不触发），乙随后发了触发的消息：乙的消息等相册记完才记录、才触发；历史是相册、乙的消息、回复', async (context) => {
    const { expect } = context;
    const { model } = replying('好', '不该出现');
    const { api, app, storage, events } = await start(context, model);

    const [first, , question] = api.push(
      albumItem(api, { chat: group, fileId: 'e1', caption: '甲的相册' }),
      albumItem(api, { chat: group, fileId: 'e2' }),
      { chat: group, from: bob, text: '@nori_test_bot 这是哪里' },
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, group.id)).toEqual(['甲的相册', '@nori_test_bot 这是哪里', '好']);
    expect(api.delivered[0]?.replyTo).toBe(question);
    expect(first).toBeLessThan(question!);
    // 模型看到了相册
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('甲的相册');
    expect(when(events, 'append 甲的相册')!).toBeLessThanOrEqual(
      when(events, 'append @nori_test_bot')!,
    );
  });

  it('相册后面紧跟 /clear：指令在相册记完以后才执行；紧跟对更早一条消息的编辑：编辑在相册之后处理', async (context) => {
    const { expect } = context;
    const { model } = replying('不该出现');
    const { api, storage, events, entries } = await start(context, model);
    const [earlier] = api.push({ chat: group, from: bob, text: '原来的话' });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);

    api.push(
      albumItem(api, { chat: group, group: 'g1', fileId: 'f1', caption: '第一组' }),
      albumItem(api, { chat: group, group: 'g1', fileId: 'f2' }),
    );
    api.pushEdit({ chat: group, from: bob, message_id: earlier!, text: '改过的话' });
    api.push({
      chat: group,
      from: alice,
      text: '/clear',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    });
    await waitUntil(() => logged(entries, 'telegram.command').length === 1);

    const order = events
      .map((event) => event.what)
      .filter((what) =>
        ['append 第一组', 'log telegram.edited', 'log telegram.command'].includes(what),
      );
    expect(order).toEqual(['append 第一组', 'log telegram.edited', 'log telegram.command']);
    expect(logged(entries, 'telegram.command')[0]?.fields.result).toBe('cleared');
    expect(await texts(storage, group.id)).toEqual(['改过的话', '第一组']);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('前面一条带图的单条消息还在下载，后面来了相册：相册记在那条消息后面', async (context) => {
    const { expect } = context;
    const { model } = replying('不该出现');
    const { api, storage } = await start(context, model);
    api.addFile('slow', imageBytes('image/jpeg', 'slow'), { delayMs: 2500 });

    api.push(
      {
        chat: group,
        from: alice,
        photo: [{ file_id: 'slow', width: 8, height: 8 }],
        caption: '单张',
      },
      albumItem(api, { chat: group, fileId: 'h1', caption: '相册' }),
      albumItem(api, { chat: group, fileId: 'h2' }),
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 2);

    expect(await texts(storage, group.id)).toEqual(['单张', '相册']);
  });

  it('相册甲、一张慢的单张图（排在甲后面，在后台处理）、相册乙：乙等单张图记完才记，历史是甲、单张、乙', async (context) => {
    // 单张图排在攒着的甲后面，交给后台处理，轮询不等它；乙要靠「排在先到、还没处理完的更新后面」等它
    const { expect } = context;
    const { model } = replying('不该出现');
    const { api, storage } = await start(context, model);
    api.addFile('slow-single', imageBytes('image/jpeg', 'slow-single'), { delayMs: 1500 });

    api.push(
      albumItem(api, { chat: group, group: 'ga', fileId: 'ga1', caption: '相册甲' }),
      albumItem(api, { chat: group, group: 'ga', fileId: 'ga2' }),
      {
        chat: group,
        from: alice,
        photo: [{ file_id: 'slow-single', width: 8, height: 8 }],
        caption: '单张',
      },
      albumItem(api, { chat: group, group: 'gb', fileId: 'gb1', caption: '相册乙' }),
      albumItem(api, { chat: group, group: 'gb', fileId: 'gb2' }),
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 3);

    expect(await texts(storage, group.id)).toEqual(['相册甲', '单张', '相册乙']);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('频道转进讨论群的帖子触发、同一个频道随后一张慢的图：认得出是同一个发言人，等图记完才回复，只回复一次', async (context) => {
    // 两条的 from 都是 Telegram 给的假用户，发言人是 sender_chat 的频道：在路上的账和触发者要用同一个 id
    const { expect } = context;
    const { model } = replying('看到了', '不该出现');
    const { api, app, storage, entries } = await start(context, model);
    const telegram: TelegramUser = { id: 777000, is_bot: false, first_name: 'Telegram' };
    const channel: TelegramChat = { id: -100200, type: 'channel', title: '洛璃频道' };
    api.addFile('channel-photo', imageBytes('image/jpeg', 'channel-photo'), { delayMs: 600 });

    api.push(
      { chat: group, from: telegram, sender_chat: channel, text: 'nori 新帖子' },
      {
        chat: group,
        from: telegram,
        sender_chat: channel,
        photo: [{ file_id: 'channel-photo', width: 8, height: 8 }],
        caption: '配图',
      },
    );
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, group.id)).toEqual(['nori 新帖子', '配图', '看到了']);
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain(
      '<message from=\\"洛璃频道\\" uid=\\"-100200\\"',
    );
    expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual(['arrived']);
  });

  it('纯文字不受影响：别的聊天里有相册在路上时，私聊的回复照样在等待合并到时间就开始', async (context) => {
    const { expect } = context;
    const { model, calledAt } = replying('好', '不该出现');
    const { api, app, storage, entries } = await start(context, model);

    api.push(
      albumItem(api, { chat: group, fileId: 'i1', caption: '群里的相册', delayMs: 300 }),
      albumItem(api, { chat: group, fileId: 'i2', delayMs: 300 }),
      { chat: privateChat, from: alice, text: '在吗' },
    );
    const pushedAt = Date.now();
    await waitUntil(() => api.delivered.length === 1);

    // 等待合并是 200 毫秒
    expect(calledAt[0]! - pushedAt).toBeGreaterThanOrEqual(190);
    expect(calledAt[0]! - pushedAt).toBeLessThan(800);
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);
    await app.bot.idle();
    expect(logged(entries, 'telegram.round_held')).toEqual([]);
  });
});

describe.concurrent('上限', () => {
  it('触发者的相册一直下载不完：这一轮在上限到时开始回复，记 telegram.round_held（limit）；之后相册记进去时照现在的规矩再回复', async (context) => {
    const { expect } = context;
    const { model, calledAt } = replying('先回评论', '再回相册', '不该出现');
    const { api, app, storage, entries } = await start(context, model, {
      wait: { idleMs: 100, maxMs: 5000 },
      arrivalLimit: 3000,
    });
    const release = api.holdFile('j1');

    api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      albumItem(api, { fileId: 'j1', caption: '下载不完的相册' }),
      albumItem(api, { fileId: 'j2' }),
    );
    const pushedAt = Date.now();
    await waitUntil(() => api.delivered.length === 1, 10_000);

    expect(calledAt[0]! - pushedAt).toBeGreaterThanOrEqual(2900);
    expect(logged(entries, 'telegram.round_held')).toEqual([
      {
        level: 'info',
        msg: 'telegram.round_held',
        fields: { conversationId: expect.any(String), heldMs: expect.any(Number), result: 'limit' },
      },
    ]);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '先回评论']);

    release();
    await waitUntil(() => api.delivered.length === 2, 10_000);
    await app.bot.idle();
    expect(await texts(storage, alice.id)).toEqual([
      '你看看这个',
      '先回评论',
      '下载不完的相册',
      '再回相册',
    ]);
    expect(app.adapter.arrivals.size).toBe(0);
  }, 20_000);

  it('只到了一部分、一直处理不完的相册：同一个聊天后到的消息在上限到时照常记录、触发，记 telegram.order_timeout；账里不留下它', async (context) => {
    const { expect } = context;
    const { model, calledAt } = replying('好', '不该出现');
    const { api, app, storage, entries } = await start(context, model, {
      wait: { idleMs: 100, maxMs: 5000 },
      arrivalLimit: 3000,
    });
    const release = api.holdFile('k1');

    const [, question] = api.push(
      albumItem(api, { chat: group, fileId: 'k1', caption: '半个相册' }),
      {
        chat: group,
        from: bob,
        text: '@nori_test_bot 在吗',
      },
    );
    const pushedAt = Date.now();
    await waitUntil(() => api.delivered.length === 1, 10_000);

    expect(calledAt[0]! - pushedAt).toBeGreaterThanOrEqual(2900);
    expect(api.delivered[0]?.replyTo).toBe(question);
    expect(await texts(storage, group.id)).toEqual(['@nori_test_bot 在吗', '好']);
    expect(logged(entries, 'telegram.order_timeout')).toEqual([
      {
        level: 'warn',
        msg: 'telegram.order_timeout',
        fields: { chatId: String(group.id), waitedMs: expect.any(Number) },
      },
    ]);
    expect(logged(entries, 'telegram.order_timeout')[0]!.fields.waitedMs).toBeGreaterThanOrEqual(
      2900,
    );

    // 晚到的相册记在后面，不触发
    release();
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 3, 10_000);
    await app.bot.idle();
    expect(await texts(storage, group.id)).toEqual(['@nori_test_bot 在吗', '好', '半个相册']);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(app.adapter.arrivals.size).toBe(0);
  }, 20_000);
});

describe.concurrent('启动时的积压与停止', () => {
  it('积压里有相册和它后面的评论：都记完以后 caughtUp 才兑现，先后对；过期的触发只记录', async (context) => {
    const { expect } = context;
    const { model } = replying('不该出现');
    const date = Math.floor(Date.now() / 1000) - 2 * 3600;
    const { app, storage, entries } = await start(context, model, {
      backlog: (api) => {
        api.push(
          { ...albumItem(api, { fileId: 'l1', caption: '停机期间的相册' }), date },
          { ...albumItem(api, { fileId: 'l2' }), date },
          { chat: privateChat, from: alice, text: '停机期间的评论', date },
        );
      },
    });

    await app.caughtUp;
    expect(await texts(storage, alice.id)).toEqual(['停机期间的相册', '停机期间的评论']);
    await sleep(200);
    expect(model.doStreamCalls).toHaveLength(0);
    expect(logged(entries, 'telegram.stale')).toHaveLength(2);
  });

  it('相册还攒着、后面排着消息时停止：不为相册多等，排着的照常记录（和以前一样），关闭以后不写会话，不报错', async (context) => {
    const { expect } = context;
    const { model } = replying('不该出现');
    const { api, storage, entries, events, stop } = await start(context, model);

    api.push(
      albumItem(api, { chat: group, fileId: 'm1', caption: '还在攒的相册' }),
      albumItem(api, { chat: group, fileId: 'm2' }),
      { chat: group, from: bob, text: '排在后面的话' },
    );
    await sleep(300);
    const stoppingAt = Date.now();
    await stop();

    expect(Date.now() - stoppingAt).toBeLessThan(1500);
    // 以前：后面的话马上记录，攒着的相册停止时丢掉（重启后也不会再收到）
    expect(await texts(storage, group.id)).toEqual(['排在后面的话']);
    const closedAt = events.findIndex((event) => event.what === 'close');
    expect(closedAt).toBeGreaterThan(0);
    expect(events.slice(closedAt).filter((event) => event.what.startsWith('append'))).toEqual([]);
    expect(entries.filter((e) => e.level === 'error')).toEqual([]);
    expect(entries.filter((e) => e.level === 'warn' && e.msg.startsWith('chat.'))).toEqual([]);
  });

  it('相册已经交出来（在攒齐的最后一秒）、后面排着消息时停止：等相册记完，排着的接着记，然后才关闭', async (context) => {
    const { expect } = context;
    const { model } = replying('不该出现');
    const { api, storage, entries, events, stop } = await start(context, model);

    api.push(
      albumItem(api, { chat: group, fileId: 'n1', caption: '交出来的相册' }),
      albumItem(api, { chat: group, fileId: 'n2' }),
      { chat: group, from: bob, text: '排在后面的话' },
    );
    await sleep(1500);
    const stoppingAt = Date.now();
    await stop();

    expect(Date.now() - stoppingAt).toBeLessThan(2500);
    expect(await texts(storage, group.id)).toEqual(['交出来的相册', '排在后面的话']);
    const closedAt = events.findIndex((event) => event.what === 'close');
    expect(events.slice(closedAt).filter((event) => event.what.startsWith('append'))).toEqual([]);
    expect(entries.filter((e) => e.level === 'error')).toEqual([]);
  });
});
