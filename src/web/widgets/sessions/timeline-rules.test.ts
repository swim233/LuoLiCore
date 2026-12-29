import { describe, expect, it } from 'vitest';
import { dividerSeqOf, openOf } from './timeline-rules';

/** 单数是用户的，双数是洛璃的 */
const rows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: 'm' + (i + 1),
    seq: i + 1,
    role: (i + 1) % 2 ? ('user' as const) : ('assistant' as const),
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
});
