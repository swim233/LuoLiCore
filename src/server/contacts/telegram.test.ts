import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { afterEach, expect, it } from 'vitest';
import type { TelegramSettings } from '../../telegram/config.js';
import { imageBytes, startFakeTelegram } from '../../telegram/fake-api.js';
import { startTelegramFrontend } from '../telegram.js';
import {
  answer,
  openPanel,
  recordingLogger,
  scripted,
  testService,
  waitUntil,
} from '../test-kit.js';
import type { AvatarEvent, TelegramGroupsResponse, TelegramUsersResponse } from '../types.js';

// 白名单外的人和群，从假的 Bot API 到接口的整条路：照服务的接法装配。上限、间隔这些规矩见 service.test.ts

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const outside: TelegramChat = { id: -2002, type: 'supergroup', title: '外面的群' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const stranger: TelegramUser = {
  id: 21,
  is_bot: false,
  first_name: '小明',
  username: 'xiaoming',
};
const strangerChat: TelegramChat = { id: 21, type: 'private', first_name: '小明' };

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** 时间：这一天的第几点。消息上的时间（秒）和接口里的（ISO） */
const at = (hour: number) => `2026-12-01T${String(hour).padStart(2, '0')}:00:00.000Z`;
const date = (hour: number) => Date.parse(at(hour)) / 1000;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'luoli-contacts-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const api = await startFakeTelegram();
  cleanups.push(() => api.close());
  const service = await testService({
    model: scripted(answer('好的')),
    webDbPath: join(dir, 'web.db'),
    avatarClock: () => new Date(at(23)),
  });
  cleanups.push(() => service.webState.close());
  cleanups.push(() => service.sessions!.close(0, 300));
  const settings: TelegramSettings = {
    chats: new Set([String(group.id)]),
    users: new Set(),
    wakeWords: ['nori'],
    staleMs: 60 * 60_000,
    rich: false,
    usage: false,
    waitMs: 20,
    maxWaitMs: 200,
  };
  const { logger, entries } = recordingLogger();
  const frontend = await startTelegramFrontend({
    config: { token: '123456:TEST-token_abc', apiUrl: api.url, settings: () => settings },
    redact: service.secrets.redact,
    sessions: service.sessions!,
    storage: service.observed,
    logger,
    live: service.live,
    status: service.status,
    pollTimeoutSeconds: 1,
    avatars: service.avatars,
    contacts: service.contacts,
  });
  cleanups.push(() => frontend.stop());
  cleanups.push(() => service.avatars.close());
  const json = async <T>(path: string) => (await service.request(path)).json() as Promise<T>;
  /** 群里说一句（几点说的），等它记进历史：前面推的更新这时都处理过了 */
  const say = async (hour: number, text: string) => {
    api.push({ chat: group, from: alice, text, date: date(hour) });
    await waitUntil(async () => {
      const found = await service.storage.findConversation('telegram', String(group.id));
      const last = found && (await service.storage.overview(found.id))?.last;
      return last?.text === text;
    }, 5000);
    return (await service.storage.findConversation('telegram', String(group.id)))!.id;
  };
  /** bot 在一个群里的身份变了 */
  const member = (chat: TelegramChat, status: string, hour: number) =>
    api.pushUpdate({
      my_chat_member: {
        chat,
        from: stranger,
        date: date(hour),
        old_chat_member: { status: 'member', user: { id: 999 } },
        new_chat_member: { status, user: { id: 999 } },
      },
    });
  return {
    api,
    dir,
    service,
    settings,
    logs: () => [...entries, ...service.entries],
    say,
    member,
    count: (method: string) => api.calls.filter((call) => call.method === method).length,
    users: async () => (await json<TelegramUsersResponse>('/api/telegram/users')).users,
    groups: async () => (await json<TelegramGroupsResponse>('/api/telegram/groups')).groups,
  };
}

