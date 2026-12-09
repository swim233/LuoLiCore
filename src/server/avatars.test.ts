import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryFileStore } from '../core/index.js';
import type { TelegramSettings } from '../telegram/config.js';
import { imageBytes, startFakeTelegram, tagOf } from '../telegram/fake-api.js';
import { jpegBytes, recordingLogger, testService } from './test-kit.js';
import { startTelegramFrontend } from './telegram.js';
import type { AvatarsResponse, ConversationsResponse, ServerEvents } from './types.js';

// 头像经核心服务的整条路：照服务的接法装配（testService）、Telegram 前端接上头像的服务、本地假的 Bot API；
// 头像的服务用假的时钟。接口里看得到的，就是面板拿到的

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

const token = '123456:TEST-token_abc';
const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const outside: TelegramChat = { id: -2002, type: 'supergroup', title: '外面的群' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bob: TelegramUser = { id: 12, is_bot: false, first_name: 'Bob' };
const bobChat: TelegramChat = { id: 12, type: 'private', first_name: 'Bob' };

const hour = 3_600_000;
const day = 24 * hour;

/** 每次都回「好的」 */
function replying(): MockLanguageModelV4 {
  const parts: StreamPart[] = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '好的' },
    { type: 'text-end', id: 't' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 2, text: 2, reasoning: undefined },
      },
    },
  ];
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream<StreamPart>({
        start(controller) {
          for (const part of parts) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
}

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function waitUntil(check: () => boolean | Promise<boolean>, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * 装一套：核心服务（mock 模型、头像的服务用假的时钟）、Telegram 前端（白名单：读书会、Bob 的私聊）、假的 Bot API。
 * withAvatars 为 false 时照关着网页服务的接法，不给前端头像的服务
 */
async function setup({ withAvatars = true } = {}) {
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  let now = new Date('2026-12-01T00:00:00.000Z');
  const service = await testService({
    model: replying(),
    fileStore: createMemoryFileStore(),
    avatarClock: () => now,
  });
  cleanups.push(() => service.sessions!.close(0, 300));
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users: new Set([String(bob.id)]),
    wakeWords: ['nori'],
    errorText: '（出了点问题）',
    staleMs: 60 * 60_000,
    rich: false,
    usage: false,
    waitMs: 20,
    maxWaitMs: 200,
  };
  const frontend = await startTelegramFrontend({
    config: { token, apiUrl: api.url, settings: () => settings },
    sessions: service.sessions!,
    storage: service.observed,
    logger: recordingLogger().logger,
    live: service.live,
    status: service.status,
    pollTimeoutSeconds: 1,
    ...(withAvatars ? { avatars: service.avatars } : {}),
  });
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await frontend.stop();
  };
  cleanups.push(stop);
  // 先于前端停下：退出时正在取的那一个不记
  cleanups.push(() => service.avatars.close());

  const json = async <T>(path: string) => (await service.request(path)).json() as Promise<T>;
  /** GET /api/avatars 里 Telegram 的那一份 */
  const avatars = async () => (await json<AvatarsResponse>('/api/avatars')).avatars.telegram ?? {};
  /** 会话列表里这个聊天的那一行的头像 */
  const rowAvatar = async (chatId: number) =>
    (await json<ConversationsResponse>('/api/conversations')).conversations.find(
      (row) => row.platformConversationId === String(chatId),
    )?.avatar;
  /** 取头像文件，返回 imageBytes 里的 tag */
  const fileTag = async (src: string) =>
    tagOf(new Uint8Array(await (await service.request(src)).arrayBuffer()));
  /** 这个聊天的会话里记了几条消息 */
  const messages = async (chatId: number) => {
    const found = await service.storage.findConversation('telegram', String(chatId));
    return found ? (await service.storage.overview(found.id))!.messages : 0;
  };
  type Pushed = Parameters<typeof api.push>[0];
  /** 推一条消息，等它记进历史，再等排队的头像都取完 */
  const send = async (message: Pushed) => {
    const before = await messages(message.chat.id);
    api.push(message);
    await waitUntil(async () => (await messages(message.chat.id)) > before);
    await service.avatars.settled();
  };
  const say = (chat: TelegramChat, from: TelegramUser, text: string) => send({ chat, from, text });
  /**
   * 推一条群里的服务消息（不记进历史）。同一个聊天的更新照先后处理：后面跟一条 Alice 的话，等那条记下，服务消息
   * 就处理过了；再等排队的头像都取完
   */
  const announce = async (fields: Record<string, unknown>) => {
    api.push({ chat: group, from: alice, ...fields } as Pushed);
    await say(group, alice, '（服务消息之后）');
  };
  const count = (method: string) => api.calls.filter((call) => call.method === method).length;
  return {
    api,
    service,
    frontend,
    avatars,
    rowAvatar,
    fileTag,
    send,
    say,
    announce,
    stop,
    count,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

describe('头像（Telegram，经核心服务）', () => {
  it('第一次收到群的消息：取群的头像和发言人的头像（人取最小的一档），接口里拿得到', async () => {
    const { api, avatars, rowAvatar, fileTag, say, count } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    const alicePhoto = api.setUserPhoto(alice.id, {
      uniqueId: 'a1',
      data: imageBytes('image/jpeg', 'alice-1'),
    });

    await say(group, alice, '大家好');

    const map = await avatars();
    expect(Object.keys(map).sort()).toEqual([String(group.id), String(alice.id)].sort());
    expect(await fileTag(map[String(group.id)]!)).toBe('group-1');
    expect(await fileTag(map[String(alice.id)]!)).toBe('alice-1');
    expect(await rowAvatar(group.id)).toBe(map[String(group.id)]);
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(1);
    // 只下载了群的小图和 Alice 最小的那一档
    expect(api.downloads).toContain(`files/${alicePhoto}`);
    expect(api.downloads.filter((path) => path.startsWith('files/user-photo-'))).toHaveLength(1);
    expect(api.downloads.filter((path) => path.startsWith('files/chat-photo-'))).toHaveLength(1);
  });

  it('同一个群、同一个人再来消息：不再取；新来的发言人只取他自己的', async () => {
    const { api, avatars, say, count, advance } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    api.setUserPhoto(alice.id, { uniqueId: 'a1', data: imageBytes('image/jpeg', 'alice-1') });
    api.setUserPhoto(bob.id, { uniqueId: 'b1', data: imageBytes('image/jpeg', 'bob-1') });

    await say(group, alice, '第一句');
    advance(hour);
    await say(group, alice, '第二句');
    advance(10 * hour);
    await say(group, alice, '第三句');
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(1);

    await say(group, bob, '我也来了');
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(2);
    expect(Object.keys(await avatars())).toHaveLength(3);
  });

  it('私聊：会话的头像就是对方的头像，发言人也是它；按 user id 认，和群里的同一个人是同一份', async () => {
    const { api, avatars, rowAvatar, fileTag, say, count } = await setup();
    api.setChatPhoto(group.id, undefined);
    api.setUserPhoto(bob.id, { uniqueId: 'b1', data: imageBytes('image/jpeg', 'bob-1') });

    await say(bobChat, bob, '在吗');
    const src = (await avatars())[String(bob.id)];
    expect(src).toBeDefined();
    expect(await fileTag(src!)).toBe('bob-1');
    expect(await rowAvatar(bobChat.id)).toBe(src);
    expect(count('getChat')).toBe(0);

    // 同一个人在群里说话：不再取
    await say(group, bob, '群里也说一句');
    expect(count('getUserProfilePhotos')).toBe(1);
  });

  it('换头像的服务消息：重取，接口里是新的；删头像的服务消息：不发请求，没有了', async () => {
    const { api, avatars, rowAvatar, fileTag, say, announce, count } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    api.setUserPhoto(alice.id, undefined);
    await say(group, alice, '你好');
    const first = (await avatars())[String(group.id)];
    expect(await fileTag(first!)).toBe('group-1');

    api.setChatPhoto(group.id, { uniqueId: 'g2', data: imageBytes('image/jpeg', 'group-2') });
    await announce({
      new_chat_photo: [{ file_id: 'x', file_unique_id: 'y', width: 160, height: 160 }],
    });
    expect(count('getChat')).toBe(2);
    const second = (await avatars())[String(group.id)];
    expect(second).not.toBe(first);
    expect(await fileTag(second!)).toBe('group-2');
    expect(await rowAvatar(group.id)).toBe(second);

    api.setChatPhoto(group.id, undefined);
    await announce({ delete_chat_photo: true });
    expect(count('getChat')).toBe(2);
    expect((await avatars())[String(group.id)]).toBeUndefined();
    expect(await rowAvatar(group.id)).toBeUndefined();
  });

  it('人隔一天、有新消息时重取（没换不下载，换了是新的）；没到一天不取', async () => {
    const { api, avatars, fileTag, say, count, advance } = await setup();
    api.setChatPhoto(group.id, undefined);
    api.setUserPhoto(alice.id, { uniqueId: 'a1', data: imageBytes('image/jpeg', 'alice-1') });
    await say(group, alice, '早');
    const first = (await avatars())[String(alice.id)];
    const downloads = api.downloads.length;

    advance(23 * hour);
    await say(group, alice, '还没到一天');
    expect(count('getUserProfilePhotos')).toBe(1);

    advance(2 * hour);
    await say(group, alice, '过了一天');
    expect(count('getUserProfilePhotos')).toBe(2);
    // 唯一标识没变：不下载，头像不变
    expect(api.downloads).toHaveLength(downloads);
    expect((await avatars())[String(alice.id)]).toBe(first);

    // 换了头像：再过一天、来了新消息才看得到
    api.setUserPhoto(alice.id, { uniqueId: 'a2', data: imageBytes('image/jpeg', 'alice-2') });
    await say(group, alice, '换了头像，但还没到一天');
    expect((await avatars())[String(alice.id)]).toBe(first);
    advance(day + 1);
    await say(group, alice, '又过了一天');
    expect(count('getUserProfilePhotos')).toBe(3);
    expect(await fileTag((await avatars())[String(alice.id)]!)).toBe('alice-2');
  });

  it('群隔七天、有新消息时重取（补上错过的换头像）；没到七天不取', async () => {
    const { api, avatars, fileTag, say, count, advance } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    api.setUserPhoto(alice.id, undefined);
    await say(group, alice, '你好');

    // 离线期间换了头像，服务消息没收到
    api.setChatPhoto(group.id, { uniqueId: 'g2', data: imageBytes('image/jpeg', 'group-2') });
    advance(6 * day);
    await say(group, alice, '六天后');
    expect(count('getChat')).toBe(1);
    expect(await fileTag((await avatars())[String(group.id)]!)).toBe('group-1');

    advance(day + 1);
    await say(group, alice, '七天后');
    expect(count('getChat')).toBe(2);
    expect(await fileTag((await avatars())[String(group.id)]!)).toBe('group-2');
  });

  it('没设头像：接口里没有，不算失败（再来消息不重取）', async () => {
    const { api, avatars, rowAvatar, say, count } = await setup();
    api.setChatPhoto(group.id, undefined);
    api.setUserPhoto(alice.id, undefined);

    await say(group, alice, '你好');
    await say(group, alice, '再说一句');
    expect(await avatars()).toEqual({});
    expect(await rowAvatar(group.id)).toBeUndefined();
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(1);
  });

  it('请求失败：接口里没有，消息照常处理；隔一小时以内不再试，过了一小时、又见到时再试', async () => {
    const { api, service, avatars, say, count, advance } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    api.setUserPhoto(alice.id, { uniqueId: 'a1', data: imageBytes('image/jpeg', 'alice-1') });
    api.failCalls('getChat', { status: 500, description: 'Internal Server Error' });
    api.failCalls('getUserProfilePhotos', { status: 429, description: 'Too Many Requests' });

    await say(group, alice, '你好');
    expect(await avatars()).toEqual({});
    const failures = service.entries.filter((entry) => entry.msg === 'avatar.fetch_failed');
    expect(failures).toHaveLength(2);
    // 日志里没有 token、下载地址
    expect(JSON.stringify(failures)).not.toContain(token);
    expect(JSON.stringify(failures)).not.toContain('/file/');

    advance(59 * 60_000);
    await say(group, alice, '还没到一小时');
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(1);

    advance(60_000);
    await say(group, alice, '过了一小时');
    expect(count('getChat')).toBe(2);
    expect(count('getUserProfilePhotos')).toBe(2);
    expect(Object.keys(await avatars())).toHaveLength(2);
  });

  it('下载失败：以前的头像留着；隔一小时以后再试', async () => {
    const { api, avatars, fileTag, say, count, advance } = await setup();
    api.setChatPhoto(group.id, undefined);
    api.setUserPhoto(alice.id, { uniqueId: 'a1', data: imageBytes('image/jpeg', 'alice-1') });
    await say(group, alice, '你好');
    const first = (await avatars())[String(alice.id)];

    // 一天后换了头像，新的那张下载失败
    const broken = api.setUserPhoto(alice.id, {
      uniqueId: 'a2',
      data: imageBytes('image/jpeg', 'alice-2'),
    })!;
    api.addFile(broken, imageBytes('image/jpeg', 'alice-2'), { failing: true });
    advance(day + 1);
    await say(group, alice, '换了头像');
    expect(count('getUserProfilePhotos')).toBe(2);
    expect((await avatars())[String(alice.id)]).toBe(first);

    advance(30 * 60_000);
    await say(group, alice, '半小时后');
    expect(count('getUserProfilePhotos')).toBe(2);

    api.setUserPhoto(alice.id, { uniqueId: 'a3', data: imageBytes('image/jpeg', 'alice-3') });
    advance(31 * 60_000);
    await say(group, alice, '一小时后');
    expect(count('getUserProfilePhotos')).toBe(3);
    expect(await fileTag((await avatars())[String(alice.id)]!)).toBe('alice-3');
  });

  it('取头像慢的时候，消息照常记录、回复照常发出，不等它', async () => {
    const { api, service, avatars } = await setup();
    api.setChatPhoto(group.id, undefined);
    const photo = api.setUserPhoto(alice.id, {
      uniqueId: 'a1',
      data: imageBytes('image/jpeg', 'alice-1'),
    })!;
    const release = api.holdFile(photo);

    api.push({ chat: group, from: alice, text: 'nori 你好' });
    await waitUntil(() => api.delivered.some((item) => item.text === '好的'));
    expect(await avatars()).toEqual({});
    expect(api.downloads).toContain(`files/${photo}`);

    release();
    await waitUntil(async () => (await avatars())[String(alice.id)] !== undefined);
    await service.avatars.settled();
  });

  it('退出时正在取的那一个不记：不算失败，记录里没有它', async () => {
    const { api, service, stop } = await setup();
    api.setChatPhoto(group.id, undefined);
    const photo = api.setUserPhoto(alice.id, {
      uniqueId: 'a1',
      data: imageBytes('image/jpeg', 'alice-1'),
    })!;
    api.holdFile(photo);
    api.push({ chat: group, from: alice, text: '你好' });
    await waitUntil(() => api.downloads.includes(`files/${photo}`));

    // 照服务退出的先后：先关头像的服务，再停 Telegram（连接池关掉，下载以出错结束）
    service.avatars.close();
    await stop();
    await service.avatars.settled();
    expect(service.webState.avatar('telegram', String(alice.id))).toBeUndefined();
    expect(service.entries.some((entry) => entry.msg === 'avatar.fetch_failed')).toBe(false);
  });

  it('白名单外的群不取', async () => {
    const { api, say, count } = await setup();
    api.setChatPhoto(outside.id, { uniqueId: 'o1', data: imageBytes('image/jpeg', 'outside') });
    api.setChatPhoto(group.id, undefined);
    api.setUserPhoto(alice.id, undefined);

    api.push({ chat: outside, from: bob, text: '外面的消息' });
    // 白名单里的群随后来一条，等它记下、它的头像取完：外面那条早就处理过了
    await say(group, alice, '里面的消息');
    expect(api.calls.filter((call) => call.method === 'getChat')).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ chat_id: group.id }) }),
    ]);
    expect(
      api.calls.filter(
        (call) => call.method === 'getUserProfilePhotos' && call.body.user_id === bob.id,
      ),
    ).toEqual([]);
    expect(count('getUserProfilePhotos')).toBe(1);
  });

  it('关着网页服务（前端没接头像的服务）时不取', async () => {
    const { api, say, count } = await setup({ withAvatars: false });
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    api.setUserPhoto(alice.id, { uniqueId: 'a1', data: imageBytes('image/jpeg', 'alice-1') });

    await say(group, alice, '你好');
    await say(bobChat, bob, '在吗');
    expect(count('getChat')).toBe(0);
    expect(count('getUserProfilePhotos')).toBe(0);
  });

  it('以群的身份发的消息（匿名管理员）不当发言人取，接口里用群的那份', async () => {
    const { api, avatars, send, count } = await setup();
    api.setChatPhoto(group.id, { uniqueId: 'g1', data: imageBytes('image/jpeg', 'group-1') });
    const anonymous: TelegramUser = { id: 1087968824, is_bot: true, first_name: 'Group' };

    await send({ chat: group, from: anonymous, sender_chat: group, text: '公告' });
    expect(count('getChat')).toBe(1);
    expect(count('getUserProfilePhotos')).toBe(0);
    // 这条消息的发言人 id 是群的 chat id：面板按它找到的是群的头像
    expect(Object.keys(await avatars())).toEqual([String(group.id)]);
  });
});

