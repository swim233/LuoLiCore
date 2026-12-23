import type { TelegramUpdate } from '@chat-adapter/telegram';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage } from '../core/index.js';
import { contactEvents } from './contacts.js';
import {
  historyOf,
  recordingLogger,
  replying,
  startTestTelegram,
  testTelegramSettings,
  waitUntil,
} from './test-kit.js';

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const date = Date.parse('2026-12-01T08:00:00.000Z') / 1000;
const at = '2026-12-01T08:00:00.000Z';
const stranger = { id: 21, is_bot: false, first_name: '小', last_name: '明', username: 'xiaoming' };
const strangerChat = { id: 21, type: 'private', first_name: '小' };
const outside = { id: -2002, type: 'supergroup', title: '外面的群' };
const inside = { id: -1001, type: 'supergroup', title: '读书会' };

const allowed = { chats: new Set(['-1001']), users: new Set(['12']), botId: '999' };
const eventsOf = (...updates: object[]) =>
  contactEvents(
    updates.map((update, i) => ({ update_id: i + 1, ...update }) as TelegramUpdate),
    allowed,
  );
const message = (fields: object) => ({ message: { message_id: 1, date, ...fields } });
/** bot 在一个聊天里的身份变了 */
const member = (chat: object, status: string, fields: object = {}) => ({
  my_chat_member: {
    chat,
    from: stranger,
    date,
    old_chat_member: { status: 'left' },
    new_chat_member: { status, ...fields },
  },
});
const seenGroup = { type: 'seen', kind: 'group', id: '-2002', name: '外面的群', at };
const leftGroup = { type: 'left', id: '-2002', name: '外面的群', at };

describe('一批更新里要报告的人和群', () => {
  it('白名单外的人私聊：只有是谁和时间，内容、种类都不带；别的 bot、白名单里的、编辑、频道的不报', () => {
    const seen = {
      type: 'seen',
      kind: 'person',
      id: '21',
      name: '小 明',
      username: '@xiaoming',
      at,
    };
    const from = { chat: strangerChat, from: stranger };
    expect(
      eventsOf(
        message({ ...from, text: '在吗' }),
        message({ ...from, caption: '看图', photo: [{ file_id: 'p', width: 1, height: 1 }] }),
        message({ ...from, text: '/start abc' }),
      ),
    ).toEqual([seen, seen, seen]);

    expect(
      eventsOf(
        message({ ...from, from: { ...stranger, is_bot: true }, text: '我是 bot' }),
        message({ chat: { id: 12, type: 'private' }, from: { ...stranger, id: 12 }, text: '嗨' }),
        { edited_message: { message_id: 1, date, edit_date: date, ...from, text: '改了' } },
        { channel_post: { message_id: 1, date, chat: { id: -5, type: 'channel', title: '频道' } } },
        message({ chat: { id: -5, type: 'channel', title: '频道' }, text: '频道的' }),
      ),
    ).toEqual([]);
  });

  it('群里来了消息：白名单外的报群和时间，不带是谁发的；白名单里的只说明 bot 在里面', () => {
    expect(
      eventsOf(
        message({ chat: outside, from: stranger, text: '大家好' }),
        message({ chat: inside, from: stranger, text: '大家好' }),
      ),
    ).toEqual([seenGroup, { type: 'allowed', id: '-1001' }]);
  });

  it('my_chat_member：在群里的算有动静，被移出的（含被限制以后不在群里的）是 left，不看白名单；私聊、频道的不管', () => {
    expect(
      eventsOf(
        member(outside, 'member'),
        member(outside, 'administrator'),
        member(outside, 'restricted', { is_member: true }),
      ),
    ).toEqual([seenGroup, seenGroup, seenGroup]);
    expect(
      eventsOf(
        member(outside, 'left'),
        member(outside, 'kicked'),
        member(outside, 'restricted', { is_member: false }),
        member(inside, 'kicked'),
      ),
    ).toEqual([leftGroup, leftGroup, leftGroup, { type: 'left', id: '-1001', name: '读书会', at }]);
    expect(
      eventsOf(
        member(strangerChat, 'kicked'),
        member({ id: -5, type: 'channel', title: '频道' }, 'administrator'),
      ),
    ).toEqual([]);
  });

  it('移出成员的服务消息：移出的是 bot 自己才是 left，别人的算有动静', () => {
    expect(
      eventsOf(
        message({ chat: outside, from: stranger, left_chat_member: { id: 999, is_bot: true } }),
        message({ chat: outside, from: stranger, left_chat_member: stranger }),
      ),
    ).toEqual([leftGroup, seenGroup]);
  });

  it('群升级成超级群：旧群、新群里的两条服务消息报的一样，新的带着旧的 id，旧的是 left；新的在白名单里时只说明在里面', () => {
    const old = { id: -300, type: 'group', title: '外面的群' };
    const moved = [
      { ...seenGroup, previousId: '-300' },
      { ...leftGroup, id: '-300' },
    ];
    expect(
      eventsOf(
        message({ chat: old, from: stranger, migrate_to_chat_id: -2002 }),
        message({ chat: outside, from: stranger, migrate_from_chat_id: -300 }),
      ),
    ).toEqual([...moved, ...moved]);
    expect(eventsOf(message({ chat: inside, from: stranger, migrate_from_chat_id: -300 }))).toEqual(
      [
        { type: 'allowed', id: '-1001' },
        { type: 'left', id: '-300', name: '读书会', at },
      ],
    );
  });
});

it('报告时出错：只记日志，不带消息内容；这一批消息照常记录', async () => {
  const storage = createMemoryStorage();
  const { logger, entries } = recordingLogger();
  let reports = 0;
  const { api, close } = await startTestTelegram(replying('好的'), {
    settings: testTelegramSettings({ chats: new Set(['-1001']) }),
    logger,
    storage,
    contacts: () => {
      reports++;
      throw new Error('坏了');
    },
  });
  cleanups.push(close);
  const chat = { id: -1001, type: 'supergroup' as const, title: '读书会' };
  api.push({ chat, from: stranger, text: '第一条' }, { chat, from: stranger, text: '第二条' });
  await waitUntil(async () => (await historyOf(storage, chat.id)).length === 2);
  expect(reports).toBeGreaterThan(0);
  const failed = entries.filter(
    (entry) => entry.fields.detail === 'Telegram update observer failed',
  );
  expect(failed.length).toBeGreaterThan(0);
  expect(JSON.stringify(failed)).not.toContain('第一条');
});
