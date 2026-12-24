import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, it, type TestContext } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { createMemoryStorage, type Storage } from '../core/index.js';
import { imageBytes, type FakeTelegram } from './fake-api.js';
import type { DownloadTiming } from './images.js';
import type { TelegramRaw } from './message.js';
import {
  historyOf,
  recordingLogger,
  startTestTelegram,
  testTelegramSettings,
  waitUntil as waitWithin,
  type LogEntry,
} from './test-kit.js';
import type { TelegramTimeouts } from './transport.js';

/* 等在路上的消息、照先后记录（ADR-0020），经过真的适配器和本地假的 Bot API。Chat SDK 攒相册要 2 秒左右，
   这里的测试各自独立（各开一个假接口），并发着跑 */

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const privateChat: TelegramChat = { id: alice.id, type: 'private', first_name: 'Alice' };

/** 依次回复这些文字；记下每次请求的时刻 */
function timedReplying(...texts: string[]) {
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

/**
 * 启动一个 Telegram 前端。events 按先后记下：会话里写进了哪条消息（append 正文）、会话关闭（close）、
 * telegram.* 的日志（log 名字）、连上和断开（link）。测试结束时停下、关掉假接口
 */
async function start(
  context: TestContext,
  model: MockLanguageModelV4,
  {
    storage = createMemoryStorage(),
    wait = { idleMs: 200, maxMs: 5000 },
    arrivalLimit,
    albumLimit,
    backlog,
    pollSeconds,
    timeouts,
    downloadTiming,
  }: {
    storage?: Storage;
    wait?: { idleMs: number; maxMs: number };
    /** 长轮询等多久（秒）；要数第几次拉取时给长一点，免得中间自己返回 */
    pollSeconds?: number;
    timeouts?: Partial<TelegramTimeouts>;
    /** 下载图片时怎么试；没给时照 startTestTelegram 的默认 */
    downloadTiming?: Partial<DownloadTiming>;
    /** 在路上的更新最多算多久；默认是正式的 20 秒 */
    arrivalLimit?: number;
    /** 相册最多等多久来确认收齐了；默认是正式的 12 秒 */
    albumLimit?: number;
    /** 启动前就在假接口里的更新，相当于停机期间积压的 */
    backlog?: (api: FakeTelegram) => void;
  } = {},
) {
  const events: Array<{ at: number; what: string }> = [];
  const note = (what: string) => events.push({ at: Date.now(), what });
  const { logger, entries } = recordingLogger(({ msg }) => {
    if (msg.startsWith('telegram.')) note(`log ${msg}`);
  });
  const settings = testTelegramSettings({
    chats: new Set([String(group.id)]),
    users: new Set([String(alice.id)]),
    usage: false,
    waitMs: wait.idleMs,
    maxWaitMs: wait.maxMs,
  });
  const { api, app, stop, close } = await startTestTelegram(model, {
    settings,
    logger,
    storage,
    backlog,
    wrap: (conversation) => ({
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
    }),
    arrivalLimit,
    albumLimit,
    ...(pollSeconds === undefined ? {} : { pollTimeoutSeconds: pollSeconds }),
    ...(timeouts ? { timeouts } : {}),
    ...(downloadTiming ? { downloadTiming } : {}),
    onConnectionChange: () => note('link'),
  });
  context.onTestFinished(async () => {
    // 先放行还卡着的下载：轮询正等着它（处理相册时轮询等着），不放行就停不下来
    api.releaseFiles();
    await close();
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

/** 攒相册要 2 秒左右，这里的测试又并发着跑：等的时限比别处长 */
const waitUntil = (check: () => boolean | Promise<boolean>, timeoutMs = 8000) =>
  waitWithin(check, timeoutMs);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const texts = async (storage: Storage, chatId: number) =>
  (await historyOf(storage, chatId)).map((message) => message.text);

/** 每条消息的图片数 */
async function imagesOf(storage: Storage, chatId: number) {
  const info = await storage.findConversation('telegram', String(chatId));
  const store = await storage.openConversation(info!.id);
  return (await store.list()).map(
    (message) => message.parts.filter((part) => part.type === 'file').length,
  );
}

/** 某个时刻（events 里第一条以 what 开头的） */
const when = (events: Array<{ at: number; what: string }>, what: string) =>
  events.find((event) => event.what.startsWith(what))?.at;

const logged = (entries: LogEntry[], msg: string) => entries.filter((e) => e.msg === msg);

describe.concurrent('转发的相册和评论：只回复一次，照先后记录', () => {
  it('私聊：相册（下载慢于等待合并）在前、评论在后：只回复一次；历史是相册、评论、回复；回复引用评论', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('看到了', '不该出现');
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
    const { model } = timedReplying('看到了', '不该出现');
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
    const { model, calledAt } = timedReplying('看到了', '不该出现');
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
    const { model } = timedReplying('看到了', '不该出现');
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
    const { model } = timedReplying('看到了', '不该出现');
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
    const { model, calledAt } = timedReplying('好', '不该出现');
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
    const { model } = timedReplying('好', '不该出现');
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
    const { model } = timedReplying('不该出现');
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
    const { model } = timedReplying('不该出现');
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
    const { model } = timedReplying('不该出现');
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
    const { model } = timedReplying('看到了', '不该出现');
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
    const { model, calledAt } = timedReplying('好', '不该出现');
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

describe.concurrent('后面那条还没拉到：拉取成功一次再回复', () => {
  const comment = { chat: privateChat, from: alice, text: '你看看这个' };
  const forwarded = { chat: privateChat, from: alice, text: '转发的话' };

  it.for<[string, (api: FakeTelegram) => void]>([
    ['慢了', (api) => api.disturbPolls({ kind: 'slow', ms: 700 })],
    ['断了', (api) => api.disturbPolls({ kind: 'drop', ms: 300 })],
    ['卡住没有回音', (api) => api.hang('getUpdates')],
  ])(
    '评论和转发分两次拉取，第二次%s：只回复一次，历史照发送的先后，回复引用最后一条',
    async ([, disturb], context) => {
      const { expect } = context;
      const { model } = timedReplying('看到了', '不该出现');
      const { api, app, storage, entries } = await start(context, model, {
        pollSeconds: 30,
        timeouts: { confirmMs: 400 },
      });
      await app.caughtUp;
      await waitUntil(() => api.polls.length === 2);

      disturb(api);
      api.push(comment);
      await waitUntil(() => api.polls.length === 3);
      const [last] = api.push(forwarded);
      await waitUntil(() => api.delivered.length === 1);
      await app.bot.idle();
      await sleep(300);

      expect(model.doStreamCalls).toHaveLength(1);
      expect(await texts(storage, alice.id)).toEqual(['你看看这个', '转发的话', '看到了']);
      expect(api.delivered[0]?.replyTo).toBe(last);
      expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual([
        'arrived',
      ]);
      // 取积压的（0）、长轮询的（30）、确认的（1）、没成又重试的，每一次都写明要哪几种更新
      expect(api.polls.map(({ timeout }) => timeout)).toEqual(expect.arrayContaining([0, 1, 30]));
      for (const poll of api.polls) {
        expect(poll.allowed_updates).toEqual([
          'message',
          'edited_message',
          'channel_post',
          'edited_channel_post',
          'my_chat_member',
          'callback_query',
        ]);
      }
    },
  );

  it('评论先到，相册只到了第一张就卡住：等连上收齐，相册还是一条、两张图，只回复一次', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('看到了', '不该出现');
    // 卡住的时间比轮询攒相册的 1 秒长
    const { api, app, storage } = await start(context, model, {
      wait: { idleMs: 600, maxMs: 5000 },
      pollSeconds: 30,
      timeouts: { confirmMs: 1500 },
    });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.push(comment);
    // 确认过了，又在长轮询
    await waitUntil(() => api.polls.length === 4);
    api.hang('getUpdates');
    api.push(albumItem(api, { fileId: 'q1', caption: '转发的相册' }));
    await waitUntil(() => api.polls.length === 5);
    api.push(albumItem(api, { fileId: 'q2' }));
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '转发的相册', '看到了']);
    expect(await imagesOf(storage, alice.id)).toEqual([0, 2, 0]);
  });

  it('相册先到一半，剩下的和评论没到就断了：等连上收齐，先后不变，只回复一次', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('看到了', '不该出现');
    const { api, app, storage, entries } = await start(context, model, { pollSeconds: 30 });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    // 断得比轮询攒相册的 1 秒早：失败以后它会先处理手上的
    api.disturbPolls({ kind: 'drop', ms: 200 });
    api.push(albumItem(api, { fileId: 'r1', caption: '转发的相册' }));
    await waitUntil(() => api.polls.length === 3);
    api.push(albumItem(api, { fileId: 'r2' }), comment);
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await sleep(300);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['转发的相册', '你看看这个', '看到了']);
    expect(await imagesOf(storage, alice.id)).toEqual([2, 0, 0]);
    // 在我们这一层重试的，日志和轮询自己的一样
    expect(
      logged(entries, 'chat.warn')
        .map((e) => e.fields)
        .filter((fields) => fields.detail === 'Telegram polling request failed'),
    ).toEqual([
      {
        sdk: 'telegram',
        detail: 'Telegram polling request failed',
        error: 'NetworkError: Network error calling Telegram getUpdates',
        retryDelayMs: 1000,
        consecutiveFailures: 1,
      },
    ]);
  });

  it('别人的相册在攒时卡住：私聊的一轮照样等到确认，后面那条也看得到，只回复一次', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('看到了', '不该出现');
    const { api, app, storage } = await start(context, model, {
      pollSeconds: 30,
      timeouts: { confirmMs: 1500 },
    });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.hang('getUpdates');
    api.push(
      comment,
      albumItem(api, { chat: group, from: bob, fileId: 's1', caption: '乙的相册' }),
    );
    await waitUntil(() => api.polls.length === 3);
    api.push(forwarded);
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '转发的话', '看到了']);
  });

  it('只有一条，确认断了：重试成功以后马上回复，不再等一遍；记 telegram.round_held（confirmed）', async (context) => {
    const { expect } = context;
    const { model, calledAt } = timedReplying('好', '不该出现');
    const { api, app, entries, events } = await start(context, model, {
      wait: { idleMs: 600, maxMs: 5000 },
      pollSeconds: 30,
    });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.disturbPolls({ kind: 'drop', ms: 0 });
    api.push(comment);
    await waitUntil(() => api.delivered.length === 1);
    await app.bot.idle();

    // 最后一次变化是重试连上
    const back = events.findLast((event) => event.what === 'link')!.at;
    expect(calledAt).toHaveLength(1);
    expect(calledAt[0]!).toBeGreaterThanOrEqual(back - 5);
    expect(calledAt[0]! - back).toBeLessThan(300);
    expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual([
      'confirmed',
    ]);
  });
});

