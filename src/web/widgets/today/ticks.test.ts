import { describe, expect, it } from 'vitest';
import { axisGutter } from './chart';
import {
  GRID_CLEAR_Y,
  HEADROOM,
  LIFT_MAX_PX,
  MIN_CELL,
  NOW_LOOK,
  TAG_CLEAR_Y,
  TICK_MIN_H,
  WAVE_SWEEP_MS,
  ZERO_H,
  ZERO_LEVEL,
  fullNowWidth,
  fullWidth,
  levelOf,
  liftFactor,
  lookOf,
  mergeSlots,
  mixLook,
  normalizeSlots,
  nowTick,
  nowWidth,
  snapLen,
  snapPos,
  thinWidth,
  tickAtX,
  tickGeometry,
  tickHeight,
  tickHeightAt,
  tickReadout,
  tickSpan,
  ticksPerHour,
  waveDelay,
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

describe('ticksPerHour：每小时画几根按宽度定', () => {
  it('用户平时 125% 缩放下的卡片（图宽 400）是 3，100% 下（约 560）是 4，最窄的卡片（236）是 2', () => {
    expect(ticksPerHour(400)).toBe(3);
    expect(ticksPerHour(448)).toBe(3);
    expect(ticksPerHour(560)).toBe(4);
    expect(ticksPerHour(236)).toBe(2);
  });
  it('宽了不会比窄的少；放得下的最大那个：每一根占的宽都不小于 MIN_CELL（再窄了也是 2）', () => {
    let last = 2;
    for (let w = 100; w <= 800; w += 4) {
      const per = ticksPerHour(w);
      expect(per).toBeGreaterThanOrEqual(last);
      last = per;
      // 估计的左边留空 14 以内，放得下
      if (per > 2) expect((w - 14) / (24 * per)).toBeGreaterThanOrEqual(MIN_CELL);
      // 再多一根就放不下了（4 以内）
      if (per < 4) expect((w - 14) / (24 * (per + 1))).toBeLessThan(MIN_CELL);
    }
  });
  it('量不到的宽（0、负数、NaN）也给 2', () => {
    expect(ticksPerHour(0)).toBe(2);
    expect(ticksPerHour(-10)).toBe(2);
    expect(ticksPerHour(Number.NaN)).toBe(2);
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
  it('数是 0 也写', () => {
    expect(tickReadout(0, 2, 0)).toBe('00:00–00:30 · 0');
  });
});

describe('tickGeometry：图的坐标', () => {
  const per = 3;
  const values = mergeSlots(slotsOf({ 170: 4, 171: 3, 172: 1 }), per);
  const nowIdx = nowTick(14, 30, per);
  const g = tickGeometry(values, nowIdx, per, 448, 200);
  it('纵轴的顶是各根里最大的数（只看到「现在」）向上取到偶数，至少 2；左边按位数留', () => {
    // 14:00–14:20 是 170～173 段：4+3+1 = 8，14:20 起（第 43 根）为 0
    expect(g.axisMax).toBe(8);
    expect(g.left).toBe(axisGutter(8));
    expect(
      tickGeometry(
        values.map(() => 0),
        nowIdx,
        per,
        448,
        200,
      ).axisMax,
    ).toBe(2);
    // 「现在」之后的数不算
    const later = [...values];
    later[60] = 50;
    expect(tickGeometry(later, nowIdx, per, 448, 200).axisMax).toBe(8);
  });
  it('上面留 24 放小标签、再留 14 给长高；钟面铺满纵轴右边，右边不留空，每根占一格', () => {
    expect(g.top).toBe(24 + HEADROOM);
    expect(g.base).toBe(200 - 22);
    expect(g.m).toBe(72);
    expect(g.cell * g.m).toBeCloseTo(g.right - g.left, 6);
    expect(g.ticks[0].x).toBe(g.left);
    expect(g.right).toBe(448);
    expect(g.ticks[4].x).toBeCloseTo(g.right, 6);
  });
  it('横线在一半和顶，顶画在上面留空的下沿', () => {
    expect(g.grid.map((l) => l.v)).toEqual([4, 8]);
    expect(g.grid[1].y).toBe(g.top);
  });
  it('卡片每 6 小时一个钟点，全屏每 3 小时一个，写 00:00 这样；24:00 靠右对齐', () => {
    expect(g.ticks.map((t) => t.label)).toEqual(['00:00', '06:00', '12:00', '18:00', '24:00']);
    const full = tickGeometry(values, nowIdx, per, 1300, 260, 'full');
    expect(full.ticks.map((t) => t.label)).toEqual([
      '00:00',
      '03:00',
      '06:00',
      '09:00',
      '12:00',
      '15:00',
      '18:00',
      '21:00',
      '24:00',
    ]);
    expect(full.ticks.map((t) => t.anchor).slice(-2)).toEqual(['middle', 'end']);
    // 全屏的纵轴数字离纵轴远 2，图的左边多留 2
    expect(full.left).toBe(axisGutter(8) + 2);
    expect(full.base).toBe(260 - 26);
  });
  it('底线的实线画到「现在」那一根的右边，往后是虚线', () => {
    expect(g.baseSolid.to).toBeCloseTo(g.left + g.cell * (nowIdx + 1), 6);
    expect(g.baseFuture.from).toBe(g.baseSolid.to);
    expect(g.baseFuture.to).toBe(g.right);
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
  it('走完（比例到 v ÷ 顶、出现到 1）就是该有的高；还没出现是 0', () => {
    expect(tickHeightAt(4, 8, 130, 0.5, 1)).toBeCloseTo(65, 6);
    expect(tickHeightAt(0, 8, 130, 0, 1)).toBe(ZERO_H);
    expect(tickHeightAt(4, 8, 130, 0, 0)).toBe(0);
    expect(tickHeightAt(0, 8, 130, 0, 0)).toBe(0);
  });
  it('长的过程中只增不减：先出头，数大的再按比例长到该有的高', () => {
    let last = 0;
    for (let i = 0; i <= 10; i++) {
      const h = tickHeightAt(6, 8, 130, (6 / 8) * (i / 10), i / 10);
      expect(h).toBeGreaterThanOrEqual(last);
      last = h;
    }
    expect(last).toBeCloseTo(tickHeight(6, 8, 130), 6);
  });
  it('数是 0 的那一根不管 q 是什么，高就是 ZERO_H × 出现的程度（数从有变成 0 时不会鼓起来）', () => {
    expect(tickHeightAt(0, 8, 130, 0.3, 0.5)).toBeCloseTo(ZERO_H * 0.5, 6);
  });
});

describe('亮度', () => {
  it('数是 0 最暗（ZERO_LEVEL），有回复的从 FLOOR 起往上，最多的那一根是 1；数越大越亮', () => {
    expect(levelOf(0, 8)).toBe(ZERO_LEVEL);
    expect(levelOf(0, 0)).toBe(ZERO_LEVEL);
    expect(levelOf(8, 8)).toBe(1);
    expect(levelOf(1, 8)).toBeGreaterThan(ZERO_LEVEL);
    for (let v = 1; v < 8; v++) expect(levelOf(v + 1, 8)).toBeGreaterThan(levelOf(v, 8));
  });
  it('最暗的那一档不掺白、没有光，是部件色的一部分；最亮的接近白、带光', () => {
    const dark = lookOf(ZERO_LEVEL);
    expect(dark.white).toBe(0);
    expect(dark.glow).toBe(0);
    expect(dark.alpha).toBeGreaterThan(0);
    expect(dark.alpha).toBeLessThan(lookOf(levelOf(1, 8)).alpha);
    const top = lookOf(1);
    expect(top.alpha).toBe(1);
    expect(top.white).toBeGreaterThan(0.5);
    expect(top.glow).toBeGreaterThan(0);
  });
  it('「现在」那一根是白的：掺白 1，不透明；混合按比例', () => {
    expect(NOW_LOOK.white).toBe(1);
    expect(NOW_LOOK.alpha).toBe(1);
    expect(mixLook(lookOf(0.3), NOW_LOOK, 0).white).toBe(lookOf(0.3).white);
    expect(mixLook(lookOf(0.3), NOW_LOOK, 1).white).toBe(1);
    expect(mixLook(lookOf(0.3), NOW_LOOK, 0.5).white).toBeCloseTo(0.5, 6);
  });
});

describe('宽度取整到设备像素', () => {
  it('125% 缩放下：2 个 CSS 像素画成 3 个设备像素，「现在」那一根 4 个 CSS 像素正好 5 个', () => {
    expect(thinWidth(5.9, 1.25)).toBeCloseTo(2.4, 6);
    expect(nowWidth(5.9, 1.25)).toBeCloseTo(4, 6);
    expect(snapLen(4, 1.25)).toBeCloseTo(4, 6);
  });
  it('100% 下是 2 和 4；格子窄到装不下时缩窄，最细 1 个设备像素；「现在」不比平时的窄', () => {
    expect(thinWidth(8, 1)).toBe(2);
    expect(nowWidth(8, 1)).toBe(4);
    expect(thinWidth(2, 1)).toBe(1);
    expect(thinWidth(0.5, 1)).toBe(1);
    for (const cell of [1, 3, 5.9, 12])
      expect(nowWidth(cell, 1)).toBeGreaterThanOrEqual(thinWidth(cell, 1));
  });
  it('全屏平时 8、「现在」那一根 10；格子窄时按格宽缩，对齐设备像素', () => {
    expect(fullWidth(18.2, 1.25)).toBeCloseTo(8, 6);
    expect(fullNowWidth(18.2, 1.25)).toBeCloseTo(10.4, 6);
    expect(fullNowWidth(18.2, 1)).toBe(10);
    for (const cell of [6, 8.8, 12]) {
      for (const d of [1, 1.25]) {
        const w = fullWidth(cell, d);
        expect(w).toBeLessThanOrEqual(cell * 0.45 + 0.5 / d);
        expect(fullNowWidth(cell, d)).toBeGreaterThanOrEqual(w);
        expect(Math.abs(w * d - Math.round(w * d))).toBeLessThan(1e-9);
      }
    }
  });
  it('位置对到设备像素上', () => {
    expect(snapPos(10.1, 1.25)).toBeCloseTo(10.4, 6);
    expect(snapPos(10.1, 1)).toBe(10);
  });
});

describe('悬停长高', () => {
  it('总共扫 WAVE_SWEEP_MS：不论几根，最后一根起长的延迟都不到它，前面的先长', () => {
    for (const m of [48, 72, 96]) {
      expect(waveDelay(0, m)).toBe(0);
      expect(waveDelay(m - 1, m)).toBeLessThan(WAVE_SWEEP_MS);
      expect(waveDelay(10, m)).toBeLessThan(waveDelay(11, m));
    }
  });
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
  it('最多长 LIFT_MAX_PX；顶着上面留空时长不到最多，但仍 ≥ 1；没有会长的竖条、顶到小标签下沿时不长', () => {
    // 图很矮、最高的那根只有 6 像素：最多的像素数是限制
    expect(liftFactor(6, 178, 170)).toBeCloseTo(1 + LIFT_MAX_PX / 6, 6);
    // 最上面那条横线离底线 140、最高的竖条 20：横线长高后不越过 GRID_CLEAR_Y，倍数被它限住
    expect(liftFactor(20, 178, 38)).toBeCloseTo((178 - GRID_CLEAR_Y) / 140, 6);
    const full = liftFactor(140, 178, 38);
    expect(full).toBeGreaterThan(1);
    expect(full).toBeLessThan(1 + LIFT_MAX_PX / 140);
    expect(liftFactor(0, 178, 38)).toBe(1);
    // 最高的那根本来就顶到小标签的下沿：不长
    expect(liftFactor(178 - TAG_CLEAR_Y, 178, 38)).toBe(1);
  });
  it('同一个倍数：最高的那根正好顶到纵轴的顶时，它长高后的顶和最上面那条横线长高后的位置是同一个高度，数和竖条对得上', () => {
    const base = 178;
    const top = 38;
    const k = liftFactor(base - top, base, top);
    expect(k).toBeGreaterThan(1);
    expect((base - top) * (k - 1)).toBeLessThanOrEqual(LIFT_MAX_PX);
    // 竖条：底线往上 (base - top) × k；横线：离底线 (base - top) × k
    expect(base - (base - top) * k).toBeGreaterThanOrEqual(TAG_CLEAR_Y - 1e-9);
  });
});
