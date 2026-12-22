import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createMemoryState } from '@chat-adapter/state-memory';
import type { StateAdapter } from 'chat';
import { afterEach, describe, expect, it } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import {
  createCaptioner,
  createMemoryFileStore,
  createMemoryStorage,
  openSqliteStorage,
  type Storage,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { fakeBot, imageBytes, plainParts, tagOf, type FakeTelegram } from './fake-api.js';
import { depthProbes } from './fake-rich.js';
import type { MessageEntity } from './footer.js';
import { markdownBlocks } from './markdown.js';
import type { TelegramRaw } from './message.js';
import type { RichBlock } from './rich-received.js';
import { RichMessageError, type InputRichBlock, type RichText } from './rich.js';
import {
  historyOf,
  recordingLogger,
  replying,
  startTestTelegram,
  testTelegramSettings,
  testToken,
  waitUntil,
  type LogEntry,
} from './test-kit.js';
import type { TelegramTimeouts } from './transport.js';

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const otherGroup: TelegramChat = { id: -1002, type: 'supergroup', title: '别的群' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice', last_name: 'Liddell' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const stranger: TelegramUser = { id: 33, is_bot: false, first_name: '陌生人' };
const privateWith = (user: TelegramUser): TelegramChat => ({
  id: user.id,
  type: 'private',
  first_name: user.first_name,
  last_name: user.last_name,
});

function unauthorized(): APICallError {
  return new APICallError({
    message: 'Unauthorized',
    url: 'https://example.invalid/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 401,
    isRetryable: false,
  });
}

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

async function start(
  model: MockLanguageModelV4,
  {
    storage = createMemoryStorage(),
    state,
    backlog,
    wait = { idleMs: 50, maxMs: 500 },
    rich = true,
    usage = true,
    clock = { ms: 0 },
    timeouts,
    captions,
  }: {
    storage?: Storage;
    state?: StateAdapter;
    /** 等待合并的时长；默认调小 */
    wait?: { idleMs: number; maxMs: number };
    /** 发富文本消息（LUOLI_TELEGRAM_RICH）；默认打开，和配置的默认值一样 */
    rich?: boolean;
    /** 回复带尾部（LUOLI_TELEGRAM_USAGE）；默认打开，和配置的默认值一样 */
    usage?: boolean;
    /** 量回复用时的时钟（毫秒），测试拨动它；默认停在 0，用时是 0.0s */
    clock?: { ms: number };
    /** 启动前就在假接口里的更新，相当于停机期间积压的 */
    backlog?: (api: FakeTelegram) => void;
    /** 到 Telegram 的请求的时限（见 transport.ts）；没给的照默认 */
    timeouts?: Partial<TelegramTimeouts>;
    /** 图片的描述（核心的 captions.ts）：给了时会话带上描述的队列（开关开着），写描述用这个模型 */
    captions?: MockLanguageModelV4;
  } = {},
) {
  const { logger, entries } = recordingLogger();
  const fileStore = createMemoryFileStore();
  const captioner =
    captions &&
    createCaptioner({
      storage,
      fileStore,
      prompts: testPrompts('你是测试助手'),
      settings: () => ({ enabled: true, model: captions, maxRetries: 0 }),
      logger,
    });
  if (captioner) running.push(() => captioner.close());
  // 运行中能改的设置：测试改 settings 的字段就是「改设置」，改完调 changed() 当作设置改了的通知
  const settings = testTelegramSettings({
    chats: new Set([String(group.id)]),
    users: new Set([String(alice.id)]),
    rich,
    usage,
    waitMs: wait.idleMs,
    maxWaitMs: wait.maxMs,
  });
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach((listener) => listener());
  const { api, app, close } = await startTestTelegram(model, {
    settings,
    logger,
    storage,
    fileStore,
    ...(captioner ? { captions: captioner } : {}),
    backlog,
    watch: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state,
    now: () => clock.ms,
    ...(timeouts ? { timeouts } : {}),
  });
  running.push(close);
  return { api, app, storage, fileStore, entries, settings, changed };
}

/** 经过真的适配器直接发一条富文本消息：假接口收下是 'ok'，拒收是「种类: 说明」 */
async function postRich(
  app: Awaited<ReturnType<typeof start>>['app'],
  blocks: unknown[],
): Promise<string> {
  try {
    await app.adapter.postRichMessage(String(group.id), { blocks } as {
      blocks: InputRichBlock[];
    });
    return 'ok';
  } catch (error) {
    return error instanceof RichMessageError ? `${error.kind}: ${error.message}` : String(error);
  }
}

/** 发消息的请求（sendMessage、sendRichMessage，含失败的），按发出先后 */
const sends = (api: FakeTelegram) =>
  api.calls.filter((call) => call.method === 'sendMessage' || call.method === 'sendRichMessage');

/** 等到群里看到 count 条 bot 发的消息（普通消息、富文本消息都算） */
const delivered = (api: FakeTelegram, count = 1, timeoutMs?: number) =>
  waitUntil(() => api.delivered.length >= count, timeoutMs);

/** 群里看到的：哪一种、文字、引用了哪条 */
const shown = (api: FakeTelegram) =>
  api.delivered.map(({ kind, text, replyTo }) => ({ kind, text, replyTo }));

/** 一个段落块的富文本消息 */
const paragraph = (text: string) => ({ blocks: [{ type: 'paragraph', text }] });

/** 默认的模型（每次回复输入、输出各 1）、停着的时钟下的尾部 */
const footer = '输入 1 · 输出 1 · 0.0s';

/** 一个段落（文字是 text）、分隔线、下标包着尾部的段落 */
const withFooter = (text: RichText) => ({
  blocks: [
    { type: 'paragraph', text },
    { type: 'divider' },
    { type: 'paragraph', text: { type: 'subscript', text: footer } },
  ],
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 第 index 次模型请求里所有消息的内容（含名字标签） */
function promptText(model: MockLanguageModelV4, index: number): string {
  return JSON.stringify(model.doStreamCalls[index]?.prompt ?? []);
}

/** 第 index 次模型请求里的图片，按出现顺序列出媒体类型 */
function promptFiles(model: MockLanguageModelV4, index: number): string[] {
  return (model.doStreamCalls[index]?.prompt ?? []).flatMap((message) =>
    Array.isArray(message.content)
      ? message.content.flatMap((part) => (part.type === 'file' ? [part.mediaType] : []))
      : [],
  );
}

/** 每条消息的附件数 */
async function filesOf(storage: Storage, chatId: number) {
  const info = await storage.findConversation('telegram', String(chatId));
  if (!info) return [];
  const store = await storage.openConversation(info.id);
  return (await store.list()).map(
    (message) => message.parts.filter((part) => part.type === 'file').length,
  );
}

describe('Telegram 前端（本地假 Bot API）', () => {
  it('群里含唤醒词：记录并回复，发富文本消息（按 Markdown 排好的块，后面是分隔线和下标的尾部）、引用触发消息，期间发「正在输入」；历史里是原文', async () => {
    const reply = '你好呀\n**加粗** <b>HTML 当字</b>';
    const text: RichText = ['你好呀\n', { type: 'bold', text: '加粗' }, ' <b>HTML 当字</b>'];
    const { api, app, storage } = await start(replying(reply));

    const [id] = api.push({ chat: group, from: alice, text: 'Nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api)).toEqual([
      {
        method: 'sendRichMessage',
        token: testToken,
        body: {
          chat_id: String(group.id),
          rich_message: withFooter(text),
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      },
    ]);
    expect(api.delivered).toEqual([
      {
        kind: 'rich',
        chatId: String(group.id),
        messageId: expect.any(Number),
        text: '你好呀\n加粗 <b>HTML 当字</b>',
        footer,
        replyTo: id,
        rich: withFooter(text),
      },
    ]);
    expect(api.calls.some((call) => call.method === 'sendChatAction')).toBe(true);
    expect(await historyOf(storage, group.id)).toEqual([
      { role: 'user', text: 'Nori 在吗' },
      { role: 'assistant', text: reply },
    ]);
  });

  it('论坛话题里：富文本消息发到触发消息所在的话题（带 message_thread_id）', async () => {
    const { api, app } = await start(replying('话题里回'));

    const [id] = api.push({
      chat: group,
      from: alice,
      text: 'nori 在吗',
      is_topic_message: true,
      message_thread_id: 77,
    });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => [call.method, call.body])).toEqual([
      [
        'sendRichMessage',
        {
          chat_id: String(group.id),
          message_thread_id: 77,
          rich_message: withFooter('话题里回'),
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      ],
    ]);
  });

  it.each([
    ['富文本关着', false],
    ['富文本被拒收', true],
  ])(
    '论坛话题里，%s：带尾部的 sendMessage 也发到触发消息所在的话题（带 message_thread_id）',
    async (_case, rich) => {
      const { api, app } = await start(replying('话题里回'), { rich });
      if (rich) {
        api.failRichSends({ status: 400, description: "Bad Request: can't parse rich message" });
      }

      const [id] = api.push({
        chat: group,
        from: alice,
        text: 'nori 在吗',
        is_topic_message: true,
        message_thread_id: 77,
      });
      await delivered(api);
      await app.bot.idle();

      expect(sends(api).filter((call) => call.method === 'sendMessage')).toEqual([
        {
          method: 'sendMessage',
          token: testToken,
          body: {
            chat_id: String(group.id),
            message_thread_id: 77,
            text: `话题里回\n\n${footer}`,
            entities: [{ type: 'italic', offset: 6, length: footer.length }],
            reply_parameters: { message_id: id, allow_sending_without_reply: true },
          },
        },
      ]);
      expect(api.delivered).toMatchObject([{ kind: 'plain', text: '话题里回', footer }]);
    },
  );

  it('被引用的消息已经删了：富文本消息照样发出，只是不带引用', async () => {
    const { api, app, entries } = await start(replying('还是回你'));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    api.deleteMessage(group.id, id!);
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => [call.method, call.body.reply_parameters])).toEqual([
      ['sendRichMessage', { message_id: id, allow_sending_without_reply: true }],
    ]);
    expect(shown(api)).toEqual([{ kind: 'rich', text: '还是回你', replyTo: undefined }]);
    expect(entries.filter((e) => e.level !== 'info')).toEqual([]);
  });

  it('群里普通消息只记录：不回复，也不发「正在输入」；发言人、时间、消息 id 写入', async () => {
    const { api, storage } = await start(replying());
    const date = Math.floor(Date.parse('2026-10-30T06:02:00.000Z') / 1000);

    const [id] = api.push({ chat: group, from: alice, text: '今天天气不错', date });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(api.calls.filter((call) => call.method.startsWith('send'))).toEqual([]);
    const info = await storage.findConversation('telegram', String(group.id));
    expect(info?.title).toBe('读书会');
    const [message] = await (await storage.openConversation(info!.id)).list();
    expect(message?.metadata).toEqual({
      author: { id: '11', name: 'Alice Liddell' },
      createdAt: '2026-10-30T06:02:00.000Z',
      platformMessageId: String(id),
    });
  });

  it('回复一条消息：存下被回复消息的 id（开着图片的描述时据此认出那条）；外部回复不存', async () => {
    const { api, storage } = await start(replying());
    const date = Math.floor(Date.parse('2026-10-30T06:02:00.000Z') / 1000);
    const [first] = api.push({ chat: group, from: alice, text: '看这张', date });
    api.push(
      {
        chat: group,
        from: bob,
        text: '哪里拍的',
        date,
        reply_to_message: { message_id: first!, chat: group, from: alice, date, text: '看这张' },
      },
      {
        chat: group,
        from: bob,
        text: '别处的',
        date,
        external_reply: {
          origin: { type: 'user', date, sender_user: alice },
          chat: { id: -1002, type: 'supergroup', title: '别的群' },
          message_id: first!,
        },
      } as Omit<TelegramRaw, 'message_id' | 'date'>,
      { chat: group, from: bob, text: '再说一句', date },
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 4);

    const info = await storage.findConversation('telegram', String(group.id));
    const messages = await (await storage.openConversation(info!.id)).list();
    expect(messages.map((message) => message.metadata?.replyTo)).toEqual([
      undefined,
      {
        name: 'Alice Liddell',
        uid: '11',
        createdAt: '2026-10-30T06:02:00.000Z',
        text: '看这张',
        platformMessageId: String(first),
      },
      { name: 'Alice Liddell', uid: '11', createdAt: '2026-10-30T06:02:00.000Z', external: true },
      undefined,
    ]);
  });

  it.each([
    ['@bot', { chat: group, from: alice, text: '@nori_test_bot 你好' }],
    ['@bot（不分大小写）', { chat: group, from: bob, text: '问问 @Nori_Test_Bot' }],
    ['私聊', { chat: privateWith(alice), from: alice, text: '在吗' }],
    [
      '私聊里的 /start',
      {
        chat: privateWith(alice),
        from: alice,
        text: '/start',
        entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      },
    ],
  ])('%s 触发回复，引用触发消息', async (_name, message) => {
    const { api, app, storage } = await start(replying('收到'));

    const [id] = api.push(message);
    await delivered(api);
    await app.bot.idle();

    expect(api.delivered).toMatchObject([
      { chatId: String(message.chat.id), text: '收到', replyTo: id },
    ]);
    expect((await historyOf(storage, message.chat.id)).map((m) => m.role)).toEqual([
      'user',
      'assistant',
    ]);
  });

  it('富文本关着：长回复经适配器发出，每条不超过 4096、没有被截断，拼回去与原文相同', async () => {
    const long = `${'A'.repeat(4096)}\n${'B'.repeat(3000)}\n${'C'.repeat(100)}`;
    const { api, app } = await start(replying(long), { rich: false, usage: false });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 讲长一点' });
    await delivered(api, 2);
    await app.bot.idle();

    const texts = api.delivered.map((message) => message.text);
    expect(texts.every((text) => text.length <= 4096)).toBe(true);
    expect(texts.join('')).toBe(long);
    expect(api.delivered.map((message) => message.replyTo)).toEqual([id, undefined]);
  });

  it('回复 bot 的消息触发回复', async () => {
    const { api, app } = await start(replying('第一句', '第二句'));
    api.push({ chat: group, from: alice, text: 'nori 早' });
    await delivered(api);
    await app.bot.idle();
    const botMessage = {
      message_id: 5001,
      chat: group,
      from: fakeBot,
      date: Math.floor(Date.now() / 1000),
      text: '第一句',
    };

    const [id] = api.push({ chat: group, from: bob, text: '为什么', reply_to_message: botMessage });
    await delivered(api, 2);

    expect(api.delivered[1]).toMatchObject({ text: '第二句', replyTo: id });
  });

  it('白名单外的群与私聊：不记录、不回复，日志只有聊天类型、chat id 与发送者 id', async () => {
    const { api, storage, entries } = await start(replying('不该出现'));

    api.push(
      { chat: otherGroup, from: alice, text: 'nori 在吗' },
      { chat: privateWith(stranger), from: stranger, text: '你好' },
    );
    await waitUntil(() => entries.filter((e) => e.msg === 'telegram.ignored').length === 2);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(entries.filter((e) => e.msg === 'telegram.ignored').map((e) => e.fields)).toEqual([
      { chatType: 'supergroup', chatId: String(otherGroup.id), userId: String(alice.id) },
      { chatType: 'private', chatId: String(stranger.id), userId: String(stranger.id) },
    ]);
    expect(api.calls.filter((call) => call.method.startsWith('send'))).toEqual([]);
    expect(await storage.listConversations('telegram')).toEqual([]);
  });

  it('模型调用失败：引用触发消息发固定提示，是普通消息（富文本开着也一样）；不写入助手消息', async () => {
    const { api, app, storage } = await start(replying(unauthorized()));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => [call.method, call.body])).toEqual([
      [
        'sendMessage',
        {
          chat_id: String(group.id),
          text: '（出了点问题）',
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      ],
    ]);
    expect((await historyOf(storage, group.id)).map((m) => m.role)).toEqual(['user']);
  });

  it.each([
    [500, 'Internal Server Error', 'NetworkError'],
    [429, 'Too Many Requests: retry after 5', 'AdapterRateLimitError'],
    [401, 'Unauthorized', 'AuthenticationError'],
  ])(
    'Bot API 对 sendRichMessage 回 %i：不改发 sendMessage、不重试，记 telegram.send_failed；之后的消息照常',
    async (status, description, type) => {
      const { api, app, entries } = await start(replying('第一句', '第二句'));
      api.failRichSends({ status, description });

      api.push({ chat: group, from: alice, text: 'nori 一' });
      await waitUntil(() => entries.some((e) => e.msg === 'telegram.send_failed'));
      await app.bot.idle();
      const [second] = api.push({ chat: group, from: alice, text: 'nori 二' });
      await delivered(api);
      await app.bot.idle();

      expect(sends(api).map((call) => call.method)).toEqual(['sendRichMessage', 'sendRichMessage']);
      expect(shown(api)).toEqual([{ kind: 'rich', text: '第二句', replyTo: second }]);
      expect(entries.filter((e) => e.msg === 'telegram.send_failed').map((e) => e.fields)).toEqual([
        {
          conversationId: expect.any(String),
          method: 'sendRichMessage',
          error: { type, message: expect.any(String) },
        },
      ]);
      expect(entries.map((e) => e.msg)).not.toContain('telegram.rich_fallback');
    },
  );

  it('sendRichMessage 拒收、改发的 sendMessage 也失败：记 telegram.send_failed（sendMessage），不重试；之后的消息照常', async () => {
    const { api, app, entries } = await start(replying('第一句', '第二句'));
    api.failRichSends({ status: 400, description: "Bad Request: can't parse rich message" });
    api.failSends(500);

    api.push({ chat: group, from: alice, text: 'nori 一' });
    await waitUntil(() => entries.some((e) => e.msg === 'telegram.send_failed'));
    await app.bot.idle();
    const [second] = api.push({ chat: group, from: alice, text: 'nori 二' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendMessage',
      'sendRichMessage',
    ]);
    expect(shown(api)).toEqual([{ kind: 'rich', text: '第二句', replyTo: second }]);
    expect(entries.filter((e) => e.msg === 'telegram.rich_fallback')).toHaveLength(1);
    expect(entries.filter((e) => e.msg === 'telegram.send_failed').map((e) => e.fields)).toEqual([
      {
        conversationId: expect.any(String),
        method: 'sendMessage',
        error: { type: 'NetworkError', message: expect.any(String) },
      },
    ]);
  });

  it('富文本关着时发送失败：记 telegram.send_failed（sendMessage），不重试，之后的消息照常', async () => {
    const { api, app, entries } = await start(replying('第一句', '第二句'), { rich: false });
    api.failSends(500);

    api.push({ chat: group, from: alice, text: 'nori 一' });
    await waitUntil(() => entries.some((e) => e.msg === 'telegram.send_failed'));
    await app.bot.idle();
    api.push({ chat: group, from: alice, text: 'nori 二' });
    await api.waitFor(() => sends(api).length === 2);

    // 发出去的正文（尾部是末尾斜体的那一行）
    expect(
      sends(api).map(
        (call) =>
          plainParts(String(call.body.text), call.body.entities as MessageEntity[] | undefined)
            .text,
      ),
    ).toEqual(['第一句', '第二句']);
    expect(entries.find((e) => e.msg === 'telegram.send_failed')?.fields).toMatchObject({
      method: 'sendMessage',
    });
  });

  it.each([
    [
      '400',
      { status: 400, description: "Bad Request: can't parse rich message" },
      'ValidationError',
    ],
    // 说明里有 not found，但不是找不到方法：不能当成不认识接口（那样之后再也不发富文本）
    [
      '400 chat not found',
      { status: 400, description: 'Bad Request: chat not found' },
      'ValidationError',
    ],
    [
      '400 message to be replied not found',
      { status: 400, description: 'Bad Request: message to be replied not found' },
      'ValidationError',
    ],
    [
      '403',
      { status: 403, description: 'Forbidden: not enough rights to send rich messages' },
      'PermissionError',
    ],
  ])(
    'Bot API 对 sendRichMessage 回 %s（拒收）：这一条改发 sendMessage，群里看到的文字和引用不变；下一次回复照常先试富文本',
    async (_status, failure, type) => {
      const { api, app, entries } = await start(replying('你好呀', '第二句'));
      api.failRichSends(failure);

      const [first] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
      await delivered(api);
      await app.bot.idle();
      const [second] = api.push({ chat: group, from: alice, text: 'nori 再说' });
      await delivered(api, 2);
      await app.bot.idle();

      expect(sends(api).map((call) => [call.method, call.body])).toEqual([
        [
          'sendRichMessage',
          {
            chat_id: String(group.id),
            rich_message: withFooter('你好呀'),
            reply_parameters: { message_id: first, allow_sending_without_reply: true },
          },
        ],
        [
          'sendMessage',
          {
            chat_id: String(group.id),
            text: `你好呀\n\n${footer}`,
            entities: [{ type: 'italic', offset: 5, length: footer.length }],
            reply_parameters: { message_id: first, allow_sending_without_reply: true },
          },
        ],
        [
          'sendRichMessage',
          {
            chat_id: String(group.id),
            rich_message: withFooter('第二句'),
            reply_parameters: { message_id: second, allow_sending_without_reply: true },
          },
        ],
      ]);
      expect(shown(api)).toEqual([
        { kind: 'plain', text: '你好呀', replyTo: first },
        { kind: 'rich', text: '第二句', replyTo: second },
      ]);
      expect(
        entries.filter((e) => e.msg === 'telegram.rich_fallback').map((e) => e.fields),
      ).toEqual([
        {
          conversationId: expect.any(String),
          reason: 'rejected',
          error: { type, message: expect.any(String) },
        },
      ]);
      expect(entries.map((e) => e.msg)).not.toContain('telegram.send_failed');
    },
  );

  it.each([
    ['404', (api: FakeTelegram) => api.dropRichMessages()],
    [
      '400 Bad Request: method not found',
      (api: FakeTelegram) =>
        api.failRichSends({ status: 400, description: 'Bad Request: method not found' }),
    ],
    [
      '400 METHOD_NOT_FOUND',
      (api: FakeTelegram) => api.failRichSends({ status: 400, description: 'METHOD_NOT_FOUND' }),
    ],
  ])(
    'Bot API 不认识 sendRichMessage（%s）：改发 sendMessage；再回复一次，不再出现 sendRichMessage 的请求',
    async (_case, unsupported) => {
      const { api, app, entries } = await start(replying('你好呀', '第二句'));
      unsupported(api);

      const [first] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
      await delivered(api);
      await app.bot.idle();
      const [second] = api.push({ chat: group, from: alice, text: 'nori 再说' });
      await delivered(api, 2);
      await app.bot.idle();

      expect(sends(api).map((call) => call.method)).toEqual([
        'sendRichMessage',
        'sendMessage',
        'sendMessage',
      ]);
      expect(shown(api)).toEqual([
        { kind: 'plain', text: '你好呀', replyTo: first },
        { kind: 'plain', text: '第二句', replyTo: second },
      ]);
      expect(entries.filter((e) => e.msg === 'telegram.rich_unavailable')).toMatchObject([
        { level: 'warn', fields: { conversationId: expect.any(String) } },
      ]);
      expect(entries.map((e) => e.msg)).not.toContain('telegram.rich_fallback');
    },
  );

  it('一条各种写法都有的回复：sendRichMessage 的请求体和期望的一字不差，假接口收下；历史里是原文', async () => {
    const reply = [
      '## 小结 $x$',
      '',
      '**粗**、*斜*、~~删~~、`码`，[链接](example.com)，公式 \\(a_1\\)。',
      '',
      '3. 第三',
      '4. [x] 做了',
      '',
      '> 引用',
      '> - 项',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '| 左 | 中 | 右 |',
      '|:--|:-:|--:|',
      '| 1 | **2** | 3 |',
      '',
      '$$',
      'E = mc^2',
      '$$',
      '',
      '---',
      '',
      '<div>原始</div>',
    ].join('\n');
    const { api, app, storage } = await start(replying(reply));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 总结一下' });
    await delivered(api);
    await app.bot.idle();

    const cell = (text: RichText, align: string, header = false) => ({
      text,
      ...(header ? { is_header: true } : {}),
      align,
      valign: 'top',
    });
    const blocks = [
      {
        type: 'heading',
        text: ['小结 ', { type: 'mathematical_expression', expression: 'x' }],
        size: 2,
      },
      {
        type: 'paragraph',
        text: [
          { type: 'bold', text: '粗' },
          '、',
          { type: 'italic', text: '斜' },
          '、',
          { type: 'strikethrough', text: '删' },
          '、',
          { type: 'code', text: '码' },
          '，',
          { type: 'url', text: '链接', url: 'https://example.com/' },
          '，公式 ',
          { type: 'mathematical_expression', expression: 'a_1' },
          '。',
        ],
      },
      {
        type: 'list',
        items: [
          { blocks: [{ type: 'paragraph', text: '第三' }], value: 3, type: '1' },
          {
            blocks: [{ type: 'paragraph', text: '做了' }],
            has_checkbox: true,
            is_checked: true,
            value: 4,
            type: '1',
          },
        ],
      },
      {
        type: 'blockquote',
        blocks: [
          { type: 'paragraph', text: '引用' },
          { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: '项' }] }] },
        ],
      },
      { type: 'pre', text: 'const a = 1;', language: 'ts' },
      {
        type: 'table',
        cells: [
          [cell('左', 'left', true), cell('中', 'center', true), cell('右', 'right', true)],
          [cell('1', 'left'), cell({ type: 'bold', text: '2' }, 'center'), cell('3', 'right')],
        ],
        is_bordered: true,
      },
      { type: 'mathematical_expression', expression: 'E = mc^2' },
      { type: 'divider' },
      { type: 'paragraph', text: '<div>原始</div>' },
      { type: 'divider' },
      { type: 'paragraph', text: { type: 'subscript', text: footer } },
    ];
    expect(sends(api)).toEqual([
      {
        method: 'sendRichMessage',
        token: testToken,
        body: {
          chat_id: String(group.id),
          rich_message: { blocks },
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      },
    ]);
    expect(api.delivered).toMatchObject([{ kind: 'rich', footer, replyTo: id }]);
    expect(await historyOf(storage, group.id)).toEqual([
      { role: 'user', text: 'nori 总结一下' },
      { role: 'assistant', text: reply },
    ]);
  });

  it('超过上限的长回复：在块之间拆成几次 sendRichMessage，假接口每次都收下；第一条引用，尾部只在最后一条', async () => {
    const reply = ['甲', '乙', '丙'].map((c) => c.repeat(20_000)).join('\n\n');
    const { api, app } = await start(replying(reply));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 讲长一点' });
    await delivered(api, 3);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendRichMessage',
      'sendRichMessage',
    ]);
    expect(
      api.delivered.map(({ kind, text, footer, replyTo }) => ({
        kind,
        head: text.slice(0, 1),
        length: text.length,
        footer,
        replyTo,
      })),
    ).toEqual([
      { kind: 'rich', head: '甲', length: 20_000, footer: undefined, replyTo: id },
      { kind: 'rich', head: '乙', length: 20_000, footer: undefined, replyTo: undefined },
      { kind: 'rich', head: '丙', length: 20_000, footer, replyTo: undefined },
    ]);
  });

  it('假接口因为超限拒收（注入的 RICH_MESSAGE_TEXT_TOO_LONG）：这一条改发原文的 sendMessage，别的照常', async () => {
    const reply = `第一段 **粗**\n\n${'乙'.repeat(40_000)}`;
    const { api, app, entries } = await start(replying(reply));
    // 我们数得比真接口多（按码元、连网址都算），造不出它因为超限拒收的情况：注入
    api.failRichSends({ status: 400, description: 'Bad Request: RICH_MESSAGE_TEXT_TOO_LONG' });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 讲长一点' });
    await waitUntil(() => api.delivered.some((m) => m.footer !== undefined));
    await app.bot.idle();

    // 第一条（第一段）被拒收，改发原文；乙那一大段自己就超限，本来就是原文的普通消息
    const methods = sends(api).map((call) => call.method);
    expect(methods[0]).toBe('sendRichMessage');
    expect(methods.slice(1).every((m) => m === 'sendMessage')).toBe(true);
    expect(api.delivered[0]).toMatchObject({ kind: 'plain', text: '第一段 **粗**', replyTo: id });
    expect(api.delivered.slice(1).every((m) => m.replyTo === undefined)).toBe(true);
    expect(api.delivered.at(-1)?.footer).toBe(footer);
    expect(
      api.delivered
        .slice(1)
        .map((m) => m.text)
        .join(''),
    ).toBe('乙'.repeat(40_000));
    expect(entries.filter((e) => e.msg === 'telegram.rich_fallback')).toMatchObject([
      {
        fields: {
          reason: 'rejected',
          error: { message: 'Bad Request: RICH_MESSAGE_TEXT_TOO_LONG' },
        },
      },
    ]);
  });

  /** 每层缩进两格的嵌套列表，n 层 */
  const nestedList = (n: number) =>
    Array.from({ length: n }, (_, i) => `${'  '.repeat(i)}- 第${i + 1}层`).join('\n');
  /** 一句套了四层样式的话：段落里是 数组 > 加粗 > 数组 > 斜体 > 数组 > 删除线 > 数组 > 行内代码，连段落 9 层 */
  const styled = '前 **粗 _斜 ~~删 `码`~~ 后_ 后** 后';

  it.each([
    // 引用 15 层 + 段落 = 16 层
    { name: '引用', ok: `${'> '.repeat(15)}十六层`, deep: `${'> '.repeat(16)}十七层` },
    // 列表 15 层（连同列表项各算一层）+ 段落 = 16 层
    { name: '列表', ok: nestedList(15), deep: nestedList(16) },
    // 引用 7 层 + 那句话 9 层 = 16 层
    { name: '行内样式', ok: `${'> '.repeat(7)}${styled}`, deep: `${'> '.repeat(8)}${styled}` },
  ])(
    '层数（$name）：正好 16 层的块发富文本，假接口收下；17 层的我们自己挡下，改发原文的普通消息，不发到接口去',
    async ({ ok, deep }) => {
      const reply = `开头\n\n${ok}\n\n中间\n\n${deep}`;
      const { api, app, storage, entries } = await start(replying(reply));

      const [id] = api.push({ chat: group, from: alice, text: 'nori 套深一点' });
      await delivered(api, 2);
      await app.bot.idle();

      expect(sends(api).map((call) => call.method)).toEqual(['sendRichMessage', 'sendMessage']);
      expect(api.delivered.map(({ kind, replyTo, footer }) => ({ kind, replyTo, footer }))).toEqual(
        [
          { kind: 'rich', replyTo: id, footer: undefined },
          { kind: 'plain', replyTo: undefined, footer },
        ],
      );
      // 16 层的那块照原样在富文本里，假接口收下了（没有被拒收、改发）
      expect(api.delivered[0]?.rich).toEqual({
        blocks: markdownBlocks(`开头\n\n${ok}\n\n中间`).map((part) => part.block),
      });
      expect(entries.filter((e) => e.msg === 'telegram.rich_fallback')).toEqual([]);
      expect(api.delivered[1]?.text).toBe(deep);
      expect(await historyOf(storage, group.id)).toEqual([
        { role: 'user', text: 'nori 套深一点' },
        { role: 'assistant', text: reply },
      ]);
    },
  );

  it('一段回复里夹着空的标题、空的代码块：改成原文的段落，整条照常是富文本，假接口收下', async () => {
    const reply = '#\n\n正文\n\n```py\n```\n\n# [](https://a.com)\n\n```\n  \n```';
    const { api, app, entries } = await start(replying(reply));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 空着' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual(['sendRichMessage']);
    expect(api.delivered).toMatchObject([{ kind: 'rich', replyTo: id, footer }]);
    expect(api.delivered[0]?.rich).toEqual({
      blocks: [
        { type: 'paragraph', text: '#' },
        { type: 'paragraph', text: '正文' },
        { type: 'paragraph', text: '```py\n```' },
        { type: 'paragraph', text: '# [](https://a.com)' },
        { type: 'pre', text: '  ' },
        { type: 'divider' },
        { type: 'paragraph', text: { type: 'subscript', text: footer } },
      ],
    });
    expect(entries.filter((e) => e.msg === 'telegram.rich_fallback')).toEqual([]);
  });

  it('假接口照真接口：一个字都没有的标题、代码块，空的公式，标题的 size 不对，整条只有分隔线都拒收；空段落、空的加粗、字是空的链接照收', async () => {
    const { app } = await start(replying());
    await app.caughtUp;
    const post = (blocks: unknown[]) => postRich(app, blocks);
    const contentRequired = 'rejected: Bad Request: RICH_MESSAGE_CONTENT_REQUIRED';
    const mathRequired = 'rejected: Bad Request: RICH_MESSAGE_MATH_SOURCE_REQUIRED';
    const badSize = 'rejected: Bad Request: invalid section heading size specified';
    const heading = (text: unknown, size = 1) => ({ type: 'heading', text, size });
    const pre = (text: unknown) => ({ type: 'pre', text });
    const paragraph = (text: unknown) => ({ type: 'paragraph', text });
    const formula = (expression: string) => ({ type: 'mathematical_expression', expression });
    const link = { type: 'url', text: '', url: 'https://a.com/' };

    // 标题、代码块里一个字都没有：空字符串、空数组、只有一个空的加粗、字是空的链接
    for (const empty of ['', [], { type: 'bold', text: '' }, ['', link]]) {
      expect({ empty, result: await post([heading(empty)]) }).toEqual({
        empty,
        result: contentRequired,
      });
      expect({ empty, result: await post([pre(empty)]) }).toEqual({
        empty,
        result: contentRequired,
      });
    }
    // 在引用、列表里的也一样
    expect(await post([{ type: 'blockquote', blocks: [heading('')] }])).toBe(contentRequired);
    // 只有空格、只有换行的，标题里只有一个行内公式的照收
    expect(await post([heading(' ')])).toBe('ok');
    expect(await post([pre('\n')])).toBe('ok');
    expect(await post([heading(formula('x'))])).toBe('ok');
    // 公式（块公式、行内公式）的内容是空字符串；只有空格的照收
    expect(await post([formula('')])).toBe(mathRequired);
    expect(await post([paragraph(['a', formula('')])])).toBe(mathRequired);
    expect(await post([formula(' ')])).toBe('ok');
    expect(await post([paragraph(formula(' '))])).toBe('ok');
    // 标题的 size 不在 1 到 6
    expect(await post([heading('x', 0)])).toBe(badSize);
    expect(await post([heading('x', 7)])).toBe(badSize);
    expect(await post([heading('x', 1), heading('x', 6)])).toBe('ok');
    // 照收的空东西
    const cell = { align: 'left', valign: 'top' };
    for (const blocks of [
      [paragraph('')],
      [paragraph([])],
      [paragraph({ type: 'bold', text: '' })],
      [paragraph({ type: 'code', text: '' })],
      [paragraph(link)],
      [{ type: 'blockquote', blocks: [paragraph('')] }],
      [{ type: 'list', items: [{ blocks: [paragraph('')] }] }],
      [{ type: 'table', cells: [[{ ...cell, text: '' }, cell]] }],
      [{ type: 'table', cells: [[{ ...cell, text: '表头', is_header: true }]] }],
    ]) {
      expect({ blocks, result: await post(blocks) }).toEqual({ blocks, result: 'ok' });
    }

    // 整条只有分隔线（一条、几条都是）：没有内容
    const divider = { type: 'divider' };
    expect(await post([divider])).toBe('rejected: Bad Request: RICH_MESSAGE_EMPTY');
    expect(await post([divider, divider])).toBe('rejected: Bad Request: RICH_MESSAGE_EMPTY');
    // 分隔线加一个空段落、分隔线加尾部的两块、只有一个块公式、只有一个空引用；引用、列表项里只有一条分隔线
    for (const blocks of [
      [divider, paragraph('')],
      [divider, divider, paragraph({ type: 'subscript', text: footer })],
      [formula('x')],
      [{ type: 'blockquote', blocks: [paragraph('')] }],
      [paragraph('前'), { type: 'blockquote', blocks: [divider] }, paragraph('后')],
      [paragraph('前'), { type: 'list', items: [{ blocks: [divider] }] }, paragraph('后')],
    ]) {
      expect({ blocks, result: await post(blocks) }).toEqual({ blocks, result: 'ok' });
    }
  });

  it('尾部关着、回复只有分隔线：假接口拒收（RICH_MESSAGE_EMPTY），改发原文的普通消息；日志没有正文', async () => {
    const reply = '---\n\n***';
    const { api, app, entries } = await start(replying(reply), { usage: false });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 画条线' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual(['sendRichMessage', 'sendMessage']);
    expect(shown(api)).toEqual([{ kind: 'plain', text: reply, replyTo: id }]);
    expect(entries.filter((e) => e.msg === 'telegram.rich_fallback')).toMatchObject([
      { fields: { reason: 'rejected', error: { message: 'Bad Request: RICH_MESSAGE_EMPTY' } } },
    ]);
    expect(JSON.stringify(entries)).not.toContain('***');
  });

  it('假接口照真接口守上限：字数（按字数）、块数、层数、表格的列数、空的、不认识的块都拒收', async () => {
    const { app } = await start(replying());
    await app.caughtUp;
    const post = (blocks: unknown[]) => postRich(app, blocks);
    const paragraph = (text: string) => ({ type: 'paragraph', text });
    const nested = (n: number): unknown =>
      n === 0 ? paragraph('x') : { type: 'blockquote', blocks: [nested(n - 1)] };
    const row = (n: number) =>
      Array.from({ length: n }, () => ({ text: 'x', align: 'left', valign: 'top' }));

    expect(await post([paragraph('a'.repeat(32_768))])).toBe('ok');
    expect(await post([paragraph('a'.repeat(32_768)), paragraph('b')])).toBe(
      'rejected: Bad Request: RICH_MESSAGE_TEXT_TOO_LONG',
    );
    // 按字数：32768 个 emoji 是 32768 个字（我们自己数的时候按码元，算 65536）
    expect(await post([paragraph('😀'.repeat(32_768))])).toBe('ok');
    expect(await post(Array.from({ length: 500 }, () => paragraph('x')))).toBe('ok');
    expect(await post(Array.from({ length: 501 }, () => paragraph('x')))).toBe(
      'rejected: Bad Request: RICH_MESSAGE_BLOCKS_TOO_MANY',
    );
    expect(
      await post([
        { type: 'list', items: Array.from({ length: 250 }, () => ({ blocks: [paragraph('x')] })) },
      ]),
    ).toBe('rejected: Bad Request: RICH_MESSAGE_BLOCKS_TOO_MANY');
    expect(await post([nested(15)])).toBe('ok');
    expect(await post([nested(16)])).toBe('rejected: Bad Request: RICH_MESSAGE_DEPTH_INVALID');
    // 层数：真接口试过的边界，收的照样收，不收的照样不收
    for (const { name, block, accepted, rejected } of depthProbes) {
      expect({ name, result: await post([block(accepted)]) }).toEqual({ name, result: 'ok' });
      expect({ name, result: await post([block(rejected)]) }).toEqual({
        name,
        result: 'rejected: Bad Request: RICH_MESSAGE_DEPTH_INVALID',
      });
    }
    // 层数看最深的那个块，不是几个块加起来
    expect(await post([nested(15), nested(15), paragraph('x')])).toBe('ok');
    expect(await post([{ type: 'table', cells: [row(20)] }])).toBe('ok');
    expect(await post([{ type: 'table', cells: [row(21)] }])).toBe(
      'rejected: Bad Request: RICH_MESSAGE_TABLE_COLS_TOO_MANY',
    );
    expect(await post([])).toBe('rejected: Bad Request: RICH_MESSAGE_EMPTY');
    expect(await post([{ type: 'x' }])).toBe(
      'rejected: Bad Request: can\'t parse InputRichBlock: type "x" is unsupported',
    );
    expect(await post([{ type: 'paragraph', text: { type: 'underline', text: 'x' } }])).toBe(
      "rejected: Bad Request: can't parse InputRichBlock: Unsupported rich text type",
    );
    expect(await post([{ type: 'table', cells: [[{ text: 'x' }]] }])).toMatch(/^rejected: /);
  });

  it('富文本、尾部都关着：只有 sendMessage，请求里没有 entities', async () => {
    const { api, app } = await start(replying('你好呀'), { rich: false, usage: false });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    expect(api.calls.map((call) => call.method)).not.toContain('sendRichMessage');
    expect(sends(api)).toEqual([
      {
        method: 'sendMessage',
        token: testToken,
        body: {
          chat_id: String(group.id),
          text: '你好呀',
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      },
    ]);
    expect(shown(api)).toEqual([{ kind: 'plain', text: '你好呀', replyTo: id }]);
  });

  it('富文本开着、尾部关着：sendRichMessage 里只有正文的一个段落', async () => {
    const { api, app } = await start(replying('你好呀'), { usage: false });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    expect(sends(api).map((call) => [call.method, call.body])).toEqual([
      [
        'sendRichMessage',
        {
          chat_id: String(group.id),
          rich_message: paragraph('你好呀'),
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      ],
    ]);
    expect(api.delivered[0]?.footer).toBeUndefined();
  });

  it('富文本关着、尾部开着：sendMessage 的文字是正文、空行、尾部，entities 把尾部标成斜体（正文有中文、emoji 时 offset 也对）', async () => {
    const clock = { ms: 0 };
    const reply = '好的 👍🏽 **原样** 𝒳';
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        clock.ms += 3200;
        return replying(reply).doStream(options);
      },
    });
    const { api, app } = await start(model, { rich: false, clock });

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    const line = '输入 1 · 输出 1 · 3.2s';
    expect(sends(api)).toEqual([
      {
        method: 'sendMessage',
        token: testToken,
        body: {
          chat_id: String(group.id),
          text: `${reply}\n\n${line}`,
          // 正文 17 个 UTF-16 码元（👍、🏽、𝒳 各 2 个）加空行的 2 个
          entities: [{ type: 'italic', offset: 19, length: line.length }],
          reply_parameters: { message_id: id, allow_sending_without_reply: true },
        },
      },
    ]);
    expect(shown(api)).toEqual([{ kind: 'plain', text: reply, replyTo: id }]);
    expect(api.delivered[0]?.footer).toBe(line);
  });

  it('改群名：会话标题更新，下一段用新标题', async () => {
    const { api, storage } = await start(replying());
    api.push({ chat: group, from: alice, text: '改个名' });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);

    api.push({ chat: { ...group, title: '新读书会' }, from: alice, new_chat_title: '新读书会' });
    await waitUntil(
      async () =>
        (await storage.findConversation('telegram', String(group.id)))?.title === '新读书会',
    );

    // 服务消息不记录
    expect(await historyOf(storage, group.id)).toHaveLength(1);
  });

  it('私聊会话的标题为「与 显示名 的私聊」', async () => {
    const { api, app, storage } = await start(replying('好'));

    api.push({ chat: privateWith(alice), from: alice, text: '在吗' });
    await delivered(api);
    await app.bot.idle();

    expect((await storage.findConversation('telegram', String(alice.id)))?.title).toBe(
      '与 Alice Liddell 的私聊',
    );
  });

  it('同一批里 /命令 与普通消息（两条派发路径）也按顺序记录', async () => {
    const { api, storage } = await start(replying());
    const command = { type: 'bot_command', offset: 0, length: 5 };

    api.push(
      { chat: group, from: alice, text: '/help', entities: [command] },
      { chat: group, from: bob, text: '普通的一句' },
      { chat: group, from: alice, text: '/list', entities: [command] },
      { chat: group, from: bob, text: '又一句' },
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 4);

    expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
      '/help',
      '普通的一句',
      '/list',
      '又一句',
    ]);
  });

  it('同一批里的多条消息按顺序记录', async () => {
    const { api, app, storage } = await start(replying('好'));

    api.push(
      { chat: group, from: alice, text: '一' },
      { chat: group, from: bob, text: '@nori_test_bot 二' },
      { chat: group, from: alice, text: '三' },
      { chat: group, from: bob, text: '四' },
    );
    await delivered(api);
    await app.bot.idle();

    // 回复排在它开始生成时看到的最后一条之后，与后两条的先后取决于时机，这里只看用户消息
    const history = await historyOf(storage, group.id);
    expect(history.filter((m) => m.role === 'user').map((m) => m.text)).toEqual([
      '一',
      '@nori_test_bot 二',
      '三',
      '四',
    ]);
  });

  it('不让 SDK 另存线程历史，也不缓存收发的消息（SDK 升级使覆盖失效时这里会失败）', async () => {
    const state = createMemoryState();
    const listKeys: string[] = [];
    const appendToList = state.appendToList.bind(state);
    state.appendToList = async (key, ...rest) => {
      listKeys.push(key);
      return appendToList(key, ...rest);
    };
    const { api, app } = await start(replying('好'), { state });

    api.push(
      { chat: group, from: alice, text: '先说一句' },
      { chat: group, from: bob, text: 'nori 在吗' },
    );
    await delivered(api);
    await app.bot.idle();

    // 线程历史经 state.appendToList 写入；消息缓存是适配器里的私有 Map
    expect(listKeys).toEqual([]);
    const { messageCache } = app.adapter as unknown as { messageCache: Map<string, unknown> };
    expect(messageCache.size).toBe(0);
  });

  it('连接状态：拉取更新成功后为连上；Bot API 不通时为断开', async () => {
    const { api, app } = await start(replying('好'));

    await app.caughtUp;
    expect(app.adapter.connected).toBe(true);

    await api.close();
    await waitUntil(() => !app.adapter.connected);
  });

  it('长轮询没有回音（连接半路断了）：等待时间加余量以后报错，换一条新的连接重新拉取，之后照常收消息', async () => {
    const { api, app, entries } = await start(replying('还在'), {
      timeouts: { pollGraceMs: 300 },
    });
    await app.caughtUp;
    expect(app.adapter.connected).toBe(true);

    // 下一次长轮询（等待时间 1 秒）没有回音
    api.hang('getUpdates');
    const hungAt = api.requests.length;
    await waitUntil(() => !app.adapter.connected, 4000);
    const failed = entries.find(
      (entry) =>
        entry.msg === 'chat.warn' && entry.fields.detail === 'Telegram polling request failed',
    );
    expect(failed).toBeDefined();
    // 重试以后连上（断开期间的拉取不长轮询），用的是新的连接
    await waitUntil(() => app.adapter.connected, 4000);
    const polls = api.requests.slice(hungAt).filter((request) => request.method === 'getUpdates');
    expect(polls.length).toBeGreaterThanOrEqual(2);
    expect(polls[1]!.connection).not.toBe(polls[0]!.connection);

    const [trigger] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api, 1, 5000);
    expect(api.delivered[0]!.replyTo).toBe(trigger);
  });

  it('发字没有回音：requestMs 以后失败，记 telegram.send_failed，这一轮照常结束；下一轮照常发出', async () => {
    const { api, app, entries } = await start(replying('第一句', '第二句'), {
      rich: false,
      usage: false,
      timeouts: { requestMs: 300 },
    });
    api.hang('sendMessage');

    api.push({ chat: group, from: alice, text: 'nori 一' });
    await waitUntil(() => entries.some((entry) => entry.msg === 'telegram.send_failed'), 4000);
    await app.bot.idle();
    expect(entries.find((entry) => entry.msg === 'telegram.send_failed')?.fields).toMatchObject({
      method: 'sendMessage',
      error: {
        type: 'NetworkError',
        message: 'Network error calling Telegram sendMessage',
        // 底下是 undici 等响应头超时
        cause: [
          {
            type: 'HeadersTimeoutError',
            code: 'UND_ERR_HEADERS_TIMEOUT',
            message: expect.any(String),
          },
        ],
      },
    });
    expect(JSON.stringify(entries)).not.toContain(testToken);
    expect(api.delivered).toEqual([]);

    api.push({ chat: group, from: alice, text: 'nori 二' });
    await delivered(api, 1, 4000);
    expect(api.delivered.map(({ text }) => text)).toEqual(['第二句']);
  });

  it('「正在输入」没有回音时，回复的字照常马上发出（各用各的连接）；它自己超时以后记一行 telegram.send_failed', async () => {
    const { api, app, entries } = await start(replying('马上就到'), {
      rich: false,
      usage: false,
      timeouts: { requestMs: 1500 },
    });
    api.hang('sendChatAction');

    const pushedAt = Date.now();
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api, 1, 4000);
    expect(Date.now() - pushedAt).toBeLessThan(1500);
    await app.bot.idle();
    await waitUntil(
      () =>
        entries.some(
          (entry) =>
            entry.msg === 'telegram.send_failed' && entry.fields.method === 'sendChatAction',
        ),
      4000,
    );
    // 发送的状态的失败同样记下底层错误的类别
    expect(
      entries.find(
        (entry) => entry.msg === 'telegram.send_failed' && entry.fields.method === 'sendChatAction',
      )?.fields.error,
    ).toMatchObject({
      type: 'NetworkError',
      cause: [{ type: 'HeadersTimeoutError', code: 'UND_ERR_HEADERS_TIMEOUT' }],
    });
  });

  it('照片与静态贴纸下载后以图片交给模型；语音、没有缩略图的动态贴纸、PDF 记成占位', async () => {
    const model = replying('看到了');
    const { api, app, storage } = await start(model);
    for (const id of ['photo-s', 'photo-m', 'photo-l'])
      api.addFile(id, imageBytes('image/jpeg', id));
    api.addFile('sticker', imageBytes('image/webp', 'sticker'));
    api.addFile('pdf', new TextEncoder().encode('%PDF-1.7'));

    api.push(
      {
        chat: group,
        from: alice,
        caption: 'nori 看看这张',
        photo: [
          { file_id: 'photo-s', width: 90, height: 68 },
          { file_id: 'photo-l', width: 2560, height: 1920 },
          { file_id: 'photo-m', width: 1280, height: 960 },
        ],
      },
      { chat: group, from: bob, sticker: { file_id: 'sticker', emoji: '👍' } },
      { chat: group, from: bob, voice: { file_id: 'voice', duration: 5 } },
      { chat: group, from: alice, sticker: { file_id: 'anim', emoji: '😀', is_animated: true } },
      {
        chat: group,
        from: alice,
        document: { file_id: 'pdf', file_name: '报告.pdf', mime_type: 'application/pdf' },
      },
    );
    await delivered(api);
    await app.bot.idle();

    expect(promptFiles(model, 0)).toEqual(['image/jpeg', 'image/webp']);
    expect(api.downloads).toEqual(['files/photo-m', 'files/sticker']);
    expect(await historyOf(storage, group.id)).toEqual([
      { role: 'user', text: 'nori 看看这张' },
      { role: 'user', text: '' },
      { role: 'user', text: '[语音 0:05]' },
      { role: 'user', text: '[贴纸 😀]' },
      { role: 'user', text: '[文件 报告.pdf]' },
      { role: 'assistant', text: '看到了' },
    ]);
    expect(await filesOf(storage, group.id)).toEqual([1, 1, 0, 0, 0, 0]);
  });

  it('动态、视频贴纸：缩略图以图片交给模型，标明是贴纸；下载失败、不是图片时记占位，日志照报；编辑不清掉占位', async () => {
    const model = replying('看到了');
    const { api, app, storage, entries } = await start(model);
    api.addFile('thumb-a', imageBytes('image/webp', 'thumb-a'));
    api.addFile('thumb-v', imageBytes('image/jpeg', 'thumb-v'));
    api.addFile('text', new TextEncoder().encode('不是图片'));
    const sticker = (file_id: string, emoji: string, video = false) => ({
      file_id: `original-${file_id}`,
      emoji,
      ...(video ? { is_video: true } : { is_animated: true }),
      thumbnail: { file_id, width: 128, height: 128 },
    });
    const ids = api.push(
      { chat: group, from: bob, sticker: sticker('thumb-a', '😀') },
      { chat: group, from: bob, sticker: sticker('thumb-v', '👋', true) },
      { chat: group, from: bob, sticker: sticker('gone', '😢') },
      { chat: group, from: bob, sticker: sticker('text', '🐱', true) },
      { chat: group, from: alice, text: 'nori 看看' },
    );
    await delivered(api);
    await app.bot.idle();

    expect(promptFiles(model, 0)).toEqual(['image/webp', 'image/jpeg']);
    expect(api.downloads).toEqual(['files/thumb-a', 'files/thumb-v', 'files/text']);
    const history = [
      { role: 'user', text: '' },
      { role: 'user', text: '' },
      { role: 'user', text: '[贴纸 😢]' },
      { role: 'user', text: '[贴纸 🐱]' },
      { role: 'user', text: 'nori 看看' },
      { role: 'assistant', text: '看到了' },
    ];
    expect(await historyOf(storage, group.id)).toEqual(history);
    const info = await storage.findConversation('telegram', String(group.id));
    const messages = await (await storage.openConversation(info!.id)).list();
    expect(
      messages.map((message) => message.metadata?.stickers?.map(({ emoji }) => emoji)),
    ).toEqual([['😀'], ['👋'], undefined, undefined, undefined, undefined]);
    const logged = (msg: string) => entries.filter((entry) => entry.msg === msg);
    expect(logged('telegram.download_failed').map(({ fields }) => fields.kind)).toEqual([
      'sticker',
    ]);
    expect(logged('telegram.image_rejected').map(({ fields }) => fields.kind)).toEqual(['sticker']);

    // Telegram 对没改过的消息也可能报编辑：有图的不多出占位，没有图的占位还在
    api.pushEdit({
      chat: group,
      from: bob,
      message_id: ids[0]!,
      sticker: sticker('thumb-a', '😀'),
    });
    api.pushEdit({ chat: group, from: bob, message_id: ids[2]!, sticker: sticker('gone', '😢') });
    await waitUntil(() => logged('telegram.edited').length === 2);
    expect(await historyOf(storage, group.id)).toEqual(history);
    expect(await filesOf(storage, group.id)).toEqual([1, 1, 0, 0, 0, 0]);
  });

  it('动态、视频贴纸的原文件存进文件存储，地址记在消息上；没下载到时消息照记、日志报一行；发给模型的请求和没有原文件时逐字节相同', async () => {
    // 几次各起一套，消息的时间写死，请求才比得了
    const date = Math.floor(Date.now() / 1000);
    async function run(originals: boolean) {
      const model = replying('看到了');
      const { api, app, storage, fileStore, entries } = await start(model);
      api.addFile('thumb-a', imageBytes('image/webp', 'thumb-a'));
      api.addFile('thumb-v', imageBytes('image/webp', 'thumb-v'));
      if (originals) {
        api.addFile('tgs', imageBytes('application/x-tgsticker', 'tgs'));
        api.addFile('webm', imageBytes('video/webm', 'webm'));
      } else {
        // 一个取不到，一个内容不对
        api.addFile('webm', new TextEncoder().encode('不是视频'));
      }
      api.push(
        {
          chat: group,
          from: bob,
          date,
          sticker: {
            file_id: 'tgs',
            emoji: '😀',
            is_animated: true,
            thumbnail: { file_id: 'thumb-a' },
          },
        },
        {
          chat: group,
          from: bob,
          date,
          sticker: { file_id: 'webm', is_video: true, thumbnail: { file_id: 'thumb-v' } },
        },
        { chat: group, from: alice, date, text: 'nori 看看' },
      );
      await delivered(api);
      await app.bot.idle();
      const info = await storage.findConversation('telegram', String(group.id));
      const messages = await (await storage.openConversation(info!.id)).list();
      return {
        prompts: model.doStreamCalls.map((call) => call.prompt),
        stickers: messages.slice(0, 2).map((message) => message.metadata!.stickers![0]!),
        read: async (url: string) => tagOf((await fileStore.read(url))!),
        failed: entries
          .filter((entry) => entry.msg === 'telegram.sticker_motion_failed')
          .map(({ level, fields }) => ({ level, reason: fields.reason })),
      };
    }

    const on = await run(true);
    expect(on.stickers.map(({ motion }) => motion?.split('.').at(-1))).toEqual(['tgs', 'webm']);
    expect(await Promise.all(on.stickers.map(({ motion }) => on.read(motion!)))).toEqual([
      'tgs',
      'webm',
    ]);
    expect(await Promise.all(on.stickers.map(({ url }) => on.read(url)))).toEqual([
      'thumb-a',
      'thumb-v',
    ]);
    expect(on.failed).toEqual([]);

    const off = await run(false);
    expect(off.stickers).toEqual(
      on.stickers.map(({ url, emoji }) => (emoji === undefined ? { url } : { url, emoji })),
    );
    expect(off.failed).toEqual([
      { level: 'warn', reason: 'download' },
      { level: 'warn', reason: 'mismatch' },
    ]);
    expect(on.prompts).toHaveLength(1);
    expect(on.prompts).toEqual(off.prompts);
  });

  it('动态、视频贴纸被报编辑：贴纸标记（连同原文件的地址）、图和正文都不变，不重新下载，原文件还在', async () => {
    const { api, storage, fileStore, entries } = await start(replying('不该回复'));
    api.addFile('thumb-a', imageBytes('image/webp', 'thumb-a'));
    api.addFile('thumb-v', imageBytes('image/webp', 'thumb-v'));
    api.addFile('tgs', imageBytes('application/x-tgsticker', 'tgs'));
    api.addFile('webm', imageBytes('video/webm', 'webm'));
    const animated = {
      file_id: 'tgs',
      emoji: '😀',
      is_animated: true,
      thumbnail: { file_id: 'thumb-a' },
    };
    const video = { file_id: 'webm', is_video: true, thumbnail: { file_id: 'thumb-v' } };
    const ids = api.push(
      { chat: group, from: bob, sticker: animated },
      { chat: group, from: bob, sticker: video },
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 2);
    const list = async () => {
      const info = await storage.findConversation('telegram', String(group.id));
      return (await storage.openConversation(info!.id)).list();
    };
    const before = await list();
    const downloads = [...api.downloads];

    api.pushEdit({ chat: group, from: bob, message_id: ids[0]!, sticker: animated });
    // 编辑里没带缩略图的也一样
    api.pushEdit({
      chat: group,
      from: bob,
      message_id: ids[1]!,
      sticker: { file_id: 'webm', is_video: true },
    });
    await waitUntil(() => entries.filter((e) => e.msg === 'telegram.edited').length === 2);

    const after = await list();
    expect(after.map((message) => message.metadata?.editedAt !== undefined)).toEqual([true, true]);
    expect(after.map((message) => message.metadata?.stickers)).toEqual(
      before.map((message) => message.metadata?.stickers),
    );
    const motions = after.map((message) => message.metadata!.stickers![0]!.motion!);
    expect(
      await Promise.all(motions.map(async (url) => tagOf((await fileStore.read(url))!))),
    ).toEqual(['tgs', 'webm']);
    expect(after.map((message) => message.parts)).toEqual(before.map((message) => message.parts));
    expect(api.downloads).toEqual(downloads);
  });

  it('静态贴纸交给核心时标明是贴纸，连同自带的 emoji（没有时不带），存在消息上、重开库读得到；没有缩略图的动态贴纸记占位', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'luoli-telegram-sticker-'));
    running.push(() => rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'luoli.db');
    const storage = openSqliteStorage(path);
    running.push(async () => storage.close());
    const { api } = await start(replying('不该回复'), { storage });
    api.addFile('laugh', imageBytes('image/webp', 'laugh'));
    api.addFile('plain', imageBytes('image/webp', 'plain'));
    api.addFile('photo', imageBytes('image/jpeg', 'photo'));
    api.push(
      { chat: group, from: alice, sticker: { file_id: 'laugh', emoji: '😂' } },
      { chat: group, from: bob, sticker: { file_id: 'plain' } },
      { chat: group, from: bob, sticker: { file_id: 'anim', emoji: '😀', is_animated: true } },
      {
        chat: group,
        from: alice,
        caption: '照片',
        photo: [{ file_id: 'photo', width: 90, height: 68 }],
      },
    );
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 4);

    const reopened = openSqliteStorage(path);
    running.push(async () => reopened.close());
    const info = await reopened.findConversation('telegram', String(group.id));
    const messages = await (await reopened.openConversation(info!.id)).list();
    const urls = messages.map((message) =>
      message.parts.flatMap((part) => (part.type === 'file' ? [part.url] : [])),
    );
    expect(messages.map((message) => message.metadata?.stickers)).toEqual([
      [{ url: urls[0]![0], emoji: '😂' }],
      [{ url: urls[1]![0] }],
      undefined,
      undefined,
    ]);
    expect(urls.map((list) => list.length)).toEqual([1, 1, 0, 1]);
    expect(await historyOf(reopened, group.id)).toEqual([
      { role: 'user', text: '' },
      { role: 'user', text: '' },
      { role: 'user', text: '[贴纸 😀]' },
      { role: 'user', text: '照片' },
    ]);
  });

  describe('收到的富文本消息', () => {
    /** 一条富文本消息（适配器的类型比文档旧，这里照文档写） */
    const rich = (...blocks: RichBlock[]) => ({ blocks }) as unknown as TelegramRaw['rich_message'];
    const photoBlock = (id: string, caption: string): RichBlock => ({
      type: 'photo',
      photo: [
        { file_id: `${id}-s`, file_unique_id: `${id}1`, width: 90, height: 60 },
        { file_id: id, file_unique_id: `${id}2`, width: 1280, height: 853 },
        { file_id: `${id}-l`, file_unique_id: `${id}3`, width: 2560, height: 1706 },
      ],
      caption: { text: caption },
    });
    const content = (photoCaption: string, words: string) =>
      rich(
        { type: 'heading', text: '周末', size: 2 },
        { type: 'paragraph', text: [words, { type: 'bold', text: '看看' }] },
        photoBlock('rich-photo', photoCaption),
      );
    /** 历史里的消息：正文、附件数、编辑时间 */
    const stored = async (storage: Storage) => {
      const info = await storage.findConversation('telegram', String(group.id));
      if (!info) return [];
      return (await (await storage.openConversation(info.id)).list()).map((message) => ({
        role: message.role,
        text: message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''),
        files: message.parts.filter((part) => part.type === 'file').length,
        edited: message.metadata?.editedAt !== undefined,
      }));
    };

    it('带照片、带唤醒词的：历史里是转出来的文字和图片，模型看到图片；洛璃回复，引用这条', async () => {
      const model = replying('看到了');
      const { api, app, storage } = await start(model);
      api.addFile('rich-photo', imageBytes('image/jpeg', 'rich-photo'));

      const [id] = api.push({ chat: group, from: alice, rich_message: content('海边', 'nori ') });
      await delivered(api);
      await app.bot.idle();

      expect(api.downloads).toEqual(['files/rich-photo']);
      expect(promptFiles(model, 0)).toEqual(['image/jpeg']);
      expect(await stored(storage)).toEqual([
        { role: 'user', text: '## 周末\n\nnori **看看**\n\n[图片] 海边', files: 1, edited: false },
        { role: 'assistant', text: '看到了', files: 0, edited: false },
      ]);
      expect(api.delivered).toMatchObject([{ kind: 'rich', text: '看到了', replyTo: id }]);
    });

    it('编辑：历史里的正文换成新转出来的文字，记编辑时间；不触发，不再下载', async () => {
      const model = replying('不该出现');
      const { api, storage, entries } = await start(model);
      api.addFile('rich-photo', imageBytes('image/jpeg', 'rich-photo'));

      const [id] = api.push({ chat: group, from: alice, rich_message: content('海边', '大家 ') });
      await waitUntil(async () => (await stored(storage)).length === 1);
      api.pushEdit({
        message_id: id!,
        chat: group,
        from: alice,
        rich_message: content('山上', 'nori 改过的 '),
      });
      await waitUntil(() => entries.some((e) => e.msg === 'telegram.edited'));
      await sleep(100);

      expect(await stored(storage)).toEqual([
        {
          role: 'user',
          text: '## 周末\n\nnori 改过的 **看看**\n\n[图片] 山上',
          files: 1,
          edited: true,
        },
      ]);
      expect(api.downloads).toEqual(['files/rich-photo']);
      expect(sends(api)).toEqual([]);
      expect(model.doStreamCalls).toHaveLength(0);
    });

    it('白名单外的群发的：不记录、不下载', async () => {
      const { api, storage, entries } = await start(replying());
      api.addFile('rich-photo', imageBytes('image/jpeg', 'rich-photo'));

      api.push({ chat: otherGroup, from: alice, rich_message: content('海边', 'nori ') });
      await waitUntil(() => entries.some((e) => e.msg === 'telegram.ignored'));

      expect(await storage.findConversation('telegram', String(otherGroup.id))).toBeUndefined();
      expect(api.downloads).toEqual([]);
      expect(api.calls.filter((call) => call.method === 'getFile')).toEqual([]);
    });
  });

  it('转发的消息加评论（ADR-0020）：发给模型的请求里转发的那条带着转发的属性，评论没有；回复洛璃的消息写 reply_to="你"', async () => {
    const model = replying('看到了', '明天也有雨');
    const { api, app } = await start(model);
    const chat = privateWith(alice);
    const date = Math.floor(Date.now() / 1000) - 3600;
    /** 第 index 次请求里各条用户消息的文字 */
    const userTexts = (index: number) =>
      (model.doStreamCalls[index]?.prompt ?? []).flatMap((m) =>
        m.role === 'user' && typeof m.content !== 'string'
          ? [m.content.map((part) => (part.type === 'text' ? part.text : '')).join('')]
          : [],
      );

    api.push(
      {
        chat,
        from: alice,
        text: '频道里的一条',
        forward_origin: {
          type: 'channel',
          date,
          chat: { id: -1009, type: 'channel', title: '某频道' },
          message_id: 5,
        },
      } as Parameters<FakeTelegram['push']>[0],
      { chat, from: alice, text: '你怎么看' },
    );
    await delivered(api);
    await app.bot.idle();

    expect(model.doStreamCalls).toHaveLength(1);
    expect(userTexts(0)).toEqual([
      expect.stringMatching(
        /^<message from="Alice Liddell" uid="11" time="[^"]+" forward_from="某频道" forward_type="channel" forward_time="[^"]+">\n频道里的一条\n<\/message>$/,
      ),
      expect.stringMatching(
        /^<message from="Alice Liddell" uid="11" time="[^"]+">\n你怎么看\n<\/message>$/,
      ),
    ]);

    // 回复洛璃刚发的那条（就是发出去的那条富文本消息，带着用量的尾部）：bot 的身份来自 getMe，
    // 内容去掉了尾部
    const [reply] = api.delivered;
    expect(reply?.footer).toBeDefined();
    api.push({
      chat,
      from: alice,
      text: '那明天呢',
      reply_to_message: {
        message_id: reply!.messageId,
        date: Math.floor(Date.now() / 1000),
        chat,
        from: fakeBot,
        rich_message: reply!.rich,
      } as TelegramRaw,
    });
    await delivered(api, 2);
    await app.bot.idle();

    expect(userTexts(1).at(-1)).toMatch(
      /^<message from="Alice Liddell" uid="11" time="[^"]+" reply_to="你" reply_time="[^"]+" reply_text="看到了">\n那明天呢\n<\/message>$/,
    );
  });

  it('相册：适配器攒齐后合成一条消息、多张图，按原顺序；回复引用第一条；编辑第一条的说明文字改正文、图片不变', async () => {
    const model = replying('两张都看到了');
    const { api, app, storage, entries } = await start(model);
    api.addFile('a1', imageBytes('image/jpeg', 'a1'));
    api.addFile('a2', imageBytes('image/jpeg', 'a2'));
    const firstItem = {
      chat: group,
      from: alice,
      media_group_id: 'album-1',
      photo: [{ file_id: 'a1', width: 8, height: 8 }],
    };

    const secondItem = {
      chat: group,
      from: alice,
      media_group_id: 'album-1',
      photo: [{ file_id: 'a2', width: 8, height: 8 }],
    };

    const [first, second] = api.push({ ...firstItem, caption: 'nori 看看这组' }, secondItem);
    await delivered(api, 1, 8000);
    await app.bot.idle();

    expect(await historyOf(storage, group.id)).toEqual([
      { role: 'user', text: 'nori 看看这组' },
      { role: 'assistant', text: '两张都看到了' },
    ]);
    expect(await filesOf(storage, group.id)).toEqual([2, 0]);
    expect(api.downloads).toEqual(['files/a1', 'files/a2']);
    expect(promptFiles(model, 0)).toEqual(['image/jpeg', 'image/jpeg']);
    expect(api.delivered[0]?.replyTo).toBe(first);

    // 同一批里改了两条的说明：各条分别处理，不被当成一组攒起来只剩最后一条
    api.pushEdit({ ...firstItem, message_id: first!, caption: '改过的说明' });
    api.pushEdit({ ...secondItem, message_id: second!, caption: '第二条加的说明' });
    await waitUntil(
      () =>
        entries.some((e) => e.msg === 'telegram.edited') &&
        entries.some((e) => e.msg === 'telegram.edit_missing'),
      5000,
    );
    expect((await historyOf(storage, group.id))[0]?.text).toBe('改过的说明');
    expect(await filesOf(storage, group.id)).toEqual([2, 0]);
    expect(api.downloads).toHaveLength(2);
  }, 15_000);

  it('相册还没攒齐时改了其中一条：编辑单独处理（此时找不到），相册照样记录', async () => {
    const { api, storage, entries } = await start(replying());
    const item = (fileId: string) => ({
      chat: group,
      from: alice,
      media_group_id: 'album-2',
      photo: [{ file_id: fileId, width: 8, height: 8 }],
    });
    api.addFile('b1', imageBytes('image/jpeg', 'b1'));
    api.addFile('b2', imageBytes('image/jpeg', 'b2'));

    const [, second] = api.push({ ...item('b1'), caption: '原来的说明' }, item('b2'));
    api.pushEdit({ ...item('b2'), message_id: second!, caption: '马上改了' });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1, 8000);

    expect(await historyOf(storage, group.id)).toEqual([{ role: 'user', text: '原来的说明' }]);
    expect(await filesOf(storage, group.id)).toEqual([2]);
    expect(entries.map((e) => e.msg)).toContain('telegram.edit_missing');
  }, 10_000);

  it('文件头是 PNG、后面是乱码的图片被模型拒收：换成「[图片无法读取]」重试，正常回复；下一次请求里那里是占位', async () => {
    let reply = 0;
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const hasImage = prompt.some(
          (m) => Array.isArray(m.content) && m.content.some((part) => part.type === 'file'),
        );
        if (hasImage) {
          throw new APICallError({
            message: 'Bad Request',
            url: 'https://example.invalid/v1/chat/completions',
            requestBodyValues: {},
            statusCode: 400,
          });
        }
        return replying(['这张图打不开', '记得'][reply++] ?? '好').doStream({ prompt } as never);
      },
    });
    const { api, app, storage, entries } = await start(model);
    api.addFile('garbled', Uint8Array.from([...imageBytes('image/png', ''), 0xde, 0xad, 0xbe]));

    const [id] = api.push({
      chat: group,
      from: alice,
      document: { file_id: 'garbled', file_name: 'scan.png', mime_type: 'image/png' },
      caption: 'nori 看看这张',
    });
    await delivered(api);
    await app.bot.idle();
    api.push({ chat: group, from: bob, text: 'nori 刚才那张呢' });
    await delivered(api, 2);
    await app.bot.idle();

    expect(api.delivered).toMatchObject([{ text: '这张图打不开', replyTo: id }, { text: '记得' }]);
    expect(model.doStreamCalls).toHaveLength(3);
    expect(promptFiles(model, 0)).toEqual(['image/png']);
    expect(promptFiles(model, 2)).toEqual([]);
    // 那条消息在原来图片的位置是占位
    const [first] = model.doStreamCalls[2]!.prompt.filter((m) => m.role === 'user');
    expect(first?.content).toMatchObject([
      { type: 'text', text: expect.stringContaining('nori 看看这张') },
      { type: 'text', text: '[图片无法读取]' },
      { type: 'text', text: '</message>' },
    ]);
    expect(await filesOf(storage, group.id)).toEqual([1, 0, 0, 0]);
    expect(entries.filter((e) => e.msg === 'reply.image_fallback')).toHaveLength(1);
    expect(entries.filter((e) => e.level === 'error')).toEqual([]);
  });

  it('伪造的 .png（内容是文字）：记成「[文件 fake.png]」，不作为图片；这次和之后的请求都正常', async () => {
    const model = replying('看起来是个文件', '好的');
    const { api, app, storage, entries } = await start(model);
    api.addFile('fake', new TextEncoder().encode('这是一段文字，不是图片'));

    api.push({
      chat: group,
      from: alice,
      document: { file_id: 'fake', file_name: 'fake.png', mime_type: 'image/png', file_size: 33 },
      caption: 'nori 这个文件里是什么？',
    });
    await delivered(api);
    await app.bot.idle();
    api.push({ chat: group, from: bob, text: 'nori 还在吗' });
    await delivered(api, 2);
    await app.bot.idle();

    expect(api.downloads).toEqual(['files/fake']);
    expect(promptFiles(model, 0)).toEqual([]);
    expect(promptFiles(model, 1)).toEqual([]);
    expect(promptText(model, 1)).toContain('[文件 fake.png]');
    expect(api.delivered.map((message) => message.text)).toEqual(['看起来是个文件', '好的']);
    expect(await filesOf(storage, group.id)).toEqual([0, 0, 0, 0]);
    expect(entries.filter((e) => e.msg === 'telegram.image_rejected').map((e) => e.fields)).toEqual(
      [{ conversationId: expect.any(String), kind: 'document', size: 33 }],
    );
  });

  it('下载失败：记「[图片下载失败]」，warn 日志只有文件种类与大小，没有文件地址与 token', async () => {
    const { api, storage, entries } = await start(replying());
    api.addFile('broken', new Uint8Array([1]), { failing: true });

    api.push({
      chat: group,
      from: alice,
      photo: [{ file_id: 'broken', width: 8, height: 8, file_size: 1234 }],
    });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);

    expect(await historyOf(storage, group.id)).toEqual([{ role: 'user', text: '[图片下载失败]' }]);
    expect(entries.filter((e) => e.msg === 'telegram.download_failed')).toEqual([
      {
        level: 'warn',
        msg: 'telegram.download_failed',
        fields: { conversationId: expect.any(String), kind: 'photo', size: 1234 },
      },
    ]);
    const logged = JSON.stringify(entries);
    expect(logged).not.toContain(testToken);
    expect(logged).not.toContain('/file/');
  });

  describe('停机后重启的空闲补做', () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);

    /** 库里已有这个群的会话，最后一条消息在 5 小时前（超过默认的 240 分钟空闲时长） */
    async function storageWithOldMessage(): Promise<Storage> {
      const storage = createMemoryStorage();
      const id = await storage.createConversation({
        platform: 'telegram',
        platformConversationId: String(group.id),
        title: group.title,
      });
      await (
        await storage.openConversation(id)
      ).add({
        id: 'before-stop',
        role: 'user',
        metadata: {
          author: { id: String(alice.id), name: 'Alice Liddell' },
          createdAt: hoursAgo(5).toISOString(),
          platformMessageId: '1',
        },
        parts: [{ type: 'text', text: '停机前最后一句' }],
      });
      return storage;
    }

    async function segmentOf(storage: Storage) {
      const info = await storage.findConversation('telegram', String(group.id));
      return (await storage.openConversation(info!.id)).currentSegment();
    }

    it('有积压：积压第一条与停机前最后一条只隔 10 分钟，不切段、不发摘要', async () => {
      const storage = await storageWithOldMessage();
      const model = replying('不该有摘要');
      const { app, entries } = await start(model, {
        storage,
        backlog: (api) => {
          api.push({
            chat: group,
            from: bob,
            text: '停机期间说的',
            date: Math.floor(hoursAgo(5 - 10 / 60).getTime() / 1000),
          });
        },
      });

      await app.caughtUp;
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(model.doStreamCalls).toHaveLength(0);
      expect(await segmentOf(storage)).toMatchObject({ startSeq: 1, startReason: 'first' });
      expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
        '停机前最后一句',
        '停机期间说的',
      ]);
      // 积压里出现过的会话已经打开，补做时不再打开
      expect(entries.find((e) => e.msg === 'telegram.caught_up')?.fields).toEqual({ opened: 0 });
    });

    it('积压里只有相册：等相册攒齐、记录之后才补做，不按现在的时间多切一段（观察 G）', async () => {
      const storage = await storageWithOldMessage();
      const model = replying('不该有摘要');
      const date = Math.floor(hoursAgo(5 - 10 / 60).getTime() / 1000);
      const { app, entries } = await start(model, {
        storage,
        backlog: (api) => {
          api.addFile('g1', imageBytes('image/jpeg', 'g1'));
          api.addFile('g2', imageBytes('image/jpeg', 'g2'));
          api.push(
            {
              chat: group,
              from: bob,
              media_group_id: 'backlog-album',
              photo: [{ file_id: 'g1', width: 8, height: 8 }],
              caption: '停机期间的相册',
              date,
            },
            {
              chat: group,
              from: bob,
              media_group_id: 'backlog-album',
              photo: [{ file_id: 'g2', width: 8, height: 8 }],
              date,
            },
          );
          // 别的相册里某一条的编辑：不打开会话，补做不用等它
          api.pushEdit({
            message_id: 4000,
            chat: group,
            from: bob,
            media_group_id: 'older-album',
            photo: [{ file_id: 'g0', width: 8, height: 8 }],
            caption: '改过的旧说明',
          });
        },
      });

      await app.caughtUp;
      // 补做时相册已经记录
      expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
        '停机前最后一句',
        '停机期间的相册',
      ]);
      await sleep(100);

      expect(model.doStreamCalls).toHaveLength(0);
      expect(await segmentOf(storage)).toMatchObject({ startSeq: 1, startReason: 'first' });
      expect(entries.find((e) => e.msg === 'telegram.caught_up')?.fields).toEqual({ opened: 0 });
      expect(entries.map((e) => e.msg)).toContain('telegram.edit_missing');
    }, 10_000);

    it('没有积压：启动后照常按现在的时间补做空闲切段', async () => {
      const storage = await storageWithOldMessage();
      const model = replying('停机前的摘要');

      const { api, app, entries } = await start(model, { storage });
      await app.caughtUp;
      // 第一次拉取不长轮询，立即返回；之后照常长轮询
      await waitUntil(() => api.polls.length >= 2);
      expect(api.polls.slice(0, 2).map((poll) => poll.timeout)).toEqual([0, 1]);
      await waitUntil(async () => (await segmentOf(storage)).startReason === 'idle');

      expect(await segmentOf(storage)).toMatchObject({
        startSeq: 2,
        priorSummary: '停机前的摘要',
      });
      expect(entries.find((e) => e.msg === 'telegram.caught_up')?.fields).toEqual({ opened: 1 });
    });
  });
});

