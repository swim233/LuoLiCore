import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createMemoryStorage,
  decideRound,
  defineTool,
  installTools,
  type Conversation,
  type Storage,
} from '../core/index.js';
import {
  answer,
  calls,
  gate,
  promptOf,
  textParts,
  toolCall,
  type StreamPart,
} from '../core/test-kit.js';
import type { BotConversation } from './bot.js';
import { fakeBot, imageBytes, type FakeTelegram } from './fake-api.js';
import type { TelegramUpload } from './files.js';
import type { TelegramRaw } from './message.js';
import {
  historyOf,
  recordingLogger,
  startTestTelegram,
  testTelegramSettings,
  waitUntil,
} from './test-kit.js';

// /dismiss（把被回复的消息移出上下文）和它靠的那本账（洛璃的每次回复发出了哪几条）：经真的适配器、本地假的 Bot API。
// 移除以后请求里还剩什么、和切段的先后由核心管，见核心的 dismiss.test.ts

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const privateWith = (user: TelegramUser): TelegramChat => ({
  id: user.id,
  type: 'private',
  first_name: user.first_name,
});

const texts = {
  message: '已将此消息移出上下文',
  album: '已将此相册移出上下文',
  reply: '已将此次回复移出上下文',
  already: '此消息此前已移出上下文',
  summarized: '此消息不在当前上下文中，其内容可能已写入摘要',
  outside: '此消息不在当前上下文中',
  unknown: '未找到此消息的记录',
  noTarget: '请回复需要移除的消息，再发送 /dismiss',
  failed: '移除失败',
  denied: '没有足够的权限这么做',
};

/** 模型的一次回应：各段；请求失败；等放行才开始的 */
type Turn = StreamPart[] | Error | { gate: Promise<void>; parts: StreamPart[] };

function scripted(...turns: Turn[]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const turn = turns[index++] ?? answer('（没有更多脚本）');
      if (turn instanceof Error) throw turn;
      if ('gate' in turn) await turn.gate;
      return {
        stream: simulateReadableStream({ chunks: 'gate' in turn ? turn.parts : turn }),
      };
    },
  });
}

const files: Record<string, TelegramUpload> = {
  photo: { name: 'a.jpg', mediaType: 'image/jpeg', data: Uint8Array.of(1), send: 'photo' },
  pdf: { name: 'a.pdf', mediaType: 'application/pdf', data: Uint8Array.of(2), send: 'document' },
};
/** 她说一句话，再发这几组文件 */
const sendsFiles = (text: string, ...groups: string[][]) =>
  calls(textParts(text), toolCall('send', { groups }));

const running: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of running.splice(0).reverse()) await stop();
});

