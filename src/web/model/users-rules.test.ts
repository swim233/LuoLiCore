import { describe, expect, it } from 'vitest';
import type { TelegramUser } from '../../server/types';
import { listOf, putIdBack } from './users-rules';

const user = (id: string, name: string): TelegramUser => ({
  id,
  name,
  lastAt: '2026-01-01T00:00:00.000Z',
  conversationIds: [],
});

describe('选人', () => {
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
