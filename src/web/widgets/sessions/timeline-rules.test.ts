import { describe, expect, it } from 'vitest';
import { anchorOf, dividerSeqOf, openOf, startOf } from './timeline-rules';
import type { Open, Place } from './timeline-rules';

/** 单数是用户的，双数是洛璃的 */
const rows = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({
    id: 'm' + (from + i),
    seq: from + i,
    role: (from + i) % 2 ? ('user' as const) : ('assistant' as const),
  }));
const open = (o: Partial<Parameters<typeof openOf>[0]> = {}) =>
  openOf({
    conv: 'c',
    token: 1,
    web: false,
    unread: 0,
    readSeq: 0,
    hasMore: false,
    rows: rows(10),
    ...o,
  });

describe('选中一个会话那一刻定下的', () => {
  it('有未读：停在已读位置之后的第一条', () => {
    const o = open({ unread: 3, readSeq: 7 });
    expect(o).toMatchObject({ hadUnread: true, readSeq: 7, anchorId: 'm8' });
  });
  it('网页会话有未读：停在已读位置之后洛璃的第一条，跳过自己发的', () => {
    expect(open({ web: true, unread: 2, readSeq: 6 }).anchorId).toBe('m8');
    expect(open({ web: true, unread: 2, readSeq: 7 }).anchorId).toBe('m8');
  });
  it('没有未读：到底（没有要停的那一条）', () => {
    expect(open({ unread: 0, readSeq: 10 })).toMatchObject({ hadUnread: false, anchorId: null });
  });
  it('第一条未读还没取到（更早的消息没取完）：停在取到的最上面一条', () => {
    const o = open({ unread: 40, readSeq: 5, hasMore: true, rows: rows(10, 50) });
    expect(o.anchorId).toBe('m50');
  });
  it('更早的消息没取完、但已读位置落在已取到的范围里：照常停在第一条未读', () => {
    const o = open({ unread: 2, readSeq: 58, hasMore: true, rows: rows(10, 50) });
    expect(o.anchorId).toBe('m59');
  });
});

describe('「以下是新消息」画在哪', () => {
  it('打开时有未读：画在已读位置之后的第一条前面，不论谁发的；网页会话画在洛璃的第一条前面', () => {
    for (const [readSeq, any, hers] of [
      [7, 8, 8],
      [6, 7, 8],
    ] as const) {
      const o = open({ unread: 3, readSeq });
      expect(dividerSeqOf(o, rows(10), false)).toBe(any);
      const w = open({ web: true, unread: 2, readSeq });
      expect(dividerSeqOf(w, rows(10), false)).toBe(hers);
    }
  });
  it('之后标了已读也不动：看的是打开那一刻的已读位置', () => {
    const o = open({ unread: 3, readSeq: 7 });
    expect(dividerSeqOf(o, rows(12), false)).toBe(8);
  });
  it('打开时没有未读：不画', () => {
    expect(dividerSeqOf(open(), rows(10), false)).toBeNull();
  });
  it('第一条未读还没取到：先不画，取到以后再画', () => {
    const o = open({ unread: 40, readSeq: 5, hasMore: true, rows: rows(10, 50) });
    expect(dividerSeqOf(o, rows(10, 50), true)).toBeNull();
    expect(dividerSeqOf(o, rows(60, 1), true)).toBe(6);
  });
  it('还没打开（没有记录）：不画', () => {
    expect(dividerSeqOf(null, rows(3), false)).toBeNull();
  });
});

describe('摆好时停在哪', () => {
  const at = (key: string, top = 30): Place => ({ conv: 'c', at: { key, top } });
  const has =
    (...keys: string[]) =>
    (k: string) =>
      keys.includes(k);
  it('没有记着的位置，或记着的是别的会话：照打开的规矩', () => {
    expect(startOf(null, 'c', has())).toEqual({ kind: 'open' });
    expect(startOf(at('m3'), 'other', has('m3'))).toEqual({ kind: 'open' });
  });
  it('记着停在某一条：回到那一条和它离顶边的距离', () => {
    expect(startOf(at('m3', 41), 'c', has('m3'))).toEqual({ kind: 'at', key: 'm3', top: 41 });
  });
  it('记着的那一条已经不在了：照打开的规矩', () => {
    expect(startOf(at('m3'), 'c', has('m4'))).toEqual({ kind: 'open' });
  });
  it('记着停在最底下：回到最底下，哪怕有未读（窗口没焦点时看到底的，未读还挂着）', () => {
    expect(startOf({ conv: 'c', at: 'bottom' }, 'c', has())).toEqual({ kind: 'bottom' });
  });
});

describe('起点换算成要停的那一条', () => {
  const op: Open = {
    conv: 'c',
    token: 1,
    web: false,
    hadUnread: true,
    readSeq: 7,
    anchorId: 'm8',
  };
  it('停在某一条：那一条和它离顶边的距离', () => {
    expect(anchorOf({ kind: 'at', key: 'm3', top: 41 }, 8, op)).toEqual({ key: 'm3', top: 41 });
  });
  it('停在最底下：不要停的那一条，哪怕画了分隔线', () => {
    expect(anchorOf({ kind: 'bottom' }, 8, op)).toEqual({ key: null });
  });
  it('照打开的规矩：画了分隔线停在分隔线，没画停在打开时记的那一条，没有未读到底', () => {
    expect(anchorOf({ kind: 'open' }, 8, op)).toEqual({ key: 'new-divider' });
    expect(anchorOf({ kind: 'open' }, null, op)).toEqual({ key: 'm8' });
    expect(anchorOf({ kind: 'open' }, null, { ...op, hadUnread: false, anchorId: null })).toEqual({
      key: null,
    });
    expect(anchorOf({ kind: 'open' }, null, null)).toEqual({ key: null });
  });
});
