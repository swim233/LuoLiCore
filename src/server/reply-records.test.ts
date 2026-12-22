import { describe, expect, it } from 'vitest';
import { createReplyRecords } from './reply-records.js';

describe('按回复分开记', () => {
  const counters = (active?: (replyId: string) => boolean) => {
    const records = createReplyRecords(() => ({ count: 0 }), active);
    return (conversationId: string, replyId: string) => ++records.of(conversationId, replyId).count;
  };

  it('同一次回复接着数，另一次回复从头数；会话之间互不影响', () => {
    const count = counters();
    expect([count('c1', 'r1'), count('c1', 'r1'), count('c2', 'r9'), count('c1', 'r1')]).toEqual([
      1, 2, 1, 3,
    ]);
    expect(count('c1', 'r2')).toBe(1);
    expect(count('c2', 'r9')).toBe(2);
  });

  it('旧的回复还没完（它派的 worker 还在做）时，两边轮流记，谁也不清掉谁的', () => {
    const active = new Set(['r1', 'r2']);
    const count = counters((replyId) => active.has(replyId));
    expect([
      count('c1', 'r1'),
      count('c1', 'r2'),
      count('c1', 'r1'),
      count('c1', 'r2'),
      count('c1', 'r1'),
    ]).toEqual([1, 1, 2, 2, 3]);
  });

  it('完了的，这个会话里又有别的回复要记时丢掉；没完的留着', () => {
    const active = new Set(['r1', 'r2']);
    const count = counters((replyId) => active.has(replyId));
    count('c1', 'r1');
    count('c1', 'r2');
    active.delete('r1');
    active.add('r3');
    expect(count('c1', 'r3')).toBe(1);
    expect(count('c1', 'r1')).toBe(1);
    expect(count('c1', 'r2')).toBe(2);
  });
});
