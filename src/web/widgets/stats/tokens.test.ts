import { niceTop } from './chart';
import { describe, expect, it } from 'vitest';
import {
  tokenBar,
  tokenBarSize,
  tokenBarTop,
  tokenGeometry,
  tokenHourParts,
  tokenReadouts,
  hourSpan,
  barLayout,
} from './tokens';
import { TOKEN_CARD_TOP, TOKEN_GRID_CLEAR_Y, liftFactor } from './ticks';

const hours = (pairs: Record<number, [number, number, number]>) =>
  tokenHourParts(
    Array.from({ length: 24 }, (_, h) => {
      const [inputTokens, cacheReadTokens, outputTokens] = pairs[h] ?? [0, 0, 0];
      return { inputTokens, cacheReadTokens, outputTokens };
    }),
  );

describe('tokenHourParts', () => {
  it('补成 24 项；没给时全是 0', () => {
    expect(tokenHourParts(undefined)).toHaveLength(24);
    expect(tokenHourParts(undefined)[5]).toEqual({ hit: 0, miss: 0, out: 0 });
  });
});

describe('niceTop：纵轴的顶', () => {
  it('取整到好读的数，至少 1000', () => {
    expect(niceTop(0)).toBe(1000);
    expect(niceTop(800)).toBe(1000);
    expect(niceTop(1100)).toBe(1200);
    expect(niceTop(58_900)).toBe(60_000);
    expect(niceTop(60_000)).toBe(60_000);
    expect(niceTop(61_000)).toBe(80_000);
    expect(niceTop(1_900_000)).toBe(2_000_000);
  });
});

describe('tokenGeometry：图的坐标', () => {
  const parts = hours({ 3: [20_000, 15_000, 900], 15: [59_000, 30_000, 2000], 20: [9e6, 0, 0] });
  const card = tokenGeometry(parts, 15, 400, 160, 'card');
  it('和 demo 一样：纵轴看到现在为止最大的输入，左边按数字的宽度留，右边不留', () => {
    expect(card.axisMax).toBe(60_000);
    expect(card.left).toBe(8 + 19);
    expect(card.right).toBe(400);
    expect(card.top).toBe(TOKEN_CARD_TOP);
    expect(card.base).toBe(138);
    expect(card.cell).toBeCloseTo((400 - 27) / 24, 6);
    expect(card.grid.map((l) => [l.v, l.y])).toEqual([
      [30_000, 92],
      [60_000, 46],
    ]);
    const full = tokenGeometry(parts, 15, 1331, 260, 'full');
    expect([full.left, full.top, full.base]).toEqual([29, 36, 234]);
  });
  it('输出比输入还多时纵轴按输出定（三项同一把刻度）', () => {
    expect(tokenGeometry(hours({ 1: [100, 0, 5000] }), 2, 400, 160, 'card').axisMax).toBe(5000);
  });
  it('底线的实线画到现在这一小时，往后虚的；白点在这一小时正中的下面', () => {
    expect(card.baseSolid.to).toBeCloseTo(card.left + card.cell * 16, 6);
    expect(card.baseFuture.to).toBe(400);
    expect(card.dot.x).toBeCloseTo(card.left + card.cell * 15.5, 6);
    expect(card.dot.y).toBe(card.base + 8);
  });
  it('被白点压到的钟点不写', () => {
    const labels = (now: number) =>
      tokenGeometry(parts, now, 400, 160, 'card').ticks.map((t) => t.label);
    expect(labels(15)).toEqual(['00:00', '06:00', '12:00', '18:00', '24:00']);
    expect(labels(12)).toEqual(['00:00', '06:00', '18:00', '24:00']);
    expect(labels(23)).toEqual(['00:00', '06:00', '12:00', '18:00']);
    expect(labels(0)).not.toContain('00:00');
    expect(tokenGeometry(parts, 23, 1331, 260, 'full').ticks.at(-1)!.label).toBe('21:00');
  });
});

describe('两根的宽', () => {
  it('宽的时候照定的：卡片叠起来 7.4、输出 3.2，全屏 16.5、7，中间 1.5', () => {
    expect(tokenBarSize(15.5, 'card')).toMatchObject({ main: 7.4, out: 3.2, gap: 1.5 });
    expect(tokenBarSize(54, 'full')).toMatchObject({ main: 16.5, out: 7, gap: 1.5, all: 25 });
  });
  it('格子窄时按比例缩，两根加缝不超过格宽的 0.8', () => {
    for (const cell of [4, 8.7, 12]) {
      for (const surface of ['card', 'full'] as const) {
        const s = tokenBarSize(cell, surface);
        expect(s.all).toBeLessThanOrEqual(cell * 0.8 + 1e-9);
        expect(s.main / s.out).toBeGreaterThan(2);
      }
    }
  });
});

