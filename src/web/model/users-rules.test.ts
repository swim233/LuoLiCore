import { describe, expect, it } from 'vitest';
import type { TelegramUser } from '../../server/types';
import {
  convOptions,
  everyone,
  listOf,
  matches,
  nameOf,
  newIdOf,
  nextPages,
  putIdBack,
  shownCount,
  popRows,
  CONTACTED,
  isContacted,
} from './users-rules';

const user = (
  id: string,
  name: string,
  username?: string,
  conversationIds: string[] = [],
): TelegramUser => ({
  id,
  name,
  ...(username ? { username } : {}),
  lastAt: '2026-01-01T00:00:00.000Z',
  conversationIds,
});

describe('选人', () => {
  const ming = { id: '700000001', user: user('700000001', 'Ming 小明', '@XiaoMing') };

  it('搜显示名、用户名（带不带 @）、id，不分大小写', () => {
    for (const q of ['', ' ', 'ming 小', '小明', 'xiaoming', '@XIAO', '0000001'])
      expect(matches(ming, q), q).toBe(true);
    expect(matches(ming, '@小明')).toBe(false);
    // 刚打了一个 @：有用户名的都列着
    expect(matches(ming, '@')).toBe(true);
    expect(matches({ id: '700000002', user: user('700000002', '甲') }, '@')).toBe(false);
    expect(matches(ming, 'nobody')).toBe(false);
  });

  it('合并名单：发过言的在前，没有记录的跟在后面，名字取私聊的会话名里对方的、都没有就写 id', () => {
    const all = everyone([user('1', '甲')], ['9', '1', '', '9', '8'], {
      '8': '与 阿远 的私聊',
      '1': '与 甲的旧名字 的私聊',
    });
    expect(all.map((p) => [p.id, nameOf(p)])).toEqual([
      ['1', '甲'],
      ['9', '9'],
      ['8', '阿远'],
    ]);
    expect(matches(all[2]!, '阿远')).toBe(true);
  });

  it('直接添加：至少 5 位、谁都不是的数字', () => {
    expect(newIdOf([ming], ' 12345 ')).toBe('12345');
    for (const q of ['1234', '012345', '-100123', '12345a', ming.id])
      expect(newIdOf([ming], q), q).toBeUndefined();
  });

  it('要列的人：登录通知只从允许私聊的里选、不能直接添加；所有者还能选允许私聊、没发过言的', () => {
    const base = {
      users: [user('1', '甲'), user('2', '乙')],
      names: {},
      allowed: ['2', '900000'],
      single: '2',
      q: '',
      conv: '',
    };
    const ids = (list: readonly { id: string }[]) => list.map((p) => p.id);
    expect(ids(listOf({ ...base, role: 'allowed' }).rest)).toEqual(['1']);
    expect(ids(listOf({ ...base, role: 'owner' }).rest)).toEqual(['1', '900000']);
    expect(ids(listOf({ ...base, role: 'owner', q: '900000' }).rest)).toEqual(['900000']);
    expect(ids(listOf({ ...base, role: 'notify' }).rest)).toEqual(['900000']);
    // 已经选着的也照搜索词过滤
    expect(listOf({ ...base, role: 'owner', q: '甲' }).seen).toEqual([]);
    expect(listOf({ ...base, role: 'owner', q: '123456' }).newId).toBe('123456');
    expect(listOf({ ...base, role: 'notify', q: '123456' }).newId).toBeUndefined();
  });

  it('按群筛选的选项只列群，人多的在前', () => {
    const users = [user('1', '甲', undefined, ['a', 'dm']), user('2', '乙', undefined, ['b', 'a'])];
    const title = (id: string) => ({ a: 'A 群', b: 'B 群' })[id];
    expect(convOptions(users, title)).toEqual([
      { id: 'a', title: 'A 群', n: 2 },
      { id: 'b', title: 'B 群', n: 1 },
    ]);
  });

  it('先画 8 个；搜索、筛选、点「显示更多」以后一次最多多画 50 个', () => {
    expect(shownCount(0, false)).toBe(8);
    expect(shownCount(0, true)).toBe(50);
    expect(shownCount(nextPages(0, false), false)).toBe(50);
    expect(shownCount(nextPages(1, false), false)).toBe(100);
    expect(shownCount(nextPages(0, true), true)).toBe(100);
  });

  it('撤销移出：放回原来的位置，只管这一个人', () => {
    // 移出以后又加了人
    expect(putIdBack(['a', 'c', 'd'], ['a', 'b', 'c'], 'b')).toEqual(['a', 'b', 'c', 'd']);
    // 先移 a 再移 b，按移出的次序撤销
    const afterA = putIdBack(['c'], ['a', 'b', 'c'], 'a');
    expect(afterA).toEqual(['a', 'c']);
    expect(putIdBack(afterA, ['b', 'c'], 'b')).toEqual(['a', 'b', 'c']);
    // 原来旁边的都不在了
    expect(putIdBack(['x'], ['a', 'b'], 'b')).toEqual(['x', 'b']);
    expect(putIdBack(['a', 'b'], ['a', 'b'], 'b')).toEqual(['a', 'b']);
  });
});

describe('popRows', () => {
  const users = ['1', '2', '3'].map((id) => ({
    id,
    name: 'u' + id,
    lastAt: '',
    conversationIds: [],
  }));
  const ids = (q: string, single: string) =>
    popRows({ role: 'owner', users, names: {}, allowed: [], single, q }).rows.map((p) => p.id);

  it('没搜索时现在设着的人不列；搜索时在本来的位置', () => {
    expect(ids('', '2')).toEqual(['1', '3']);
    expect(ids('u', '2')).toEqual(['1', '2', '3']);
  });

  it('没有记录的现在的人，搜得到', () => {
    expect(ids('', '99999')).toEqual(['1', '2', '3']);
    expect(ids('9999', '99999')).toEqual(['99999']);
  });
});

describe('私聊过的人', () => {
  const user = (id: string, contacted?: true) => ({
    id,
    name: 'u' + id,
    lastAt: '',
    conversationIds: id === '1' ? ['c1'] : [],
    contacted,
  });
  const users = [user('1'), user('2', true), user('3', true)];

  it('只算还没允许的；筛选时没记录的 id 不列', () => {
    const contacted = (allowed: string[]) =>
      users.filter((u) => isContacted(u, allowed)).map((u) => u.id);
    expect(contacted([])).toEqual(['2', '3']);
    expect(contacted(['2'])).toEqual(['3']);
    const { seen, rest } = listOf({
      role: 'allowed',
      users,
      names: {},
      allowed: ['2', '9'],
      single: '',
      q: '',
      conv: CONTACTED,
    });
    expect([seen, rest].map((list) => list.map((p) => p.id))).toEqual([[], ['3']]);
  });
});
