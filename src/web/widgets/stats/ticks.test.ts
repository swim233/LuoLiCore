import { describe, expect, it } from 'vitest';
import {
  GRID_CLEAR_Y,
  LIFT_MAX_PX,
  TAG_CLEAR_Y,
  TICK_MIN_H,
  ZERO_H,
  liftFactor,
  mergeSlots,
  normalizeSlots,
  nowTick,
  tickAtX,
  tickGeometry,
  tickHeight,
  tickReadout,
  tickSpan,
} from './ticks';

/** 288 段里只在指定的几段有数 */
const slotsOf = (pairs: Record<number, number>) =>
  Array.from({ length: 288 }, (_, i) => pairs[i] ?? 0);

describe('normalizeSlots', () => {
  it('补成 288 项，负数、小数、NaN 当 0 或取整', () => {
    const s = normalizeSlots([1.4, -3, Number.NaN, 2.6]);
    expect(s).toHaveLength(288);
    expect(s.slice(0, 5)).toEqual([1, 0, 0, 3, 0]);
  });
});

describe('mergeSlots：5 分钟合并成每小时 2、3、4 根', () => {
  const slots = slotsOf({ 0: 1, 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 11: 9, 12: 1 });
  it('2 根是 30 分钟一根（6 段）', () => {
    const v = mergeSlots(slots, 2);
    expect(v).toHaveLength(48);
    expect(v.slice(0, 3)).toEqual([21, 16, 1]);
  });
  it('3 根是 20 分钟一根（4 段）', () => {
    const v = mergeSlots(slots, 3);
    expect(v).toHaveLength(72);
    expect(v.slice(0, 4)).toEqual([10, 18, 9, 1]);
  });
  it('4 根是 15 分钟一根（3 段）', () => {
    const v = mergeSlots(slots, 4);
    expect(v).toHaveLength(96);
    expect(v.slice(0, 5)).toEqual([6, 15, 7, 9, 1]);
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
  it('2 根和 4 根', () => {
    expect(nowTick(9, 29, 2)).toBe(18);
    expect(nowTick(9, 30, 2)).toBe(19);
    expect(nowTick(9, 14, 4)).toBe(36);
    expect(nowTick(9, 15, 4)).toBe(37);
  });
  it('0 点整是第 0 根，23:59 是最后一根；超出的夹进去', () => {
    expect(nowTick(0, 0, 3)).toBe(0);
    expect(nowTick(23, 59, 3)).toBe(71);
    expect(nowTick(23, 59, 4)).toBe(95);
    expect(nowTick(25, 0, 3)).toBe(71);
  });
});

describe('悬停一根的小标签：时段和数', () => {
  it('3 根时 14:20–14:40 是第 43 根', () => {
    expect(tickSpan(43, 3)).toBe('14:20–14:40');
    expect(tickReadout(43, 3, 3)).toBe('14:20–14:40 · 3');
  });
  it('2 根、4 根的时段；第一根从 00:00 起，最后一根到 24:00 止', () => {
    expect(tickSpan(1, 2)).toBe('00:30–01:00');
    expect(tickSpan(37, 4)).toBe('09:15–09:30');
    expect(tickSpan(0, 3)).toBe('00:00–00:20');
    expect(tickSpan(71, 3)).toBe('23:40–24:00');
    expect(tickSpan(95, 4)).toBe('23:45–24:00');
  });
});

describe('tickAtX：鼠标对着哪一根', () => {
  const per = 3;
  const g = tickGeometry(new Array(72).fill(0), 43, per, 448, 200);
  it('每根占 cell 的宽；超出的夹到 0 到「现在」那一根', () => {
    expect(tickAtX(g, g.left + g.cell * 5.5)).toBe(5);
    expect(tickAtX(g, g.left + g.cell * 20.01)).toBe(20);
    expect(tickAtX(g, g.left - 30)).toBe(0);
    expect(tickAtX(g, g.right + 30)).toBe(43);
    expect(tickAtX(g, g.left + g.cell * 60)).toBe(43);
  });
});

describe('一根竖条的高度', () => {
  it('数是 0：画 ZERO_H 出头；有回复的按纵轴，至少 TICK_MIN_H，比 0 的明显高', () => {
    expect(tickHeight(0, 8, 130)).toBe(ZERO_H);
    expect(tickHeight(8, 8, 130)).toBe(130);
    expect(tickHeight(4, 8, 130)).toBe(65);
    expect(tickHeight(1, 100, 130)).toBe(TICK_MIN_H);
    expect(TICK_MIN_H).toBeGreaterThan(ZERO_H);
  });
});

describe('悬停长高', () => {
  it('最高的那一根最多长 LIFT_MAX_PX；它长高后的顶不碰小标签', () => {
    const base = 178;
    const top = 38;
    for (const hMax of [10, 40, 90, 130, 140]) {
      const k = liftFactor(hMax, base, top);
      expect(k).toBeGreaterThanOrEqual(1);
      expect(hMax * (k - 1)).toBeLessThanOrEqual(LIFT_MAX_PX + 1e-9);
      // 顶（底线上方 hMax × k）不越过 TAG_CLEAR_Y
      expect(base - hMax * k).toBeGreaterThanOrEqual(Math.min(TAG_CLEAR_Y, base - hMax) - 1e-9);
      // 最上面那条横线长高后不越过 GRID_CLEAR_Y
      expect(base - (base - top) * k).toBeGreaterThanOrEqual(GRID_CLEAR_Y - 1e-9);
    }
  });
});
