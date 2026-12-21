import { describe, expect, it } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import {
  conversationTitle,
  displayName,
  isAllowed,
  isAllowedChat,
  type TelegramRaw,
} from './message.js';

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice', last_name: 'Liddell' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };

function message(fields: Partial<TelegramRaw>): TelegramRaw {
  return { message_id: 7, date: 1793340120, chat: group, from: alice, ...fields };
}

describe('消息转换', () => {
  it('显示名：名 + 空格 + 姓；没有姓时只有名', () => {
    expect(displayName(alice)).toBe('Alice Liddell');
    expect(displayName(bob)).toBe('Bob');
  });

  it('会话标题：群为群名，私聊为「与 显示名 的私聊」', () => {
    expect(conversationTitle(group)).toBe('读书会');
    expect(
      conversationTitle({ id: 11, type: 'private', first_name: 'Alice', last_name: 'Liddell' }),
    ).toBe('与 Alice Liddell 的私聊');
    expect(conversationTitle({ id: 22, type: 'private', first_name: 'Bob' })).toBe('与 Bob 的私聊');
  });
});

describe('白名单', () => {
  const allow = { chats: new Set(['-1001']), users: new Set(['11']) };

  it('群看 chat id，私聊看发送者 id，频道不工作', () => {
    expect(isAllowed(message({ text: 'x' }), allow)).toBe(true);
    expect(isAllowed(message({ chat: { ...group, id: -1002 } }), allow)).toBe(false);
    const privateChat = (user: TelegramUser): TelegramChat => ({ id: user.id, type: 'private' });
    expect(isAllowed(message({ chat: privateChat(alice) }), allow)).toBe(true);
    expect(isAllowed(message({ chat: privateChat(bob), from: bob }), allow)).toBe(false);
    expect(isAllowed(message({ chat: { id: -1001, type: 'channel' } }), allow)).toBe(false);
  });

  it('只有 chat id 时（任务到点）：负数是群，看群；正数是私聊，就是对方的用户 id，看用户', () => {
    expect(isAllowedChat('-1001', allow)).toBe(true);
    expect(isAllowedChat('-1002', allow)).toBe(false);
    expect(isAllowedChat('11', allow)).toBe(true);
    expect(isAllowedChat('22', allow)).toBe(false);
    // 群 id 不会因为碰巧在用户名单里就算允许，反过来也一样
    expect(isAllowedChat('-1001', { chats: new Set(), users: new Set(['-1001']) })).toBe(false);
    expect(isAllowedChat('11', { chats: new Set(['11']), users: new Set() })).toBe(false);
  });
});