describe('一小时的两根', () => {
  it('命中缓存在下、未命中在上，中间有缝，只有最上面一段是圆角；输出另起一根', () => {
    const b = tokenBar({ hit: 0.5, miss: 0.25, out: 0.1 }, 100, 'card', 1);
    expect(b.main).toEqual([
      { kind: 'hit', from: 0, h: 50, round: false },
      { kind: 'miss', from: 51.2, h: 23.8, round: true },
    ]);
    expect(b.out).toEqual({ kind: 'out', from: 0, h: 10, round: true });
    expect(tokenBarTop(b)).toBeCloseTo(75, 6);
  });
  it('是 0 的那一项不画；再小也看得见', () => {
    const b = tokenBar({ hit: 0, miss: 0.0001, out: 0.0001 }, 100, 'card', 1);
    expect(b.main).toEqual([{ kind: 'miss', from: 0, h: 1.2, round: true }]);
    expect(b.out!.h).toBe(2.4);
    expect(tokenBar({ hit: 1, miss: 0, out: 0 }, 100, 'full', 1).out).toBeNull();
  });
  it('长的过程中整根一起缩放，三段的比例不变', () => {
    const q = { hit: 0.5, miss: 0.25, out: 0.1 };
    const half = tokenBar(q, 100, 'full', 0.5);
    const full = tokenBar(q, 100, 'full', 1);
    half.main.forEach((s, i) => {
      expect(s.h).toBeCloseTo(full.main[i].h / 2, 6);
      expect(s.from).toBeCloseTo(full.main[i].from / 2, 6);
    });
    expect(half.out!.h).toBeCloseTo(full.out!.h / 2, 6);
  });
});

describe('悬停的小标签', () => {
  it('几种写法都写得出时段：一行，两行三项，两行输入和输出', () => {
    const p = { hit: 36_300, miss: 13_900, out: 2500 };
    expect(tokenReadouts(hourSpan(13), p)).toEqual([
      '13:00–14:00 · 命中 36.3K · 未命中 13.9K · 输出 2.5K',
      '13:00–14:00\n命中 36.3K · 未命中 13.9K · 输出 2.5K',
      '13:00–14:00\n输入 50.2K · 输出 2.5K',
    ]);
    expect(hourSpan(23)).toBe('23:00–24:00');
  });
});

describe('卡片里悬停长高：最上面那条线不贴到图例', () => {
  const { base, top } = tokenGeometry(hours({ 1: [60_000, 0, 0] }), 2, 400, 160, 'card');
  const lineAfter = (hMax: number) =>
    base - (base - top) * liftFactor(hMax, base, top, TOKEN_GRID_CLEAR_Y);
  it('最高的柱子顶到纵轴顶、离顶还远，长高后最上面那条线都不越过限制，柱子仍长高', () => {
    for (const hMax of [base - top, (base - top) / 4]) {
      expect(lineAfter(hMax)).toBeGreaterThanOrEqual(TOKEN_GRID_CLEAR_Y - 1e-9);
      expect(liftFactor(hMax, base, top, TOKEN_GRID_CLEAR_Y)).toBeGreaterThan(1.05);
    }
  });
});

describe('消耗分布的横条至少多宽', () => {
  const room = (shown: number[]) => barLayout(shown).segs.reduce((a, s) => a + s.basis + s.gap, 0);
  it('三段都有数：装得下三段（每段 2）和两道缝', () => {
    const bar = barLayout([1, 1, 1]);
    expect(bar.min).toBe(10);
    expect(bar.segs).toEqual([
      { basis: 2, gap: 0 },
      { basis: 2, gap: 2 },
      { basis: 2, gap: 2 },
    ]);
  });
  it('一段、两段的不撑宽，仍是 8；没有数的是 0；缝只在有数的段之间', () => {
    expect(barLayout([0, 1, 0]).min).toBe(8);
    expect(barLayout([1, 0, 1]).min).toBe(8);
    expect(barLayout([1, 0, 1]).segs[2].gap).toBe(2);
    expect(barLayout([0, 1, 1]).segs[1].gap).toBe(0);
    expect(barLayout([0, 0, 0]).min).toBe(0);
  });
  it('入场途中整根一起缩放，任何时候都装得下', () => {
    for (let i = 0; i <= 10; i++) {
      const shown = [i / 10, i / 10, i / 10];
      expect(barLayout(shown).min).toBeGreaterThanOrEqual(room(shown) - 1e-9);
    }
  });
  it('多出一段时从 0 长出来，整根的最小宽不跳', () => {
    let last = barLayout([1, 1, 0]).min;
    for (let i = 0; i <= 10; i++) {
      const { min } = barLayout([1, 1, i / 10]);
      expect(min - last).toBeGreaterThanOrEqual(0);
      expect(min - last).toBeLessThanOrEqual(0.5);
      last = min;
    }
    expect(last).toBe(10);
  });
});
