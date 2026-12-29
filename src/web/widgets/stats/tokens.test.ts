import { describe, expect, it } from 'vitest';
import { tokenGeometry, tokenHourParts, tokenReadouts, hourSpan, plainText } from './tokens';
import { TICK_SHAPE, barFrame, liftScale, tickGeometry } from './ticks';

const hours = (pairs: Record<number, [number, number, number]>) =>
  tokenHourParts(
    Array.from({ length: 24 }, (_, h) => {
      const [inputTokens, cacheReadTokens, outputTokens] = pairs[h] ?? [0, 0, 0];
      return { inputTokens, cacheReadTokens, outputTokens };
    }),
  );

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
});
