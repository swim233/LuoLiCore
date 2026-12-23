import { describe, expect, it } from 'vitest';
import { chatMatches, knownChats, listChats } from './chats-rules';
import type { Conversation } from './types';

const conv = (over: Partial<Conversation>): Conversation => ({
  id: 'c',
  platform: 'telegram',
  kind: 'group',
  title: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastAt: '2026-12-01T00:00:00.000Z',
  messages: 0,
  segments: 0,
  unread: 0,
  readSeq: 0,
  memories: 0,
  ...over,
});

const chats = knownChats([
  conv({ id: 'a', platformConversationId: '-100111', title: '读书会' }),
  conv({
    id: 'b',
    platformConversationId: '-222',
    title: 'Star Club',
    lastAt: '2026-12-02T00:00:00.000Z',
  }),
  conv({ id: 'p', kind: 'private', platformConversationId: '700000001' }),
  conv({ id: 'w', platform: 'web', kind: 'web' }),
]);

describe('knownChats', () => {
  it('只取 Telegram 的群，最近的在前', () => {
    expect(chats.map((c) => c.id)).toEqual(['-222', '-100111']);
  });
});

describe('chatMatches', () => {
  it('搜群名（不分大小写）、id（带不带 - 都行）', () => {
    const [star] = chats;
    expect(['star', '-222', '222', '读书'].map((q) => chatMatches(star!, q))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });
});

describe('listChats', () => {
  const list = (q: string) =>
    listChats({ chats, names: { '-333': '旧群' }, allowed: ['-100111', '-333', '-444'], q });

  it('允许的照名单的次序，没有会话的用核心服务给的名称；可添加的是其余有过会话的群', () => {
    const r = list('');
    expect(r.chosen.map((c) => [c.id, c.title])).toEqual([
      ['-100111', '读书会'],
      ['-333', '旧群'],
      ['-444', undefined],
    ]);
    expect(r.rest.map((c) => c.id)).toEqual(['-222']);
    expect(r.newId).toBeUndefined();
  });

  it('能直接添加的是至少 5 位的负数，且不在名单里、不是某个群', () => {
    expect(list(' -55555 ').newId).toBe('-55555');
    for (const q of ['55555', '-5555', '-222', '-444', '-55555a', '群'])
      expect(list(q).newId).toBeUndefined();
  });
});