describe('指令（经过真的适配器）', () => {
  const entity = (text: string) => [{ type: 'bot_command', offset: 0, length: text.length }];
  /** 带 bot_command 实体的指令消息，和 Telegram 客户端发出的一样 */
  const command = (chat: TelegramChat, text: string) => ({
    chat,
    from: alice,
    text,
    entities: entity(text),
  });
  const menu = [
    { command: 'compact', description: '压缩上下文：之前的对话并成摘要' },
    { command: 'clear', description: '清空上下文：忘掉之前的对话，不能撤销' },
    { command: 'usage', description: '查看上下文的占用情况' },
  ];

  it('带 bot_command 实体的 /compact、/clear@本bot：群里和私聊里各恰好处理一次（只当指令，不当普通消息）', async () => {
    const model = replying('群里的摘要', '收到', '私聊的摘要');
    // 用量尾部关着：指令的提示是固定的一句（开着时画出上下文的大小，见下一条）
    const { api, app, storage, entries } = await start(model, { usage: false });
    const sent = () => sends(api).length;

    api.push({ chat: group, from: alice, text: '今天读到第三章' });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);
    const [groupCompact] = api.push(command(group, '/compact'));
    await waitUntil(() => sent() === 1);
    const [groupClear] = api.push(command(group, '/clear@nori_test_bot'));
    await waitUntil(() => sent() === 2);

    const [hello] = api.push({ chat: privateWith(alice), from: alice, text: '在吗' });
    await waitUntil(() => sent() === 3);
    const [privateCompact] = api.push(command(privateWith(alice), '/compact'));
    await waitUntil(() => sent() === 4);
    const [privateClear] = api.push(command(privateWith(alice), '/CLEAR@Nori_Test_Bot'));
    await waitUntil(() => sent() === 5);
    await app.bot.idle();
    await sleep(100);

    // 指令的提示是普通消息，洛璃的回复是富文本消息
    expect(
      api.delivered.map(({ kind, chatId, text, replyTo }) => ({ kind, chatId, text, replyTo })),
    ).toEqual([
      { kind: 'plain', chatId: String(group.id), text: '已压缩', replyTo: groupCompact },
      { kind: 'plain', chatId: String(group.id), text: '已清空上下文', replyTo: groupClear },
      { kind: 'rich', chatId: String(alice.id), text: '收到', replyTo: hello },
      { kind: 'plain', chatId: String(alice.id), text: '已压缩', replyTo: privateCompact },
      { kind: 'plain', chatId: String(alice.id), text: '已清空上下文', replyTo: privateClear },
    ]);
    expect(sends(api)).toHaveLength(5);
    // 指令的提示：请求体里只有聊天、文字、引用，没有格式标记
    const quote = (id: number | undefined) => ({
      message_id: id,
      allow_sending_without_reply: true,
    });
    expect(
      sends(api)
        .filter((call) => call.method === 'sendMessage')
        .map((call) => call.body),
    ).toEqual([
      { chat_id: String(group.id), text: '已压缩', reply_parameters: quote(groupCompact) },
      { chat_id: String(group.id), text: '已清空上下文', reply_parameters: quote(groupClear) },
      { chat_id: String(alice.id), text: '已压缩', reply_parameters: quote(privateCompact) },
      { chat_id: String(alice.id), text: '已清空上下文', reply_parameters: quote(privateClear) },
    ]);
    // 两次压缩、私聊里的一次回复；指令没有触发回复
    expect(model.doStreamCalls).toHaveLength(3);
    expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual(['今天读到第三章']);
    expect((await historyOf(storage, alice.id)).map((m) => m.text)).toEqual(['在吗', '收到']);
    expect(
      entries
        .filter((e) => e.msg === 'telegram.command')
        .map((e) => [e.fields.command, e.fields.result]),
    ).toEqual([
      ['compact', 'compacted'],
      ['clear', 'cleared'],
      ['compact', 'compacted'],
      ['clear', 'cleared'],
    ]);
    expect(entries.map((e) => e.msg)).not.toContain('telegram.handle_failed');
  });

  it('用量尾部开着：压缩、清空成功的提示经真的适配器发出，假接口照真的规则收下（富文本消息；富文本关着时是带格式标记的普通消息）', async () => {
    const model = replying('好', '群里的摘要');
    const { api, app, settings } = await start(model);

    api.push({ chat: group, from: alice, text: 'nori 今天读到第三章' });
    await delivered(api, 1);
    await app.bot.idle();
    const [compact] = api.push(command(group, '/compact'));
    await delivered(api, 2);
    settings.rich = false;
    const [clear] = api.push(command(group, '/clear'));
    await delivered(api, 3);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendRichMessage',
      'sendMessage',
    ]);
    const [, rich, plain] = api.delivered;
    expect(rich).toMatchObject({ kind: 'rich', chatId: String(group.id), replyTo: compact });
    expect(rich!.rich!.blocks.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'divider',
      'paragraph',
    ]);
    // 默认的模型（每次输入、输出各 1）：压缩前是那次回复的 1 个 token，摘要 1 个 token
    expect(rich!.text).toMatch(/^上下文已压缩\n\n压缩前 ━─────── 1\n\n压缩后 [━─]{8} [01]$/);
    expect(rich!.footer).toBe('2 条消息 → 摘要 1 · 阈值 300k · 0.0s');
    // 压缩以后的一段没有消息、只有摘要：清空是改写这一段，拿不到前后的数
    expect(plain).toMatchObject({
      kind: 'plain',
      chatId: String(group.id),
      replyTo: clear,
      text: '上下文已清空',
      footer: '移出之前的摘要',
      entities: [
        { type: 'bold', offset: 0, length: 6 },
        { type: 'italic', offset: 8, length: 7 },
      ],
    });
  });

  it('/usage 经真的适配器发出：有边框的表等几种块假接口照真的规则收下；富文本关着时是带格式标记的普通消息；还没有会话的聊天里是「本段尚无回复」', async () => {
    const model = replying('好');
    const { api, app, settings, storage } = await start(model, { usage: false });

    const [empty] = api.push(command(privateWith(alice), '/usage'));
    await delivered(api, 1);
    api.push({ chat: group, from: alice, text: 'nori 今天读到第三章' });
    await delivered(api, 2);
    await app.bot.idle();
    const [usage] = api.push(command(group, '/usage@nori_test_bot'));
    await delivered(api, 3);
    settings.rich = false;
    const [plain] = api.push(command(group, '/USAGE'));
    await delivered(api, 4);
    await app.bot.idle();

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendRichMessage',
      'sendRichMessage',
      'sendMessage',
    ]);
    const [first, , rich, last] = api.delivered;
    expect(first).toMatchObject({
      kind: 'rich',
      chatId: String(alice.id),
      replyTo: empty,
      text: '上下文\n\n本段尚无回复，下一次回复后可查看用量。',
    });
    expect(rich).toMatchObject({ kind: 'rich', chatId: String(group.id), replyTo: usage });
    expect(rich!.rich!.blocks.map((block) => block.type)).toEqual([
      'heading',
      'paragraph',
      'table',
      'divider',
      'paragraph',
    ]);
    // 默认的模型（每次输入 1 个 token）：各部分四舍五入以后是 0 或 1
    expect(rich!.text).toMatch(
      /^上下文 \d \/ 300k\n\n[━─]{8} 0%\n\n部分 \| token \| 占比\n人设 \| \d \| \d+%\n/,
    );
    expect(rich!.footer).toMatch(/^上次回复 \d\d:\d\d · 预计摘要时间 \d\d:\d\d$/);
    expect(last).toMatchObject({ kind: 'plain', chatId: String(group.id), replyTo: plain });
    expect(last!.text).toMatch(/^上下文 \d \/ 300k\n\n[━─]{8} 0%\n\n人设 \d（\d+%）\n/);
    expect(last!.entities!.map((entity) => entity.type)).toEqual(['bold', 'code', 'italic']);
    // 指令不进历史，不触发回复
    expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
      'nori 今天读到第三章',
      '好',
    ]);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('带 bot_command 实体的 /clear@别的bot：适配器不当指令派发，照普通消息记录一次，不清空', async () => {
    const model = replying('不该出现');
    const { api, app, storage, entries } = await start(model);

    api.push({ chat: group, from: alice, text: '今天读到第三章' });
    api.push(command(group, '/clear@other_bot'));
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 2);
    await app.bot.idle();
    await sleep(100);

    expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
      '今天读到第三章',
      '/clear@other_bot',
    ]);
    expect(sends(api)).toEqual([]);
    expect(model.doStreamCalls).toHaveLength(0);
    expect(entries.map((e) => e.msg)).not.toContain('telegram.command');
  });

  it('启动后登记指令菜单一次：三条指令，不带范围和语言', async () => {
    const { api, app, entries } = await start(replying());
    await app.commandsRegistered;
    await sleep(50);

    expect(api.calls.filter((call) => call.method === 'setMyCommands')).toEqual([
      { method: 'setMyCommands', token: testToken, body: { commands: menu } },
    ]);
    expect(entries.filter((e) => e.msg === 'telegram.commands_registered')).toEqual([
      { level: 'info', msg: 'telegram.commands_registered', fields: { commands: 3 } },
    ]);
  });

  it('登记不拖住启动：Bot API 还没回应时启动已经完成、照常回复', async () => {
    let release!: () => void;
    const { api, app, entries } = await start(replying('收到'), {
      backlog: (api) => (release = api.holdSetCommands()),
    });
    let registered = false;
    void app.commandsRegistered.then(() => (registered = true));

    const [id] = api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    expect(shown(api)).toEqual([{ kind: 'rich', text: '收到', replyTo: id }]);
    expect(registered).toBe(false);

    release();
    await app.commandsRegistered;
    expect(entries.map((e) => e.msg)).toContain('telegram.commands_registered');
  });

  it('登记失败（token 不对）：启动照常，日志一行，没有 token，不重试', async () => {
    const { api, app, entries } = await start(replying('收到'), {
      backlog: (api) => api.failSetCommands(401),
    });
    await app.commandsRegistered;

    const failed = entries.filter((e) => e.msg === 'telegram.commands_failed');
    expect(failed).toEqual([
      { level: 'warn', msg: 'telegram.commands_failed', fields: { error: expect.any(String) } },
    ]);
    expect(JSON.stringify(entries)).not.toContain(testToken);
    expect(entries.map((e) => e.msg)).not.toContain('telegram.commands_registered');

    // 照常收消息、回复
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await waitUntil(() => sends(api).length === 1);
    await sleep(50);
    expect(api.calls.filter((call) => call.method === 'setMyCommands')).toHaveLength(1);
  });
});

