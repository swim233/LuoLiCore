import { describe, expect, it } from 'vitest';
import {
  convsLoaded,
  defaultPreview,
  headOf,
  previewEntries,
  previewOf,
  unreadTotal,
} from './preview-rules';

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

describe('预览选中哪个会话', () => {
  it('刚打开：列表里排在最前面、有未读的那个', () => {
    expect(defaultPreview(list(0, 0, 3, 1))).toBe('c2');
  });
  it('都没有未读：列表里最前面的（最近有消息的）', () => {
    expect(defaultPreview(list(0, 0))).toBe('c0');
  });
  it('没有会话：什么都不选', () => {
    expect(defaultPreview([])).toBeNull();
    expect(previewOf([], 'c1')).toBeNull();
  });
  it('用户点过的优先，不管未读', () => {
    expect(previewOf(list(0, 0, 3), 'c1')).toBe('c1');
  });
  it('点过的会话没了：回到默认的', () => {
    expect(previewOf(list(0, 2), 'gone')).toBe('c1');
  });
  it('没点过：用默认的', () => {
    expect(previewOf(list(0, 2), null)).toBe('c1');
  });
});

const rows = (n: number, from = 1) => Array.from({ length: n }, (_, i) => ({ seq: from + i }));
const seqs = (es: ReturnType<typeof previewEntries<{ seq: number }>>) =>
  es.map((e) => (e.kind === 'new' ? 'new' : e.row.seq));

describe('预览里放哪些消息', () => {
  it('只放最近的几条', () => {
    expect(
      seqs(previewEntries(rows(10), { readSeq: 10, unread: 0, hasMore: false, limit: 4 })),
    ).toEqual([7, 8, 9, 10]);
  });
  it('有未读：已读位置之后的第一条前面画分隔线，不论谁发的', () => {
    expect(seqs(previewEntries(rows(6), { readSeq: 4, unread: 2, hasMore: false }))).toEqual([
      1,
      2,
      3,
      4,
      'new',
      5,
      6,
    ]);
  });
  it('没有未读：不画', () => {
    expect(seqs(previewEntries(rows(3), { readSeq: 3, unread: 0, hasMore: false }))).toEqual([
      1, 2, 3,
    ]);
  });
  it('第一条未读不在显示的几条里：不画', () => {
    expect(
      seqs(previewEntries(rows(10), { readSeq: 2, unread: 8, hasMore: false, limit: 3 })),
    ).toEqual([8, 9, 10]);
  });
  it('第一条未读还没取到（更早的消息没取完）：不画', () => {
    expect(seqs(previewEntries(rows(5, 50), { readSeq: 10, unread: 40, hasMore: true }))).toEqual([
      50, 51, 52, 53, 54,
    ]);
  });
  it('更早的消息没取完、但已读位置落在已取到的范围里：照常画', () => {
    expect(seqs(previewEntries(rows(5, 50), { readSeq: 52, unread: 2, hasMore: true }))).toEqual([
      50,
      51,
      52,
      'new',
      53,
      54,
    ]);
  });
  it('没有消息：什么都没有', () => {
    expect(previewEntries([], { readSeq: 0, unread: 3, hasMore: false })).toEqual([]);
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
