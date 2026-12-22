import { niceTop } from './chart';
import { describe, expect, it } from 'vitest';
import {
  tokenBar,
  tokenBarTop,
  tokenGeometry,
  tokenHourParts,
  tokenReadouts,
  hourSpan,
  plainText,
} from './tokens';
import { TOKEN_CARD_TOP, TOKEN_GRID_CLEAR_Y, liftFactor } from './ticks';

const hours = (pairs: Record<number, [number, number, number]>) =>
  tokenHourParts(
    Array.from({ length: 24 }, (_, h) => {
      const [inputTokens, cacheReadTokens, outputTokens] = pairs[h] ?? [0, 0, 0];
      return { inputTokens, cacheReadTokens, outputTokens };
    }),
  );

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
});

describe('悬停的小标签', () => {
  it('几种写法都写得出时段：一行，两行三项，两行输入和输出', () => {
    const p = { hit: 36_300, miss: 13_900, out: 2500 };
    expect(tokenReadouts(hourSpan(13), p).map(plainText)).toEqual([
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