describe('设置在运行中改了（ADR-0016）：用到时现取', () => {
  const ignored = (entries: LogEntry[]) => entries.filter((e) => e.msg === 'telegram.ignored');

  it('白名单加进来：下一条消息起记录、能触发', async () => {
    const { api, app, storage, entries, settings } = await start(replying('欢迎'));

    api.push({ chat: otherGroup, from: alice, text: 'nori 加进来之前' });
    await waitUntil(() => ignored(entries).length === 1);
    settings.chats = new Set([String(group.id), String(otherGroup.id)]);
    const [id] = api.push({ chat: otherGroup, from: alice, text: 'nori 加进来以后' });
    await delivered(api);
    await app.bot.idle();

    expect(api.delivered).toMatchObject([{ chatId: String(otherGroup.id), replyTo: id }]);
    expect((await historyOf(storage, otherGroup.id)).map((m) => m.text)).toEqual([
      'nori 加进来以后',
      '欢迎',
    ]);
  });

  it('移出白名单：下一条消息起不记录、不回复，日志只记来源 id；私聊的用户也是', async () => {
    const { api, app, storage, entries, settings } = await start(replying('第一句', '不该出现'));
    api.push({ chat: group, from: alice, text: 'nori 移出之前' });
    await delivered(api);
    await app.bot.idle();

    settings.chats = new Set();
    settings.users = new Set();
    api.push(
      { chat: group, from: alice, text: 'nori 移出以后' },
      { chat: privateWith(alice), from: alice, text: '私聊也不收了' },
    );
    await waitUntil(() => ignored(entries).length === 2);
    await sleep(100);

    expect(api.delivered).toHaveLength(1);
    expect((await historyOf(storage, group.id)).map((m) => m.text)).toEqual([
      'nori 移出之前',
      '第一句',
    ]);
    expect(await storage.findConversation('telegram', String(alice.id))).toBeUndefined();
    expect(ignored(entries).map((e) => e.fields)).toEqual([
      { chatType: 'supergroup', chatId: String(group.id), userId: String(alice.id) },
      { chatType: 'private', chatId: String(alice.id), userId: String(alice.id) },
    ]);
  });

  it('移出白名单时已经触发的那一轮照常做完：等待合并中的、正在回复的都发出', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const model = replying({ text: '讲完了', gate });
    const { api, app, settings } = await start(model, { wait: { idleMs: 300, maxMs: 3000 } });

    // 等待合并中移出
    const [id] = api.push({ chat: group, from: alice, text: 'nori 讲个故事' });
    await waitUntil(() => api.calls.some((call) => call.method === 'sendChatAction'));
    settings.chats = new Set();
    // 回复中（模型还没输出）也照常
    await waitUntil(() => model.doStreamCalls.length === 1);
    release();
    await delivered(api);
    await app.bot.idle();

    expect(shown(api)).toEqual([{ kind: 'rich', text: '讲完了', replyTo: id }]);
  });

  it('唤醒词换了：新词能触发，旧词不再触发（照样记录）', async () => {
    const model = replying('新词叫到我了', '不该出现');
    const { api, app, storage, settings } = await start(model);

    settings.wakeWords = ['小璃'];
    api.push({ chat: group, from: alice, text: 'nori 旧词' });
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1);
    const [id] = api.push({ chat: group, from: bob, text: '小璃 新词' });
    await delivered(api);
    await app.bot.idle();
    await sleep(100);

    expect(model.doStreamCalls).toHaveLength(1);
    expect(shown(api)).toMatchObject([{ text: '新词叫到我了', replyTo: id }]);
  });

  it('过期时限改小：比新时限早的触发只记录、不回复', async () => {
    const model = replying('照常回复', '不该出现');
    const { api, app, entries, settings } = await start(model);
    const minutesAgo = (minutes: number) => Math.floor(Date.now() / 1000) - minutes * 60;

    const [first] = api.push({
      chat: group,
      from: alice,
      text: 'nori 半小时前',
      date: minutesAgo(30),
    });
    await delivered(api);
    await app.bot.idle();
    settings.staleMs = 10 * 60_000;
    api.push({ chat: group, from: alice, text: 'nori 也是半小时前', date: minutesAgo(30) });
    await waitUntil(() => entries.some((e) => e.msg === 'telegram.stale'));
    await app.bot.idle();
    await sleep(100);

    expect(api.delivered.map((message) => message.replyTo)).toEqual([first]);
    expect(model.doStreamCalls).toHaveLength(1);
  });

  it('出错提示：发的是出错那一刻的', async () => {
    const { api, app, settings } = await start(replying(unauthorized()));

    settings.errorText = '（稍后再试）';
    api.push({ chat: group, from: alice, text: 'nori 在吗' });
    await delivered(api);
    await app.bot.idle();

    expect(shown(api)).toMatchObject([{ kind: 'plain', text: '（稍后再试）' }]);
  });

  it('用量尾部：关了以后的回复没有尾部，再开又有', async () => {
    const { api, app, settings } = await start(replying('一', '二', '三'));
    const ask = async (count: number) => {
      api.push({ chat: group, from: alice, text: 'nori 说' });
      await delivered(api, count);
      await app.bot.idle();
    };

    await ask(1);
    settings.usage = false;
    await ask(2);
    settings.usage = true;
    await ask(3);

    expect(api.delivered.map((message) => message.footer)).toEqual([footer, undefined, footer]);
  });

  it('富文本：关了以后发普通消息，再开又发富文本消息', async () => {
    const { api, app, settings } = await start(replying('一', '二', '三'));
    const ask = async (count: number) => {
      api.push({ chat: group, from: alice, text: 'nori 说' });
      await delivered(api, count);
      await app.bot.idle();
    };

    await ask(1);
    settings.rich = false;
    await ask(2);
    settings.rich = true;
    await ask(3);

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendMessage',
      'sendRichMessage',
    ]);
  });

  it('服务端不认识富文本接口以后发普通消息；富文本关了再开，又试一次富文本接口', async () => {
    const { api, app, entries, settings } = await start(replying('一', '二', '三', '四'));
    const ask = async (count: number) => {
      api.push({ chat: group, from: alice, text: 'nori 说' });
      await delivered(api, count);
      await app.bot.idle();
    };
    api.dropRichMessages();

    await ask(1);
    await ask(2);
    settings.rich = false;
    await ask(3);
    settings.rich = true;
    await ask(4);

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendMessage',
      'sendMessage',
      'sendMessage',
      // 关了再开：又试一次，服务端还是不认识，改发普通消息
      'sendRichMessage',
      'sendMessage',
    ]);
    expect(entries.filter((e) => e.msg === 'telegram.rich_unavailable')).toHaveLength(2);
  });

  it('关了再开之间没有发过消息：设置改了的通知让它看到，照样再试一次富文本接口', async () => {
    const { api, app, settings, changed } = await start(replying('一', '二'));
    const ask = async (count: number) => {
      api.push({ chat: group, from: alice, text: 'nori 说' });
      await delivered(api, count);
      await app.bot.idle();
    };
    api.dropRichMessages();

    await ask(1);
    settings.rich = false;
    changed();
    settings.rich = true;
    changed();
    await ask(2);

    expect(sends(api).map((call) => call.method)).toEqual([
      'sendRichMessage',
      'sendMessage',
      'sendRichMessage',
      'sendMessage',
    ]);
  });

  it('等待合并：改了以后的下一轮照新的等；改的时候已经在等的那一轮不受影响', async () => {
    const model = replying('第一轮', '第二轮');
    const { api, app, settings } = await start(model, { wait: { idleMs: 800, maxMs: 3000 } });

    const firstAt = performance.now();
    api.push({ chat: group, from: alice, text: 'nori 一' });
    await waitUntil(() => api.calls.some((call) => call.method === 'sendChatAction'));
    settings.waitMs = 20;
    settings.maxWaitMs = 100;
    await waitUntil(() => model.doStreamCalls.length === 1);
    expect(performance.now() - firstAt).toBeGreaterThanOrEqual(750);
    await delivered(api);
    await app.bot.idle();

    const secondAt = performance.now();
    api.push({ chat: group, from: alice, text: 'nori 二' });
    await waitUntil(() => model.doStreamCalls.length === 2);
    expect(performance.now() - secondAt).toBeLessThan(600);
  });
});

