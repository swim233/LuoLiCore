import { describe, expect, it } from 'vitest';
import { lastReplyAt, scheduledFirst } from './related-rules';

const iso = (h: number) => new Date(2026, 11, 8, h).toISOString();
const ms = (h: number) => new Date(2026, 11, 8, h).getTime();

describe('任务的次序', () => {
  it('定时的在前、监听的在后，各自保持原来的次序', () => {
    const tasks = [{ id: 1, monitor: {} }, { id: 2 }, { id: 3, monitor: {} }, { id: 4 }];
    expect(scheduledFirst(tasks).map((t) => t.id)).toEqual([2, 4, 1, 3]);
    expect(scheduledFirst([])).toEqual([]);
  });
});

describe('最近一次回复', () => {
  const base = { loaded: [], statusConv: null, statusAt: 0, convId: 'c1' };

  it('什么都没有：没回复过（或回复都在没取到的消息里）', () => {
    expect(lastReplyAt(base)).toBeNull();
    // 最后一条是群友的话、没取到别的：不知道
    expect(lastReplyAt({ ...base, last: { role: 'user', createdAt: iso(9) } })).toBeNull();
  });

  it('会话的最后一条就是洛璃的回复：用它的时间', () => {
    expect(lastReplyAt({ ...base, last: { role: 'assistant', createdAt: iso(10) } })).toBe(ms(10));
  });

  it('事件（任务到点）不是回复，不算', () => {
    expect(
      lastReplyAt({ ...base, last: { role: 'assistant', createdAt: iso(10), event: 'task' } }),
    ).toBeNull();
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