// ─── 接口：头像的服务配一个假的「去平台取」当测试数据 ─────────────────────────

type Received = {
  [K in keyof ServerEvents]: { event: K; data: ServerEvents[K] };
}[keyof ServerEvents];

/**
 * 装一套：核心服务（没有模型），Telegram 的一个群（-1001）、Bob 的私聊（12）、一个网页会话；头像的服务接上一个
 * 假的「去平台取」：photos 里有的是有头像（唯一标识、内容的 tag），没有的是没头像。面板连着 SSE，收到的事件按顺序
 * 记下（hello 除外）
 */
async function apiSetup() {
  const service = await testService();
  const groupId = await service.storage.createConversation({
    platform: 'telegram',
    platformConversationId: '-1001',
    title: '读书会',
  });
  const privateId = await service.storage.createConversation({
    platform: 'telegram',
    platformConversationId: '12',
    title: '与 Bob 的私聊',
  });
  const webId = await service.storage.createConversation({ platform: 'web' });
  const photos = new Map<string, { key: string; tag: string }>();
  const report = service.avatars.connect('telegram', async (subject) => {
    const photo = photos.get(subject.id);
    if (!photo) return { kind: 'none' };
    return {
      kind: 'found',
      key: photo.key,
      mediaType: 'image/jpeg',
      download: async () => jpegBytes(`|${photo.tag}`),
    };
  });
  cleanups.push(() => service.avatars.close());

  const response = await service.request('/api/events');
  const reader = response.body!.getReader();
  cleanups.push(() => reader.cancel());
  const received: Received[] = [];
  let buffer = '';
  const decoder = new TextDecoder();
  void (async () => {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      buffer += decoder.decode(r.value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop()!;
      for (const block of blocks) {
        const lines = block.split('\n');
        const event = lines.find((l) => l.startsWith('event: '))?.slice(7);
        const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
        if (event && data && event !== 'hello') {
          received.push({ event, data: JSON.parse(data) } as Received);
        }
      }
    }
  })().catch(() => {});
  while (service.events.size === 0) await new Promise((resolve) => setTimeout(resolve, 5));

  /** 头像都取完、事件都推完以后，收到的事件（取走） */
  const events = async (): Promise<Received[]> => {
    await service.avatars.settled();
    await service.relay.settled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    return received.splice(0);
  };
  const json = async <T>(path: string) => (await service.request(path)).json() as Promise<T>;
  const rows = async () =>
    Object.fromEntries(
      (await json<ConversationsResponse>('/api/conversations')).conversations.map((row) => [
        row.id,
        row.avatar,
      ]),
    );
  return { service, groupId, privateId, webId, photos, report, events, json, rows };
}