describe('被回复的旧图（开着图片的描述）', () => {
  // 现在的时间：太久以前的触发只记录、不回复
  const date = Math.floor(Date.now() / 1000);
  const jpeg = (tag: string) => imageBytes('image/jpeg', tag);
  /** 图的编号：#加内容哈希的前 8 位 */
  const refOf = (data: Uint8Array) =>
    `#${createHash('sha256').update(data).digest('hex').slice(0, 8)}`;
  /** 请求里一个文件部件的图：照内容的 tag 写成「«原图 tag»」 */
  const imageTag = (part: { data: unknown }) => {
    const data = (part.data as { data: string | Uint8Array }).data;
    return tagOf(typeof data === 'string' ? Buffer.from(data, 'base64') : data);
  };
  /** 写描述的模型：照图的 tag 回答「tag 的描述」 */
  const captionWriter = () =>
    new MockLanguageModelV4({
      doStream: async (options) => {
        const user = options.prompt.find((message) => message.role === 'user');
        const part = Array.isArray(user?.content)
          ? user.content.find((one) => one.type === 'file')
          : undefined;
        const text = `${part ? imageTag(part) : '?'} 的描述`;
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
  /** 第 index 次请求里的用户消息：文字部件原样，图写成「«原图 tag»」，部件之间写「|」 */
  const usersOf = (model: MockLanguageModelV4, index: number) =>
    (model.doStreamCalls[index]?.prompt ?? []).flatMap((message) =>
      message.role === 'user' && Array.isArray(message.content)
        ? [
            message.content
              .map((part) =>
                part.type === 'text'
                  ? part.text
                  : part.type === 'file'
                    ? `«原图 ${imageTag(part)}»`
                    : '',
              )
              .join('|'),
          ]
        : [],
    );
  const replyTextOf = (text: string) => / reply_text="([^"]*)"/.exec(text)?.[1];
  /** 这个群的会话里各条消息 */
  async function messagesOf(storage: Storage) {
    const info = await storage.findConversation('telegram', String(group.id));
    return (await storage.openConversation(info!.id)).list();
  }

  it('相册：每张图记下来自哪一条；回复第 1、2、3 张各认得出是哪一张，只有那一张给原图，reply_text 照旧', async () => {
    const model = replying('一', '二', '三');
    const { api, app, storage } = await start(model, { captions: captionWriter() });
    for (const tag of ['a1', 'a2', 'a3']) api.addFile(tag, jpeg(tag));
    const item = (tag: string) => ({
      chat: group,
      from: alice,
      date,
      media_group_id: 'album-r',
      photo: [{ file_id: tag, width: 8, height: 8 }],
    });
    const ids = api.push({ ...item('a1'), caption: '三张' }, item('a2'), item('a3'));
    await waitUntil(async () => (await historyOf(storage, group.id)).length === 1, 8000);
    const [album] = await messagesOf(storage);
    const urls = album!.parts.flatMap((part) => (part.type === 'file' ? [part.url] : []));
    expect(album!.metadata?.albumImages).toEqual(
      urls.map((url, index) => ({ url, platformMessageId: String(ids[index]) })),
    );

    for (const [index, tag] of ['a1', 'a2', 'a3'].entries()) {
      api.push({
        chat: group,
        from: bob,
        date,
        text: `nori 第 ${index + 1} 张是哪`,
        reply_to_message: { ...item(tag), message_id: ids[index]! },
      } as Omit<TelegramRaw, 'message_id' | 'date'>);
      await delivered(api, index + 1);
      await app.bot.idle();
      const users = usersOf(model, index);
      const originals = users[0]!.match(/«原图 [^»]+»/g);
      expect(originals).toEqual([`«原图 ${tag}»`]);
      expect(replyTextOf(users.at(-1)!)).toBe('[图片]');
      const replied = (await messagesOf(storage)).filter((m) => m.role === 'user').at(-1);
      expect(replied!.metadata?.replyTo?.images).toEqual([{ url: urls[index] }]);
    }
    // 被回复的都在库里：没有另外下载（相册的几张同时下载，先后不定）
    expect([...api.downloads].sort()).toEqual(['files/a1', 'files/a2', 'files/a3']);
  }, 15_000);

  it('回复库里没有的照片、贴纸：现下载（照片取 1280 那档），存进文件存储、写描述，reply_text 里是编号和描述；下载失败时照旧；她自己的不下载', async () => {
    const model = replying('一', '二', '三');
    const { api, app, storage, entries } = await start(model, { captions: captionWriter() });
    api.addFile('old-m', jpeg('old-m'));
    api.addFile('old-l', jpeg('old-l'));
    api.addFile('laugh', imageBytes('image/webp', 'laugh'));
    api.addFile('mine', jpeg('mine'));

    api.push({
      chat: group,
      from: bob,
      date,
      text: 'nori 这是哪',
      reply_to_message: {
        message_id: 42,
        chat: group,
        from: alice,
        date,
        caption: '海边',
        photo: [
          { file_id: 'old-m', width: 1280, height: 960 },
          { file_id: 'old-l', width: 2560, height: 1920 },
        ],
      },
    } as Omit<TelegramRaw, 'message_id' | 'date'>);
    await delivered(api, 1);
    await app.bot.idle();
    expect(api.downloads).toEqual(['files/old-m']);
    expect(replyTextOf(usersOf(model, 0).at(-1)!)).toBe(
      `[图片 ${refOf(jpeg('old-m'))}：old-m 的描述] 海边`,
    );

    api.push(
      {
        chat: group,
        from: bob,
        date,
        text: '这个表情',
        reply_to_message: {
          message_id: 43,
          chat: group,
          from: alice,
          date,
          sticker: { file_id: 'laugh', emoji: '😂', width: 8, height: 8 },
        },
      } as Omit<TelegramRaw, 'message_id' | 'date'>,
      {
        chat: group,
        from: bob,
        date,
        text: '这张呢',
        reply_to_message: {
          message_id: 44,
          chat: group,
          from: alice,
          date,
          photo: [{ file_id: 'gone', width: 8, height: 8 }],
        },
      } as Omit<TelegramRaw, 'message_id' | 'date'>,
      {
        chat: group,
        from: bob,
        date,
        text: 'nori 你发的这张',
        reply_to_message: {
          message_id: 45,
          chat: group,
          from: fakeBot,
          date,
          photo: [{ file_id: 'mine', width: 8, height: 8 }],
        },
      } as Omit<TelegramRaw, 'message_id' | 'date'>,
    );
    await delivered(api, 2);
    await app.bot.idle();
    expect(api.downloads).toEqual(['files/old-m', 'files/laugh']);
    expect(entries.filter((entry) => entry.msg === 'telegram.download_failed')).toHaveLength(1);
    expect(usersOf(model, 1).slice(-3).map(replyTextOf)).toEqual([
      `[贴纸 😂 ${refOf(imageBytes('image/webp', 'laugh'))}：laugh 的描述]`,
      '[图片]',
      '[图片]',
    ]);
    const messages = (await messagesOf(storage)).filter((m) => m.role === 'user');
    expect(messages.map((m) => m.metadata?.replyTo?.images?.length)).toEqual([
      1,
      1,
      undefined,
      undefined,
    ]);
  }, 15_000);

  it('回复库里没有的动态贴纸：现下载缩略图，reply_text 里是编号和描述、不留着占位；没有缩略图、下载失败时是「[贴纸 😂]」；描述关着时不下载', async () => {
    const thumb = imageBytes('image/webp', 'thumb');
    const animated = (message_id: number, thumbnail?: string) =>
      ({
        chat: group,
        from: bob,
        date,
        text: `nori 这个 ${message_id}`,
        reply_to_message: {
          message_id,
          chat: group,
          from: alice,
          date,
          sticker: {
            file_id: 'tgs',
            emoji: '😂',
            is_animated: true,
            ...(thumbnail === undefined ? {} : { thumbnail: { file_id: thumbnail } }),
          },
        },
      }) as Omit<TelegramRaw, 'message_id' | 'date'>;

    const model = replying('一');
    const on = await start(model, { captions: captionWriter() });
    on.api.addFile('thumb', thumb);
    on.api.push(animated(42, 'thumb'), animated(43, 'gone'), animated(44));
    await delivered(on.api, 1);
    await on.app.bot.idle();
    expect(usersOf(model, 0).map(replyTextOf)).toEqual([
      `[贴纸 😂 ${refOf(thumb)}：thumb 的描述]`,
      '[贴纸 😂]',
      '[贴纸 😂]',
    ]);
    expect(on.api.downloads).toEqual(['files/thumb']);
    expect(on.entries.filter((e) => e.msg === 'telegram.download_failed')).toHaveLength(1);

    const plain = replying('一');
    const off = await start(plain);
    off.api.addFile('thumb', thumb);
    off.api.push(animated(42, 'thumb'));
    await delivered(off.api, 1);
    await off.app.bot.idle();
    expect(usersOf(plain, 0).map(replyTextOf)).toEqual(['[贴纸 😂]']);
    expect(off.api.downloads).toEqual([]);
  }, 15_000);
});