/** 启动前端，会话里装一个假的工具 send：把几组文件交给 bot 发。users 是能私聊的人；wrap 换掉会话的几个方法 */
async function start(
  model: MockLanguageModelV4,
  {
    rich = false,
    usage = false,
    users = [alice],
    storage = createMemoryStorage(),
    wrap,
  }: {
    rich?: boolean;
    usage?: boolean;
    users?: TelegramUser[];
    storage?: Storage;
    wrap?: (conversation: Conversation) => Partial<BotConversation>;
  } = {},
) {
  const { logger, entries } = recordingLogger();
  const send = defineTool({
    name: 'send',
    description: '发文件',
    input: z.object({ groups: z.array(z.array(z.string())) }),
    async execute({ groups }, ctx) {
      const delivered = await app.bot.deliverFiles(ctx.conversation.id!, {
        toolCallId: ctx.toolCallId!,
        groups: groups.map((names) => names.map((name) => files[name]!)),
        signal: ctx.abortSignal,
      });
      return JSON.stringify(delivered);
    },
  });
  const { api, app, close } = await startTestTelegram(model, {
    settings: testTelegramSettings({
      chats: new Set([String(group.id)]),
      users: new Set(users.map(({ id }) => String(id))),
      rich,
      usage,
      waitMs: 10,
      maxWaitMs: 100,
    }),
    logger,
    storage,
    tools: installTools([send], {}).tools,
    // 「自行决定」的回复照会话管理的做法让核心认标记
    wrap: (conversation) => ({
      ...conversation,
      reply: (options = {}) =>
        conversation.reply({
          ...options,
          ...(decideRound(options.tasks, options.triggers) ? { discard: () => false } : {}),
        }),
      ...wrap?.(conversation),
    }),
    typingIntervalMs: 60_000,
  });
  running.push(close);

  /** 一条 /dismiss，回复 target（message_id）；target 不给时没有回复哪一条 */
  const command = (
    target?: number,
    { chat = group, from = alice, ...fields }: Partial<TelegramRaw> = {},
  ) => ({
    chat,
    from,
    text: '/dismiss',
    entities: [{ type: 'bot_command', offset: 0, length: 8 }],
    ...(target === undefined
      ? {}
      : { reply_to_message: { message_id: target, date: 1793340120, chat, from: fakeBot } }),
    ...fields,
  });
  /** 引用这条消息回的那一句 */
  const answered = async (id: number) => {
    await waitUntil(() => api.delivered.some(({ replyTo }) => replyTo === id));
    return api.delivered.find(({ replyTo }) => replyTo === id)!.text;
  };
  return {
    api,
    app,
    storage,
    entries,
    command,
    answered,
    /** 推送几条，等前端都处理完（轮询处理完一批才拉下一批）；给出各条的 message_id */
    async receive(...messages: Parameters<typeof api.push>) {
      const polls = api.polls.length;
      const ids = api.push(...messages);
      await waitUntil(() => api.polls.length > polls);
      return ids;
    },
    /** 发一条 /dismiss，给出回的那一句 */
    async dismiss(...args: Parameters<typeof command>): Promise<string> {
      const [id] = api.push(command(...args));
      const text = await answered(id!);
      await app.bot.idle();
      return text;
    },
    /** 群里（或私聊里）说一句，等她回复完；给出这句话的 message_id */
    async ask(text: string, { chat = group, from = alice }: Partial<TelegramRaw> = {}) {
      const [id] = api.push({ chat, from, text });
      await answered(id!);
      await app.bot.idle();
      return id!;
    },
    /** 存着的消息 */
    async stored(chat = group) {
      const info = await storage.findConversation('telegram', String(chat.id));
      return info ? (await storage.openConversation(info.id)).list() : [];
    },
    commandLogs: () =>
      entries.filter(({ msg }) => msg === 'telegram.command').map(({ fields }) => fields),
  };
}

/** 她发出去的每一条的 id，按先后（一个相册有几条，id 是连着的） */
const sentIds = (api: FakeTelegram) =>
  api.delivered.flatMap(({ messageId, media }) =>
    Array.from({ length: media?.length ?? 1 }, (_, index) => messageId + index),
  );

const promptText = (model: MockLanguageModelV4, call: number) =>
  promptOf(model, call)
    .map(({ text }) => text)
    .join('\n');

