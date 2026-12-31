import { describe, expect, it } from 'vitest';
import { byGroup, lastReplyAt, revealBy } from './related-rules';

const iso = (h: number) => new Date(2026, 11, 8, h).toISOString();
const ms = (h: number) => new Date(2026, 11, 8, h).getTime();

describe('最近一次回复', () => {
  const base = { loaded: [], statusConv: null, statusAt: 0, convId: 'c1' };

  it('会话的最后一条就是洛璃的回复：用它的时间', () => {
    expect(lastReplyAt({ ...base, last: { role: 'assistant', createdAt: iso(10) } })).toBe(ms(10));
  });

  it('取到的消息里最后一条洛璃的回复；状态里记着的是这个会话的就一起比，取最晚的', () => {
    const loaded = [
      { role: 'assistant' as const, createdAt: iso(8) },
      { role: 'user' as const, createdAt: iso(9) },
      { role: 'assistant' as const, createdAt: iso(7), event: true },
    ];
    expect(lastReplyAt({ ...base, loaded })).toBe(ms(8));
    expect(lastReplyAt({ ...base, loaded, statusConv: 'c1', statusAt: ms(12) })).toBe(ms(12));
    // 状态里的是别的会话的：不用
    expect(lastReplyAt({ ...base, loaded, statusConv: 'c2', statusAt: ms(12) })).toBe(ms(8));
  });
});

describe('记忆页把修改框露出来', () => {
  /* 列表的可视区是 100 到 500，下内边距 8 */
  const by = (top: number, bottom: number, onlyInView?: boolean) =>
    revealBy({ top, bottom }, { top: 100, bottom: 500 }, { top: 0, bottom: 8 }, onlyInView);

  it('露在外面多少滚多少（另留 8），整个看得见不滚', () => {
    expect(by(200, 300)).toBe(0);
    expect(by(450, 550)).toBe(66);
    expect(by(60, 160)).toBe(-48);
  });

  it('别处引起的：整个在可视区外面的不滚，还看得见一部分的照样露出来', () => {
    expect(by(-500, -300, true)).toBe(0);
    expect(by(-50, 100, true)).toBe(0);
    expect(by(500, 640, true)).toBe(0);
    expect(by(900, 1100, true)).toBe(0);
    expect(by(60, 160, true)).toBe(-48);
    expect(by(450, 550, true)).toBe(66);
    // 本人打开、打字的：不在眼前也滚过去
    expect(by(-500, -300)).toBe(-608);
  });
});

describe('来自群聊的按群归拢', () => {
  it('同一个群的放在一起，时间取最近的一条', () => {
    const at = (conversationId: string, content: string, h: number) => ({
      conversationId,
      title: conversationId,
      content,
      updatedAt: iso(h),
    });
    expect(byGroup([at('a', '一', 8), at('b', '二', 9), at('a', '三', 10)])).toEqual([
      { conversationId: 'a', title: 'a', updatedAt: iso(10), contents: ['一', '三'] },
      { conversationId: 'b', title: 'b', updatedAt: iso(9), contents: ['二'] },
    ]);
  });
});
