import { describe, expect, it } from 'vitest';
import { zero } from '../widgets/today/useToday';
import { mockHistory } from './stats-preset';

const today = { ...zero(), date: '2026-12-22', timeZone: 'Asia/Shanghai', callsBeforeToday: 900 };

describe('过去各天的模拟数据', () => {
  it('每一天：各会话的回复数、token 加起来等于这一天的总数，命中缓存不比输入多', () => {
    for (const total of [3, 52, 400]) {
      const { days, conversations } = mockHistory(today, [{ id: 'c1', title: '读书会' }], total);
      expect(days.length).toBeGreaterThan(0);
      for (const day of days) {
        const sum = (at: 1 | 2 | 3 | 4) => day.conversations.reduce((a, c) => a + c[at], 0);
        const purposes = (key: 'inputTokens' | 'cacheReadTokens' | 'outputTokens') =>
          Object.values(day.tokensByPurpose).reduce((a, t) => a + t[key], 0);
        expect(sum(1)).toBe(day.replies);
        expect(sum(2)).toBe(purposes('inputTokens'));
        expect(sum(3)).toBe(purposes('cacheReadTokens'));
        expect(sum(4)).toBe(purposes('outputTokens'));
        for (const [i, , input, cache] of day.conversations) {
          expect(conversations[i]).toBeDefined();
          expect(cache).toBeLessThanOrEqual(input);
        }
      }
    }
  });
  it('有的日子有 worker 的 token，有的没有', () => {
    const { days } = mockHistory(today, [], 52);
    const withWorker = days.filter((d) => d.tokensByPurpose.worker.inputTokens > 0);
    expect(withWorker.length).toBeGreaterThan(0);
    expect(withWorker.length).toBeLessThan(days.length);
  });
  it('有几个会话只有 token，从来没有回复', () => {
    const { days } = mockHistory(today, [], 52);
    const replied = new Set<number>(),
      used = new Set<number>();
    for (const [i, replies, input] of days.flatMap((d) => d.conversations)) {
      if (replies > 0) replied.add(i);
      if (input > 0) used.add(i);
    }
    const quiet = [...used].filter((i) => !replied.has(i));
    expect(quiet).toHaveLength(3);
  });
});
