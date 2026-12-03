import { describe, expect, it } from 'vitest';
import {
  avatarChar,
  heroKind,
  heroNumber,
  layoutOf,
  restConvs,
  topConvs,
  unreadTotal,
} from './card-rules';
import type { ConvLike } from './card-rules';

const c = (id: string, minutesAgo: number, unread = 0): ConvLike => ({
  id,
  lastAt: new Date(Date.UTC(2026, 10, 30, 12, 0) - minutesAgo * 60_000).toISOString(),
  unread,
});
const ids = (list: ConvLike[]) => list.map((x) => x.id);

describe('大字', () => {
  it('未读数是各会话未读之和；有未读时大字是未读数，没有时是会话数', () => {
    const list = [c('a', 1, 2), c('b', 2, 0), c('c', 3, 3)];
    expect(unreadTotal(list)).toBe(5);
    expect(heroKind(list)).toBe('unread');
    expect(heroNumber(list, 'unread')).toBe(5);
    const read = list.map((x) => ({ ...x, unread: 0 }));
    expect(heroKind(read)).toBe('count');
    expect(heroNumber(read, 'count')).toBe(3);
  });
  it('没有会话：未读 0、会话数 0', () => {
    expect(unreadTotal([])).toBe(0);
    expect(heroKind([])).toBe('count');
    expect(heroNumber([], 'count')).toBe(0);
  });
});

describe('放在最前面的几个会话', () => {
  it('有未读的排前，各按最后一条消息的时间，新的在前', () => {
    const list = [c('a', 5, 0), c('b', 30, 1), c('c', 10, 4), c('d', 20, 2), c('e', 1, 0)];
    expect(ids(topConvs(list))).toEqual(['c', 'd', 'b']);
  });
  it('未读的不够三个，用没有未读的补，补的也按时间', () => {
    const list = [c('a', 5, 0), c('b', 30, 1), c('c', 10, 0), c('d', 1, 0)];
    expect(ids(topConvs(list))).toEqual(['b', 'd', 'a']);
  });
  it('一个未读都没有：最近的三个', () => {
    const list = [c('a', 50), c('b', 5), c('c', 20), c('d', 1)];
    expect(ids(topConvs(list))).toEqual(['d', 'b', 'c']);
  });
  it('不到三个会话：有几个出几个；没有会话是空的', () => {
    expect(ids(topConvs([c('a', 5, 1), c('b', 1)]))).toEqual(['a', 'b']);
    expect(topConvs([])).toEqual([]);
  });
  it('时间相同的保持原来的先后', () => {
    const list = [c('a', 5), c('b', 5), c('c', 5), c('d', 5)];
    expect(ids(topConvs(list))).toEqual(['a', 'b', 'c']);
  });
  it('不改传进来的数组', () => {
    const list = [c('a', 5), c('b', 1)];
    const copy = [...list];
    topConvs(list);
    expect(list).toEqual(copy);
  });
});

describe('列表里剩下的会话', () => {
  it('格子里没有的那些，照原来的顺序', () => {
    const list = [c('a', 1, 0), c('b', 2, 0), c('c', 3, 5), c('d', 4, 0), c('e', 5, 1)];
    const tops = topConvs(list);
    expect(ids(tops)).toEqual(['c', 'e', 'a']);
    expect(ids(restConvs(list, tops))).toEqual(['b', 'd']);
  });
  it('格子把会话占完了：没有剩下的', () => {
    const list = [c('a', 1), c('b', 2)];
    expect(restConvs(list, topConvs(list))).toEqual([]);
  });
});

describe('卡片怎么排', () => {
  it('小形态：不看宽高', () => {
    expect(layoutOf('small', 340, 232)).toBe('small');
    expect(layoutOf('small', 900, 600)).toBe('small');
  });
  it('又宽又高：格子加列表', () => {
    expect(layoutOf('large', 720, 480)).toBe('tiles');
    expect(layoutOf('large', 520, 322)).toBe('tiles');
  });
  it('宽而矮：左边大字、右边列表', () => {
    expect(layoutOf('large', 720, 232)).toBe('side');
    expect(layoutOf('large', 1400, 321)).toBe('side');
  });
  it('窄的：上面一条大字、下面列表', () => {
    expect(layoutOf('large', 340, 480)).toBe('strip');
    expect(layoutOf('large', 519, 900)).toBe('strip');
  });
});

describe('头像里的字', () => {
  it('标题的第一个字，按码点取', () => {
    expect(avatarChar('星空观测站')).toBe('星');
    expect(avatarChar('  周末打球')).toBe('周');
    expect(avatarChar('😀 群')).toBe('😀');
    expect(avatarChar('CLI 会话')).toBe('C');
  });
  it('标题是空的用备用的字', () => {
    expect(avatarChar('', '群')).toBe('群');
    expect(avatarChar('   ')).toBe('·');
  });
});