describe('/dismiss 的结果', () => {
  it('移除别人的一条：引用指令回一句普通消息，不画大小、不显示「正在输入」，指令不进历史；下一次请求里没有原文。再移除一次，说此前已移除', async () => {
    const model = scripted(answer('答一'), answer('答二'));
    const { api, ask, dismiss, stored, commandLogs, entries } = await start(model, {
      rich: true,
      usage: true,
    });
    const target = await ask('nori 要移除的原文');
    const typing = () => api.calls.filter(({ method }) => method === 'sendChatAction').length;
    const before = typing();

    expect(await dismiss(target)).toBe(texts.message);
    expect(await dismiss(target)).toBe(texts.already);

    expect(typing()).toBe(before);
    const notice = api.delivered.at(-1)!;
    expect([notice.kind, notice.footer, notice.entities]).toEqual(['plain', undefined, undefined]);
    expect((await stored()).map(({ role }) => role)).toEqual(['user', 'assistant']);
    await ask('nori 接着说');
    expect(promptText(model, 1)).toContain('接着说');
    expect(promptText(model, 1)).not.toContain('要移除的原文');

    const command = { command: 'dismiss', byId: '11', waitedMs: expect.any(Number) };
    expect(commandLogs()).toMatchObject([
      { ...command, result: 'dismissed', kind: 'message', ranMs: expect.any(Number) },
      { ...command, result: 'already-dismissed' },
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/要移除的原文|Alice/);
  });

  it('相册：回复视频那一条、没下载到的那一条，移除的都是整个相册', async () => {
    const model = scripted(answer('答'));
    const { api, ask, dismiss, stored } = await start(model);
    api.addFile('好的', imageBytes('image/jpeg', '好的'));
    const item = { chat: group, from: alice, media_group_id: 'g' };
    const photo = (id: string) => [{ file_id: id, width: 8, height: 8 }];
    const [, video, failed] = api.push(
      { ...item, photo: photo('好的'), caption: '相册的说明' },
      { ...item, video: { file_id: 'v', duration: 12, width: 8, height: 8 } },
      { ...item, photo: photo('没有的') },
    );
    await waitUntil(async () => (await stored()).length === 1, 8000);

    expect(await dismiss(video)).toBe(texts.album);
    expect(await dismiss(failed)).toBe(texts.already);
    await ask('nori 在吗');
    expect(promptText(model, 0)).not.toContain('相册的说明');
  });

  it('不在当前上下文里的不移除：清空以前的，和压缩以前的（内容可能在摘要里）', async () => {
    const { api, app, ask, dismiss, answered, stored, commandLogs } = await start(
      scripted(answer('答一'), answer('答二'), answer('写好的摘要')),
    );
    const run = async (text: string) => {
      const [id] = api.push({ chat: group, from: alice, text });
      await answered(id!);
      await app.bot.idle();
    };
    const first = await ask('nori 第一段的话');
    await run('/clear');
    expect(await dismiss(first)).toBe(texts.outside);
    const second = await ask('nori 第二段的话');
    await run('/compact');
    expect(await dismiss(second)).toBe(texts.summarized);

    expect((await stored()).filter(({ metadata }) => metadata?.dismissed)).toEqual([]);
    expect(commandLogs().filter(({ command }) => command === 'dismiss')).toMatchObject([
      { result: 'not-in-context', summary: false },
      { result: 'not-in-context', summary: true },
    ]);
  });

  it('没有记录的（指令的提示、插件发的）、还没有会话的聊天：说未找到，不建会话', async () => {
    const { api, app, ask, dismiss, storage, commandLogs } = await start(scripted(answer('答')));
    expect(await dismiss(5, { chat: privateWith(alice) })).toBe(texts.unknown);
    expect(await storage.listConversations('telegram')).toEqual([]);

    const target = await ask('nori 在吗');
    await dismiss(target);
    expect(await dismiss(api.delivered.at(-1)!.messageId)).toBe(texts.unknown);
    const posted = await app.bot.post(String(group.id), '插件说的');
    expect(await dismiss(posted.ok ? posted.messageIds[0] : undefined)).toBe(texts.unknown);

    expect(commandLogs()).toMatchObject([
      { chatId: String(alice.id), result: 'not-found' },
      { result: 'dismissed' },
      { result: 'not-found' },
      { result: 'not-found' },
    ]);
  });

  it('没有回复消息、只是话题的第一条、回复的在别的聊天里：当场请他回复一条再发，回复进行中也不等', async () => {
    const waiting = gate();
    const { api, app, command, answered, commandLogs } = await start(
      scripted({ gate: waiting.wait(), parts: answer('答') }),
    );
    const [asked] = api.push({ chat: group, from: alice, text: 'nori 慢慢说' });
    await waitUntil(() => api.calls.some(({ method }) => method === 'sendChatAction'));
    const external = { message_id: 7, chat: { ...group, id: -1002 }, origin: { type: 'user' } };
    const ids = api.push(
      command(),
      command(77, { is_topic_message: true, message_thread_id: 77 }),
      command(undefined, { external_reply: external }),
    );
    for (const id of ids) expect(await answered(id)).toBe(texts.noTarget);
    expect(api.delivered.map(({ replyTo }) => replyTo)).not.toContain(asked);
    waiting.open();
    expect(await answered(asked!)).toBe('答');
    await app.bot.idle();
    expect(commandLogs().map(({ result }) => result)).toEqual(Array(3).fill('no-target'));
  });

  it('核心出错：回「移除失败」，详情只在日志里；后面的指令照常', async () => {
    const { api, ask, dismiss, answered, commandLogs } = await start(scripted(answer('答')), {
      wrap: () => ({ dismiss: () => Promise.reject(new Error('写不进去')) }),
    });
    expect(await dismiss(await ask('nori 在吗'))).toBe(texts.failed);
    const [clear] = api.push({ chat: group, from: alice, text: '/clear' });
    expect(await answered(clear!)).toBe('已清空上下文');
    expect(commandLogs()[0]).toMatchObject({
      command: 'dismiss',
      result: 'failed',
      error: { message: '写不进去' },
    });
  });

  it('群里不是 owner 的不能用，什么都不改；私聊里能私聊的人都能用', async () => {
    const chat = privateWith(bob);
    const { ask, dismiss, stored, commandLogs } = await start(
      scripted(answer('群里'), answer('私聊')),
      { users: [bob] },
    );
    const inGroup = await ask('nori 群里的');
    // 没有权限的先说没有权限，不管有没有回复消息
    expect(await dismiss(inGroup, { from: bob })).toBe(texts.denied);
    expect(await dismiss(undefined, { from: bob })).toBe(texts.denied);
    expect((await stored())[0]!.metadata).not.toHaveProperty('dismissed');

    const inPrivate = await ask('私聊的', { chat, from: bob });
    expect(await dismiss(undefined, { chat, from: bob })).toBe(texts.noTarget);
    expect(await dismiss(inPrivate, { chat, from: bob })).toBe(texts.message);
    expect(commandLogs().map(({ result }) => result)).toEqual([
      'denied',
      'denied',
      'no-target',
      'dismissed',
    ]);
  });
});

describe('先后', () => {
  it('回复进行中发的等这次回复发完；和 /clear 照收到的先后', async () => {
    const waiting = gate();
    const model = scripted({ gate: waiting.wait(), parts: answer('答一') }, answer('答二'));
    const { api, app, command, answered, ask, receive } = await start(model);
    const clear = { chat: group, from: alice, text: '/clear' };

    const [first] = api.push({ chat: group, from: alice, text: 'nori 第一句' });
    await waitUntil(() => model.doStreamCalls.length === 1);
    await receive(command(first), clear);
    expect(api.delivered).toEqual([]);
    waiting.open();
    await waitUntil(() => api.delivered.length === 3);
    expect(api.delivered.map(({ text }) => text)).toEqual(['答一', texts.message, '已清空上下文']);
    expect(promptText(model, 0)).toContain('第一句');

    await app.bot.idle();
    const second = await ask('nori 第二句');
    const [, last] = api.push(clear, command(second));
    expect(await answered(last!)).toBe(texts.outside);
  });

  it('同一批更新里先移除、后编辑同一条：标记和新的正文都在', async () => {
    const { api, app, ask, command, answered, stored, entries } = await start(
      scripted(answer('答')),
    );
    const target = await ask('nori 旧的正文');
    const [id] = api.push(command(target));
    api.pushEdit({ message_id: target, chat: group, from: alice, text: 'nori 新的正文' });

    expect(await answered(id!)).toBe(texts.message);
    await waitUntil(() => entries.some(({ msg }) => msg === 'telegram.edited'));
    await app.bot.idle();
    const [message] = await stored();
    expect(message!.metadata?.dismissed).toMatchObject({ by: { id: '11', name: 'Alice' } });
    expect(message!.parts).toEqual([{ type: 'text', text: 'nori 新的正文' }]);
  });
});

describe('移除洛璃的回复：回复她发出的任何一条，移除的都是整次回复', () => {
  const long = (chars: number) => '长'.repeat(chars);
  const paragraphs = Array.from({ length: 1100 }, (_, index) => `第 ${index} 段`).join('\n\n');
  const rejected = { status: 400, description: "Bad Request: can't parse rich message" };

  type Case = {
    turns: Turn[];
    options?: Parameters<typeof start>[1];
    prepare?: (api: FakeTelegram) => void;
    /** 群里看到的：文字（开头三个字）、几个文件、有没有尾部 */
    seen: string[];
  };
  const cases: Record<string, Case> = {
    '文件、相册，再是装成几条的富文本，最后一条带尾部': {
      turns: [sendsFiles('先发文件', ['pdf'], ['photo', 'photo']), answer(paragraphs)],
      options: { rich: true, usage: true },
      seen: ['先发文', '1 个文件', '2 个文件', '第 0', '第 4', '第 9 尾部'],
    },
    '普通消息拆成几条，最后一条带尾部': {
      turns: [answer(long(10_000))],
      options: { usage: true },
      seen: ['长长长', '长长长', '长长长 尾部'],
    },
    '尾部放不下，单独成一条': {
      turns: [answer(long(8192))],
      options: { usage: true },
      seen: ['长长长', '长长长', ' 尾部'],
    },
    '富文本被拒收，改发普通消息': {
      turns: [answer(long(5000))],
      options: { rich: true, usage: true },
      prepare: (api) => api.failRichSends(rejected),
      seen: ['长长长', '长长长 尾部'],
    },
    中途出错的提示: {
      turns: [sendsFiles('先发文件', ['pdf']), new Error('模型坏了')],
      seen: ['先发文', '1 个文件', '（出了'],
    },
    一组文件没发出去: {
      turns: [sendsFiles('先发文件', ['pdf'], ['photo']), answer('发完了')],
      prepare: (api) => api.failFileSends({ status: 500, description: '坏了' }),
      seen: ['先发文', '1 个文件', '发完了'],
    },
  };

  it.each(Object.entries(cases))('%s', async (_name, { turns, options, prepare, seen }) => {
    const model = scripted(...turns, answer('后来的'));
    const { api, ask, dismiss, stored } = await start(model, options);
    prepare?.(api);
    await ask('nori 说吧');
    expect(
      api.delivered.map(({ text, footer, media }) => {
        const body = media ? `${media.length} 个文件` : text.slice(0, 3);
        return footer === undefined ? body : `${body} 尾部`;
      }),
    ).toEqual(seen);

    const ids = sentIds(api);
    expect((await stored()).at(-1)!.metadata?.sentMessageIds).toEqual(ids.map(String));
    // 第一条移除的是整次回复，其余每一条都认得出是同一次
    const [first, ...others] = ids;
    expect(await dismiss(first)).toBe(texts.reply);
    for (const id of others) expect(await dismiss(id)).toBe(texts.already);

    await ask('nori 接着说');
    const roles = promptOf(model, turns.length).map(({ role }) => role);
    expect(roles).not.toContain('assistant');
    expect(roles).not.toContain('tool');
  });

  it('只发出了一部分：发出了的照样认得', async () => {
    const waiting = gate();
    const { api, ask, dismiss, stored } = await start(
      scripted(sendsFiles('先发文件', ['pdf']), {
        gate: waiting.wait(),
        parts: answer(long(5000)),
      }),
    );
    const asking = ask('nori 说吧');
    await waitUntil(() => api.delivered.length === 2);
    api.failSends(500);
    waiting.open();
    await asking;
    await waitUntil(async () => (await stored()).length === 2);
    const ids = sentIds(api);
    expect(ids).toHaveLength(2);
    expect(await dismiss(ids[1])).toBe(texts.reply);
  });

  it('「自行决定」的回复，攒到最后才发的也都认得', async () => {
    const { api, app, ask, dismiss, storage, stored } = await start(
      scripted(answer('答'), sendsFiles('有新的', ['pdf'], ['photo', 'photo']), answer('说完了')),
    );
    await ask('nori 在吗');
    const info = await storage.findConversation('telegram', String(group.id));
    const task = {
      id: 1,
      ref: 'a3f9c2',
      action: '有新的就说',
      event: 'monitor',
      decide: true,
    } as const;
    app.bot.due({ conversationId: info!.id, tasks: [task] });
    await waitUntil(() => api.delivered.length === 5);
    await app.bot.idle();

    const [, ...ids] = sentIds(api);
    expect((await stored()).at(-1)!.metadata?.sentMessageIds).toEqual(ids.map(String));
    expect(await dismiss(ids[2])).toBe(texts.reply);
  });

  it('回复还没说完就回复它的前一条发 /dismiss：轮到时已经认得；期间插件发的不算她这次回复', async () => {
    const waiting = gate();
    const { api, app, command, answered, stored, receive } = await start(
      scripted(sendsFiles('先发文件', ['pdf']), { gate: waiting.wait(), parts: answer('说完了') }),
    );
    api.push({ chat: group, from: alice, text: 'nori 说吧' });
    await waitUntil(() => api.delivered.length === 2);
    const [first, file] = sentIds(api);
    await app.bot.post(String(group.id), '插件说的');
    const [id] = await receive(command(first));
    waiting.open();

    expect(await answered(id!)).toBe(texts.reply);
    const said = api.delivered.find(({ text }) => text === '说完了')!.messageId;
    expect((await stored()).at(-1)!.metadata?.sentMessageIds).toEqual(
      [first, file, said].map(String),
    );
  });

  it('关闭时被中止：之前发出的照样记下，正在传的文件不算', async () => {
    const waiting = gate();
    const { api, app, stored } = await start(
      scripted(sendsFiles('先发文件', ['pdf']), {
        gate: waiting.wait(),
        parts: sendsFiles('再发一个', ['photo']),
      }),
    );
    api.push({ chat: group, from: alice, text: 'nori 说吧' });
    await waitUntil(() => api.delivered.length === 2);
    api.holdFileSends();
    waiting.open();
    await waitUntil(() => api.calls.some(({ method }) => method === 'sendPhoto'));
    await app.bot.close(0);

    const reply = (await stored()).at(-1)!;
    expect(reply.metadata).toMatchObject({ aborted: true });
    expect(sentIds(api)).toHaveLength(3);
    expect(reply.metadata?.sentMessageIds).toEqual(sentIds(api).map(String));
  });

  it('没记成：只记一行日志，这次回复和后面的照常', async () => {
    const { api, ask, dismiss, entries } = await start(scripted(answer('答一'), answer('答二')), {
      wrap: () => ({ recordSent: () => Promise.reject(new Error('写不进去')) }),
    });
    await ask('nori 第一句');
    await ask('nori 第二句');
    expect(api.delivered.map(({ text }) => text)).toEqual(['答一', '答二']);
    expect(await dismiss(sentIds(api)[0])).toBe(texts.unknown);
    const logged = entries.filter(({ level }) => level === 'error');
    expect(logged.map(({ msg }) => msg)).toEqual(Array(2).fill('telegram.record_sent_failed'));
    expect(logged[0]!.fields).toMatchObject({ error: { message: '写不进去' } });
  });
});

it('没有 id 可以认的以前的回复：说未找到，历史不变', async () => {
  const { ask, dismiss, storage, stored } = await start(scripted(answer('答')));
  await ask('nori 在吗');
  const info = await storage.findConversation('telegram', String(group.id));
  const store = await storage.openConversation(info!.id);
  const [, reply] = await stored();
  await store.update(reply!.id, ({ metadata, ...message }) => {
    const { sentMessageIds, ...rest } = metadata!;
    expect(sentMessageIds).toHaveLength(1);
    return { ...message, metadata: rest };
  });
  expect(await dismiss(Number(reply!.metadata!.sentMessageIds![0]))).toBe(texts.unknown);
  expect((await historyOf(storage, group.id)).map(({ text }) => text)).toEqual(['nori 在吗', '答']);
});
