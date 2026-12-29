import { describe, expect, it } from 'vitest';
import { mergeSlots, nowTick, tickReadout, tickSpan } from './ticks';

/** 288 段里只在指定的几段有数 */
const slotsOf = (pairs: Record<number, number>) =>
  Array.from({ length: 288 }, (_, i) => pairs[i] ?? 0);

describe('mergeSlots：5 分钟合并成每小时 2、3、4 根', () => {
  const slots = slotsOf({ 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 11: 9, 12: 1 });
  it('3 根是 20 分钟一根（4 段）', () => {
    const v = mergeSlots(slots, 3);
    expect(v).toHaveLength(72);
    expect(v.slice(0, 4)).toEqual([10, 18, 9, 1]);
  });
  it('不论几根，合计不变', () => {
    for (const per of [2, 3, 4]) {
      expect(mergeSlots(slots, per).reduce((a, b) => a + b, 0)).toBe(38);
    }
  });
});

describe('nowTick：现在落在哪一根', () => {
  it('每根管 60 ÷ per 分钟：14:30 在 3 根时是第 14 × 3 + 1 根', () => {
    expect(nowTick(14, 30, 3)).toBe(43);
    expect(nowTick(14, 19, 3)).toBe(42);
    expect(nowTick(14, 20, 3)).toBe(43);
    expect(nowTick(14, 40, 3)).toBe(44);
  });
});

describe('悬停一根的小标签：时段和数', () => {
  it('3 根时 14:20–14:40 是第 43 根', () => {
    expect(tickSpan(43, 3)).toBe('14:20–14:40');
    expect(tickReadout(43, 3, 3)).toBe('14:20–14:40 · 3');
  });
});
