import { niceTop } from './chart';
import { describe, expect, it } from 'vitest';
import {
  tokenBar,
  tokenGeometry,
  tokenHourParts,
  tokenReadouts,
  hourSpan,
  plainText,
} from './tokens';
import { TICK_SHAPE, barFrame, liftScale, tickGeometry } from './ticks';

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
  it('纵轴看到现在为止最大的输入，左边留纵轴数字的宽，右边不留', () => {
    expect(card.axisMax).toBe(60_000);
    expect(card.left).toBe(36);
    expect(card.right).toBe(400);
    expect(card.top).toBe(46);
    expect(card.base).toBe(138);
    expect(card.cell).toBeCloseTo((400 - 36) / 24, 6);
    expect(card.grid.map((l) => [l.v, l.y])).toEqual([
      [30_000, 92],
      [60_000, 46],
    ]);
    const full = tokenGeometry(parts, 15, 1331, 260, 'full');
    expect([full.left, full.top, full.base]).toEqual([38, 36, 234]);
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

describe('回复和 token 两张图的坐标', () => {
  /* 切换「回复 / token」、换范围时背景不动（用户定的） */
  const tokens = [hours({}), hours({ 1: [60_000, 0, 0] }), hours({ 9: [90_000_000, 0, 5] })];
  const replies = [new Array(72).fill(0), new Array(72).fill(1), new Array(72).fill(4000)];
  const frame = (g: ReturnType<typeof tickGeometry> | ReturnType<typeof tokenGeometry>) => ({
    left: g.left,
    top: g.top,
    base: g.base,
    lines: g.grid.map((l) => l.y),
    solid: g.baseSolid,
    future: g.baseFuture,
    ticks: g.ticks,
  });
  it('同一个大小下左边、横线、底线和钟点都相同，和数据无关；长高的倍数只看图的高', () => {
    for (const surface of ['card', 'full'] as const) {
      const all = [
        ...replies.map((v) => tickGeometry(v, 43, 3, 400, 160, surface)),
        ...tokens.map((v) => tokenGeometry(v, 14, 400, 160, surface)),
      ].map(frame);
      for (const f of all) expect(f).toEqual(all[0]);
      expect(all[0].ticks).toHaveLength(24 / TICK_SHAPE[surface].hourStep + 1);
    }
    /* 卡片里最上面那条横线往上挪 10 像素 */
    for (const height of [146, 160]) {
      const { top, base } = tokenGeometry(tokens[0], 14, 400, height, 'card');
      expect((base - top) * (liftScale(base, top) - 1)).toBeCloseTo(10, 6);
    }
  });
  it('7 天：回复 3 小时一根、token 6 小时一根，底线的实线起止相同', () => {
    /* 两天，现在在第二天的第 3 个 3 小时里 */
    const reply = barFrame(16, 10, 0, 8, 36, 400, 160, 'card', 2);
    const token = tokenGeometry(tokens[1].slice(0, 8), 5, 400, 160, 'card', { first: 0 });
    expect(reply.baseSolid).toEqual(token.baseSolid);
    expect(reply.baseFuture).toEqual(token.baseFuture);
  });
  it('纵轴的数到了五个字符，左边才加宽', () => {
    const left = (n: number) => tokenGeometry(hours({ 1: [n, 0, 0] }), 2, 400, 160, 'card').left;
    expect(left(100_000_000)).toBe(36);
    expect(left(1_000_000_000)).toBeGreaterThan(36);
  });
});