describe('头像的接口', () => {
  it('会话行的头像：群是群的，私聊是对方的；网页会话、还没取的没有。GET /api/avatars 列出有头像的全部对象', async () => {
    const { service, groupId, privateId, webId, photos, report, events, json, rows } =
      await apiSetup();
    expect(await json<AvatarsResponse>('/api/avatars')).toEqual({ avatars: {} });

    photos.set('-1001', { key: 'g1', tag: 'group' });
    photos.set('12', { key: 'b1', tag: 'bob' });
    photos.set('11', { key: 'a1', tag: 'alice' });
    report({ kind: 'group', id: '-1001' }, 'seen');
    report({ kind: 'person', id: '12' }, 'seen');
    report({ kind: 'person', id: '11' }, 'seen');
    // 没头像的人不进列表
    report({ kind: 'person', id: '13' }, 'seen');
    await events();

    const { avatars } = await json<AvatarsResponse>('/api/avatars');
    expect(Object.keys(avatars)).toEqual(['telegram']);
    expect(Object.keys(avatars.telegram!).sort()).toEqual(['-1001', '11', '12']);
    for (const src of Object.values(avatars.telegram!))
      expect(src).toMatch(/^\/api\/files\/.+\.jpg$/);
    const tag = async (src: string) =>
      new TextDecoder()
        .decode(await (await service.request(src)).arrayBuffer())
        .split('|')
        .at(-1);
    expect(await tag(avatars.telegram!['-1001']!)).toBe('group');
    expect(await tag(avatars.telegram!['11']!)).toBe('alice');

    const byId = await rows();
    expect(byId[groupId]).toBe(avatars.telegram!['-1001']);
    expect(byId[privateId]).toBe(avatars.telegram!['12']);
    expect(byId[webId]).toBeUndefined();
    // 单个会话的接口里也是同一行
    const detail = await json<{ conversation: { avatar?: string } }>(
      `/api/conversations/${groupId}`,
    );
    expect(detail.conversation.avatar).toBe(avatars.telegram!['-1001']);
  });

  it('变了推 avatar 事件，对得上会话的另推那一行；只是取过一遍、没变的不推', async () => {
    const { groupId, privateId, photos, report, events, rows } = await apiSetup();
    photos.set('-1001', { key: 'g1', tag: 'group-1' });
    photos.set('11', { key: 'a1', tag: 'alice' });
    report({ kind: 'group', id: '-1001' }, 'seen');
    report({ kind: 'person', id: '11' }, 'seen');

    const first = await events();
    const groupSrc = (await rows())[groupId];
    expect(first.map(({ event }) => event)).toEqual(['avatar', 'conversation', 'avatar']);
    expect(first[0]!.data).toEqual({ platform: 'telegram', id: '-1001', src: groupSrc });
    expect(first[1]!.data).toMatchObject({ id: groupId, avatar: groupSrc });
    // 群友没有会话：只有 avatar 事件
    expect(first[2]!.data).toMatchObject({ platform: 'telegram', id: '11' });

    // 平台说换了，但唯一标识没变：不推
    report({ kind: 'group', id: '-1001' }, 'changed');
    expect(await events()).toEqual([]);

    // 换了
    photos.set('-1001', { key: 'g2', tag: 'group-2' });
    report({ kind: 'group', id: '-1001' }, 'changed');
    const changed = await events();
    const newSrc = (await rows())[groupId];
    expect(newSrc).not.toBe(groupSrc);
    expect(changed.map(({ event }) => event)).toEqual(['avatar', 'conversation']);
    expect(changed[0]!.data).toEqual({ platform: 'telegram', id: '-1001', src: newSrc });
    expect(changed[1]!.data).toMatchObject({ id: groupId, avatar: newSrc });

    // 删了：avatar 事件没有 src，会话那一行没有头像
    report({ kind: 'group', id: '-1001' }, 'removed');
    const removed = await events();
    expect(removed.map(({ event }) => event)).toEqual(['avatar', 'conversation']);
    expect(removed[0]!.data).toEqual({ platform: 'telegram', id: '-1001' });
    expect('avatar' in removed[1]!.data).toBe(false);
    expect((await rows())[groupId]).toBeUndefined();

    // 私聊的对方有了头像：推的是私聊那一行
    photos.set('12', { key: 'b1', tag: 'bob' });
    report({ kind: 'person', id: '12' }, 'seen');
    const bob = await events();
    expect(bob.map(({ event }) => event)).toEqual(['avatar', 'conversation']);
    expect(bob[1]!.data).toMatchObject({ id: privateId, avatar: (await rows())[privateId] });
  });
});

