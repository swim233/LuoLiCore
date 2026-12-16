import { describe, expect, it } from 'vitest';
import { convsLoaded, currentOf, defaultConv, headOf, unreadTotal } from './conv-rules';

describe('会话的数据取到过没有', () => {
  it('连上着就是取到了；连不上时看手上有没有：取到过的留着，第一次取就连不上的没有', () => {
    expect(convsLoaded('ready', false)).toBe(true);
    expect(convsLoaded('down', true)).toBe(true);
    expect(convsLoaded('down', false)).toBe(false);
    expect(convsLoaded('loading', false)).toBe(false);
  });
});

describe('未读数', () => {
  it('各会话的未读之和；没有会话是 0', () => {
    expect(unreadTotal([{ unread: 2 }, { unread: 0 }, { unread: 3 }])).toBe(5);
    expect(unreadTotal([])).toBe(0);
  });
});

const list = (...u: number[]) => u.map((unread, i) => ({ id: 'c' + i, unread }));
const st = (cur: string | null, isNew = false) => ({ cur, isNew });

describe('页面刚打开时选中哪个会话', () => {
  it('列表里排在最前面、有未读的那个', () => {
    expect(defaultConv(list(0, 0, 3, 1))).toBe('c2');
  });
  it('都没有未读：列表里最前面的（最近有消息的）', () => {
    expect(defaultConv(list(0, 0))).toBe('c0');
  });
  it('没有会话：什么都不选', () => {
    expect(defaultConv([])).toBeNull();
    expect(currentOf([], st('c1'))).toBeNull();
  });
});

describe('当前会话', () => {
  it('用户选过的优先，不管未读', () => {
    expect(currentOf(list(0, 0, 3), st('c1'))).toBe('c1');
  });
  it('选过的会话没了：回到默认的', () => {
    expect(currentOf(list(0, 2), st('gone'))).toBe('c1');
  });
  it('没选过：用默认的', () => {
    expect(currentOf(list(0, 2), st(null))).toBe('c1');
  });
  it('写新对话时没有当前会话，哪怕选过别的、有未读的', () => {
    expect(currentOf(list(0, 2), st('c0', true))).toBeNull();
    expect(currentOf(list(0, 2), st(null, true))).toBeNull();
  });
});

describe('哪些消息带头像和名字', () => {
  it('同一个人连着说的只有第一条带', () => {
    expect(headOf(['a', 'a', 'b', 'b', 'b', 'a'])).toEqual([true, false, true, false, false, true]);
  });
  it('洛璃、自己、事件不带头像，也把一串断开', () => {
    expect(headOf(['a', null, 'a'])).toEqual([true, false, true]);
  });
  it('没有消息', () => {
    expect(headOf([])).toEqual([]);
  });
});