describe.concurrent('上限', () => {
  it('一直拉不通：到上限照旧回复，记 telegram.round_held（limit）', async (context) => {
    const { expect } = context;
    const { model, calledAt } = timedReplying('好', '不该出现');
    const { api, app, entries } = await start(context, model, {
      arrivalLimit: 1500,
      pollSeconds: 30,
    });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.disturbPolls(...Array.from({ length: 5 }, () => ({ kind: 'drop' as const, ms: 0 })));
    const pushedAt = Date.now();
    api.push({ chat: privateChat, from: alice, text: '在吗' });
    await waitUntil(() => api.delivered.length === 1);

    expect(calledAt[0]! - pushedAt).toBeGreaterThanOrEqual(1400);
    expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual(['limit']);
  });

  it('评论和相册的第一张到了以后一直拉不通：相册到它的上限就交出手上的，这一轮到上限照旧回复', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('好', '不该出现');
    const { api, app, storage, entries, events } = await start(context, model, {
      albumLimit: 1500,
      arrivalLimit: 4000,
      pollSeconds: 30,
    });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.disturbPolls(...Array.from({ length: 9 }, () => ({ kind: 'drop' as const, ms: 0 })));
    const pushedAt = Date.now();
    api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      albumItem(api, { fileId: 't1', caption: '半个相册' }),
    );
    await waitUntil(() => api.delivered.length === 1);

    // 交出去以后 Chat SDK 还要再攒 1 秒
    const recordedAfter = when(events, 'append 半个相册')! - pushedAt;
    expect(recordedAfter).toBeGreaterThanOrEqual(2400);
    expect(recordedAfter).toBeLessThan(3900);
    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual(['你看看这个', '半个相册', '好']);
    expect(logged(entries, 'telegram.round_held').map((e) => e.fields.result)).toEqual(['limit']);
  });

  it('评论加相册，图一直下载不到：下载赶在上限之前收尾，相册记着占位，只回复一次', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('没看到图', '不该出现');
    const { api, app, storage, entries, events } = await start(context, model, {
      wait: { idleMs: 100, maxMs: 1000 },
      arrivalLimit: 5000,
      downloadTiming: { waitMs: 200, reserveMs: 500, leastMs: 500 },
    });
    await app.caughtUp;
    for (const id of ['n1', 'n2']) api.holdFile(id);
    const pushedAt = Date.now();
    api.push(
      { chat: privateChat, from: alice, text: '你看看这个' },
      albumItem(api, { fileId: 'n1', caption: '两张' }),
      albumItem(api, { fileId: 'n2' }),
    );
    await waitUntil(() => api.delivered.length === 1, 10_000);

    const recordedAfter = when(events, 'append [图片下载失败]')! - pushedAt;
    expect(recordedAfter).toBeGreaterThanOrEqual(4000);
    expect(recordedAfter).toBeLessThan(5000);
    await app.bot.idle();
    expect(model.doStreamCalls).toHaveLength(1);
    expect(await texts(storage, alice.id)).toEqual([
      '你看看这个',
      '[图片下载失败]\n[图片下载失败]\n两张',
      '没看到图',
    ]);
    expect(logged(entries, 'telegram.download_failed').map(({ fields }) => fields)).toEqual(
      Array(2).fill({
        conversationId: expect.any(String),
        kind: 'photo',
        size: undefined,
        timedOut: true,
        reason: 'timeout',
        attempts: 1,
        retrying: true,
      }),
    );
  }, 20_000);

  it('分开发的几张图都卡住：第一张等满，接着的只等一小会儿；Telegram 说取不了的不算；后台补到以后恢复', async (context) => {
    const { expect } = context;
    const { api, app, entries, events } = await start(context, timedReplying().model, {
      downloadTiming: { waitMs: 1000, receiveMs: 1500, leastMs: 200 },
    });
    await app.caughtUp;
    const photo = (fileId: string) => ({
      chat: group,
      from: alice,
      photo: [{ file_id: fileId, width: 8, height: 8 }],
      caption: fileId,
    });
    const hold = (fileId: string) => {
      api.addFile(fileId, imageBytes('image/jpeg', fileId));
      return api.holdFile(fileId);
    };
    const release = [hold('n1'), hold('n2')];
    hold('n3');
    const recordedAt = async (fileId: string) => {
      const what = `append [图片下载失败]\n${fileId}`;
      await waitUntil(() => when(events, what) !== undefined, 5000);
      return when(events, what)!;
    };
    // 假接口不认识「gone」，getFile 回 400
    api.push(photo('gone'), photo('n1'), photo('n2'));
    const [gone, n1, n2] = [
      await recordedAt('gone'),
      await recordedAt('n1'),
      await recordedAt('n2'),
    ];
    expect(n1 - gone).toBeGreaterThanOrEqual(1400);
    expect(n2 - n1).toBeLessThan(1000);

    for (const go of release) go();
    await waitUntil(() => logged(entries, 'telegram.late_image_filled').length === 2, 5000);
    const pushedAt = Date.now();
    api.push(photo('n3'));
    expect((await recordedAt('n3')) - pushedAt).toBeGreaterThanOrEqual(1400);
  }, 15_000);

  it('触发者的相册一直下载不完：这一轮在上限到时开始回复，记 telegram.round_held（limit）；之后相册记进去时照现在的规矩再回复', async (context) => {
    const { expect } = context;
    const { model, calledAt } = timedReplying('先回评论', '再回相册', '不该出现');
    const { api, app, storage, entries } = await start(context, model, {
      wait: { idleMs: 100, maxMs: 5000 },
      arrivalLimit: 3000,
      // 上限快到了才开始下载的，也还有这么久
      downloadTiming: { leastMs: 15_000 },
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
    const { model, calledAt } = timedReplying('好', '不该出现');
    const { api, app, storage, entries } = await start(context, model, {
      wait: { idleMs: 100, maxMs: 5000 },
      arrivalLimit: 3000,
      // 上限快到了才开始下载的，也还有这么久
      downloadTiming: { leastMs: 15_000 },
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
    const { model } = timedReplying('不该出现');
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

  it('相册还攒着、后面排着消息时停止：不为相册多等，排着的照常记录，关闭以后不写会话，不报错', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('不该出现');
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
    // 攒着的相册丢掉，排在后面的话照常记录
    expect(await texts(storage, group.id)).toEqual(['排在后面的话']);
    const closedAt = events.findIndex((event) => event.what === 'close');
    expect(closedAt).toBeGreaterThan(0);
    expect(events.slice(closedAt).filter((event) => event.what.startsWith('append'))).toEqual([]);
    expect(entries.filter((e) => e.level === 'error')).toEqual([]);
    expect(entries.filter((e) => e.level === 'warn' && e.msg.startsWith('chat.'))).toEqual([]);
  });

  it('等确认的时候停止（那次拉取还没有回音，相册还攒着）：不多等，放弃这一轮，不开始回复', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('不该出现');
    const { api, app, storage, stop } = await start(context, model, { pollSeconds: 30 });
    await app.caughtUp;
    await waitUntil(() => api.polls.length === 2);

    api.hang('getUpdates');
    api.push({ chat: privateChat, from: alice, text: '在吗' }, albumItem(api, { fileId: 'u1' }));
    // 轮询攒相册的 1 秒已经过了，它的中止压着
    await sleep(1300);
    const stoppingAt = Date.now();
    await stop();

    expect(Date.now() - stoppingAt).toBeLessThan(1000);
    expect(model.doStreamCalls).toHaveLength(0);
    expect(await texts(storage, alice.id)).toEqual(['在吗']);
  });

  it('相册已经交出来（在攒齐的最后一秒）、后面排着消息时停止：等相册记完，排着的接着记，然后才关闭', async (context) => {
    const { expect } = context;
    const { model } = timedReplying('不该出现');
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