it('白名单外的人私聊（文字、图片、/start）：只记下是谁和时间，内容不进库、日志、事件，不回复、不建会话；取了名单才去取头像', async () => {
  const t = await setup();
  const panel = await openPanel(t.service.request, (cleanup) => cleanups.push(cleanup));
  t.api.setUserPhoto(stranger.id, { uniqueId: 'x1', data: imageBytes('image/jpeg', 'x-1') });
  t.api.addFile('secret-photo', imageBytes('image/jpeg', 'secret'));
  const from = { chat: strangerChat, from: stranger };
  t.api.push(
    { ...from, text: '暗号甲乙丙', date: date(8) },
    {
      ...from,
      caption: '暗号丁戊己',
      photo: [{ file_id: 'secret-photo', width: 8, height: 8 }],
      date: date(9),
    },
    {
      ...from,
      text: '/start 暗号庚辛壬',
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
      date: date(10),
    },
  );
  await waitUntil(
    () => t.logs().filter((entry) => entry.msg === 'telegram.ignored').length === 3,
    5000,
  );

  // 库里一行，只有这几列
  const db = new DatabaseSync(join(t.dir, 'web.db'), { readOnly: true });
  const rows = db.prepare('SELECT * FROM telegram_contacts').all();
  db.close();
  expect(rows.map((row) => ({ ...row }))).toEqual([
    {
      id: '21',
      kind: 'person',
      name: '小明',
      username: '@xiaoming',
      first_at: at(8),
      last_at: at(10),
      gone: 0,
    },
  ]);
  const files = readdirSync(t.dir).map((name) => readFileSync(join(t.dir, name)));
  for (const secret of ['暗号', 'secret-photo', '/start']) {
    expect(files.some((data) => data.includes(secret))).toBe(false);
    expect(JSON.stringify(t.logs())).not.toContain(secret);
    expect(JSON.stringify(panel.received)).not.toContain(secret);
  }
  // 日志里关于这个人的，只有原来就有的那一行，不带种类
  const about = t.logs().filter((entry) => JSON.stringify(entry.fields).includes('"21"'));
  expect(about.map((entry) => entry.msg)).toEqual(Array(3).fill('telegram.ignored'));
  for (const { fields } of about) {
    expect(fields).toEqual({ chatType: 'private', chatId: '21', userId: '21' });
  }
  expect(await t.service.storage.overviews()).toEqual([]);
  expect(panel.received.map(({ event }) => event)).toEqual(['hello']);
  expect(t.api.delivered).toEqual([]);
  expect(t.count('sendChatAction')).toBe(0);
  expect(t.api.downloads).toEqual([]);
  expect(t.count('getUserProfilePhotos')).toBe(0);

  expect(await t.users()).toEqual([
    {
      id: '21',
      name: '小明',
      username: '@xiaoming',
      lastAt: at(10),
      conversationIds: [],
      contacted: true,
    },
  ]);
  await waitUntil(() => panel.of('avatar').length > 0);
  expect(panel.of<AvatarEvent>('avatar')).toMatchObject([{ platform: 'telegram', id: '21' }]);
  expect(t.count('getUserProfilePhotos')).toBe(1);
});

it('用户的名单：发过言的和私聊过的合在一起，最近的在前；两样都是的一条，名字、用户名、时间取新的那一份；后来加进白名单的照样在', async () => {
  const t = await setup();
  const conversationId = await t.say(8, '大家好');
  const bob: TelegramUser = { id: 12, is_bot: false, first_name: 'Bob', username: 'bob' };
  t.api.push({ chat: group, from: bob, text: '我也在', date: date(9) });
  t.api.push({
    chat: { id: 11, type: 'private', first_name: 'Alice' },
    from: { ...alice, first_name: 'Alice 新名字', username: 'alice' },
    text: '私聊',
    date: date(10),
  });
  t.api.push({ chat: { id: 12, type: 'private' }, from: bob, text: '私聊', date: date(7) });
  t.api.push({ chat: strangerChat, from: stranger, text: '私聊', date: date(11) });
  await waitUntil(async () => (await t.users()).length === 3, 5000);

  const expected = [
    { id: '21', name: '小明', username: '@xiaoming', lastAt: at(11), conversationIds: [] },
    {
      id: '11',
      name: 'Alice 新名字',
      username: '@alice',
      lastAt: at(10),
      conversationIds: [conversationId],
    },
    { id: '12', name: 'Bob', username: '@bob', lastAt: at(9), conversationIds: [conversationId] },
  ].map((user) => ({ ...user, contacted: true }));
  expect(await t.users()).toEqual(expected);
  t.settings.users = new Set(['21']);
  expect(await t.users()).toEqual(expected);
});

it('群的名单：有会话的和 bot 被拉进去的合在一起，最近的在前；移出的不在（有会话的也不在），再拉进来又在；升级成超级群换成新的 id', async () => {
  const t = await setup();
  t.api.setChatPhoto(outside.id, undefined);
  t.member(outside, 'member', 7);
  const conversationId = await t.say(8, '大家好');
  const reading = { id: '-1001', name: '读书会', lastAt: at(8), conversationId };
  const other = { id: '-2002', name: '外面的群', lastAt: at(7) };
  // 读书会的：白名单里的来了消息就取
  await waitUntil(() => t.count('getChat') === 1);
  expect(await t.groups()).toEqual([reading, other]);
  await waitUntil(() => t.count('getChat') === 2);

  // 外面的群里来了消息：只有时间变，不建会话
  t.api.push({ chat: outside, from: stranger, text: '群里说的', date: date(9) });
  await waitUntil(async () => (await t.groups())[0]!.id === '-2002', 5000);
  expect(await t.groups()).toEqual([{ ...other, lastAt: at(9) }, reading]);
  expect(await t.service.storage.findConversation('telegram', '-2002')).toBeUndefined();
  expect(JSON.stringify(t.logs())).not.toContain('群里说的');

  t.member(outside, 'left', 10);
  t.member(group, 'kicked', 10);
  await waitUntil(async () => (await t.groups()).length === 0, 5000);

  t.member(group, 'member', 11);
  t.member({ ...outside, id: -300, type: 'group' }, 'member', 11);
  await waitUntil(async () => (await t.groups()).length === 2, 5000);
  t.api.push({
    chat: { ...outside, id: -300, type: 'group' },
    from: stranger,
    migrate_to_chat_id: -2003,
    date: date(12),
  } as Parameters<typeof t.api.push>[0]);
  await waitUntil(async () => (await t.groups())[0]?.id === '-2003', 5000);
  expect(await t.groups()).toEqual([{ id: '-2003', name: '外面的群', lastAt: at(12) }, reading]);
});