describe('排队的先后', () => {
  /**
   * 头像的服务接上一个假的「去平台取」：photos 里有的是有头像；Alice（11）的那次先扣着，等 release 才回，
   * 好让后面报告的都排在队里。calls 记着每次去取的是谁
   */
  async function queued() {
    const service = await testService();
    const photos = new Map<string, string>();
    const calls: string[] = [];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const report = service.avatars.connect('telegram', async (subject) => {
      calls.push(subject.id);
      if (subject.id === '11') await held;
      const key = photos.get(subject.id);
      if (key === undefined) return { kind: 'none' };
      return {
        kind: 'found',
        key,
        mediaType: 'image/jpeg',
        download: async () => jpegBytes(`|${key}`),
      };
    });
    cleanups.push(() => service.avatars.close());
    // 先让 Alice 占着队列
    report({ kind: 'person', id: '11' }, 'seen');
    await waitUntil(() => calls.includes('11'));
    return { service, photos, calls, report, release };
  }

  for (const first of ['seen', 'changed'] as const) {
    it(`排着的「${first === 'seen' ? '见到' : '换了'}」后面跟「删了」「换了」：最后取的是平台上最新的`, async () => {
      const { service, photos, calls, report, release } = await queued();
      const group = { kind: 'group', id: '-1001' } as const;

      report(group, first);
      report(group, 'removed');
      // 删了以后群又换上了新头像
      photos.set('-1001', 'g2');
      report(group, 'changed');
      release();
      await waitUntil(() => service.webState.avatar('telegram', '-1001') !== undefined);
      await service.avatars.settled();

      expect(service.webState.avatar('telegram', '-1001')).toMatchObject({ key: 'g2' });
      expect(service.avatars.src('telegram', '-1001')).toBeDefined();
      // 删了之前排着的那项作废，只取了一次
      expect(calls.filter((id) => id === '-1001')).toHaveLength(1);
    });
  }

  it('排着的时候再见到、再说换了：不再排，只取一次', async () => {
    const { service, photos, calls, report, release } = await queued();
    const group = { kind: 'group', id: '-1001' } as const;
    photos.set('-1001', 'g1');

    report(group, 'seen');
    report(group, 'seen');
    report(group, 'changed');
    release();
    await waitUntil(() => service.webState.avatar('telegram', '-1001') !== undefined);
    await service.avatars.settled();
    expect(calls.filter((id) => id === '-1001')).toHaveLength(1);
    expect(service.webState.avatar('telegram', '-1001')).toMatchObject({ key: 'g1' });
  });

  it('正在取的时候说换了：取完再取一次', async () => {
    const { service, photos, calls, report, release } = await queued();
    const alice = { kind: 'person', id: '11' } as const;
    photos.set('11', 'a1');

    report(alice, 'changed');
    release();
    await waitUntil(() => calls.filter((id) => id === '11').length === 2);
    await service.avatars.settled();
    expect(calls.filter((id) => id === '11')).toHaveLength(2);
  });

  it('正在取的时候再见到：不再排，只取这一次', async () => {
    const { service, photos, calls, report, release } = await queued();
    const alice = { kind: 'person', id: '11' } as const;
    photos.set('11', 'a1');

    // 开头那次「见到」已经在取了：这几次是正在取的时候又见到
    report(alice, 'seen');
    report(alice, 'seen');
    release();
    await waitUntil(() => service.webState.avatar('telegram', '11') !== undefined);
    await service.avatars.settled();
    expect(calls.filter((id) => id === '11')).toHaveLength(1);
    expect(service.webState.avatar('telegram', '11')).toMatchObject({ key: 'a1' });
  });
});
