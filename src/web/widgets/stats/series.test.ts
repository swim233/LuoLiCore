import { describe, expect, it } from 'vitest';
import type { Bin, Bins } from './bins';
import { axisTop, seriesOf } from './series';

describe('axisTop：纵轴的顶', () => {
  it.each([
    [0, 2, 2],
    [3, 2, 4],
    [10, 2, 10],
    [11, 2, 12],
    [73, 2, 80],
    [101, 2, 120],
    [1_100_000, 1000, 1_200_000],
    [2_400_000_000, 1000, 2_400_000_000],
  ])('最多 %d、至少 %d 时是 %d', (max, min, top) => {
    expect(axisTop(max, min)).toBe(top);
  });
  it('回复数：一半也是整数', () => {
    for (let n = 1; n < 3000; n++) expect(Number.isInteger(axisTop(n, 2) / 2)).toBe(true);
  });
});

describe('seriesOf', () => {
  const bin = (replies: number, input = 0, hit = 0, output = 0): Bin => ({
    replies,
    tokens: { inputTokens: input, cacheReadTokens: hit, outputTokens: output },
    has: true,
    future: false,
  });
  const bins = (list: Bin[], now = list.length - 1): Bins => ({
    unit: 'day',
    list,
    first: 0,
    now,
    marks: [],
    texts: [],
    edges: [],
  });
  it('回复一段；还没到的不算进纵轴的顶', () => {
    const s = seriesOf(bins([bin(3), bin(5), bin(90)], 1), 'reply');
    expect(s.segs).toEqual([[3, 5, 90]]);
    expect(s.top).toBe(6);
  });
  it('token 三段：命中、未命中叠着算高，输出另算', () => {
    const s = seriesOf(bins([bin(0, 5000, 3000, 200), bin(0, 100, 0, 7000)]), 'token');
    expect(s.segs).toEqual([
      [3000, 0],
      [2000, 100],
      [200, 7000],
    ]);
    expect(s.top).toBe(8000);
  });
});
