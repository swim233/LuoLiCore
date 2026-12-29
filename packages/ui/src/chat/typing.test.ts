import { describe, expect, it } from 'vitest';
import {
  advanceCp,
  cpLen,
  cpSpans,
  GAP_MS,
  LAG_MS,
  makeCuts,
  MIN_GAP_MS,
  Pacer,
  trimBatches,
} from './typing';

/* 假的时钟：按 hz 一帧一帧往前走，arrivals 是（到达的时刻，字数）；
   返回每个字的到达时刻、开始落下的时刻（Pacer 给的，每个字各有各的）、每一帧里轮到了几个字 */
function simulate(arrivals: { t: number; n: number }[], hz = 60, tail = 3000) {
  const p = new Pacer(0);
  const frame = 1000 / hz;
  const arrived: number[] = [];
  const starts: number[] = [];
  const perFrame: number[] = [];
  let total = 0;
  let next = 0;
  const lastT = arrivals.at(-1)!.t + tail;
  for (let now = 0; now <= lastT; now += frame) {
    while (next < arrivals.length && arrivals[next].t <= now) {
      const a = arrivals[next++];
      total += a.n;
      for (let i = 0; i < a.n; i++) arrived.push(a.t);
      p.arrive(total, a.t);
    }
    const got = p.advance(now);
    for (const t of got) expect(t).toBeLessThanOrEqual(now);
    starts.push(...got);
    perFrame.push(got.length);
  }
  return {
    arrived,
    starts,
    lags: starts.map((t, i) => t - arrived[i]),
    gaps: starts.slice(1).map((t, i) => t - starts[i]),
    maxPerFrame: Math.max(...perFrame),
    pacer: p,
    total,
  };
}
const steady = (every: number, n: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ t: 100 + i * every, n }));

describe('Pacer 排成一条、一个接一个落', () => {
  it('新到的字接在队尾：开始时刻单调不减，每个字不早于它到达，相邻字至少隔 MIN_GAP_MS', () => {
    const r = simulate([
      { t: 0, n: 10 },
      { t: 50, n: 10 },
      { t: 70, n: 3 },
      { t: 400, n: 5 },
    ]);
    expect(r.starts).toHaveLength(28);
    r.starts.forEach((t, i) => {
      expect(t).toBeGreaterThanOrEqual(r.arrived[i]);
      if (i) expect(t - r.starts[i - 1]).toBeGreaterThanOrEqual(MIN_GAP_MS - 1e-9);
    });
  });

  it('来得快：每 40 毫秒 7 个字，间隔缩短，每个字都在到达后 LAG_MS 内开始落下', () => {
    for (const hz of [60, 144]) {
      const r = simulate(steady(40, 7, 100), hz);
      expect(r.starts).toHaveLength(700);
      expect(Math.max(...r.lags)).toBeLessThanOrEqual(LAG_MS + GAP_MS);
      expect(Math.min(...r.gaps)).toBeLessThan(GAP_MS - 1);
    }
  });

  it('帧隔了很久才来一次（标签页在后台）：这一次把过了点的字都排出来，开始时刻还是各自的', () => {
    const p = new Pacer(0);
    p.arrive(5, 0);
    const got = p.advance(10_000);
    expect(got).toEqual([0, 28, 56, 84, 112]);
    expect(p.pending).toBe(0);
  });

  it('按字（码点）数：表情、生僻字算一个，一个字一个开始时刻，切开时不拆代理对', () => {
    const text = 'a😀b𠮷c';
    const p = new Pacer(0);
    p.arrive(cpLen(text), 0);
    const starts = p.advance(1000);
    expect(starts).toHaveLength(5);
    let at = 0;
    const pieces: string[] = [];
    for (let i = 0; i < starts.length; i++) {
      const to = advanceCp(text, at, 1);
      pieces.push(text.slice(at, to));
      at = to;
    }
    expect(pieces).toEqual(['a', '😀', 'b', '𠮷', 'c']);
  });
});

describe('不占放字时间的字（链接的网址）', () => {
  it('这些字一到就算放完：不要间隔，不在返回的开始时刻里，后面的字接着照节奏出', () => {
    // 「看[文字](https://e.com)吧」：从 ] 起的 17 个字不占时间
    const text = '看[文字](https://e.com)吧';
    const url = cpSpans(text, [[text.indexOf(']'), text.indexOf('吧')]]);
    const p = new Pacer(0);
    p.arrive(cpLen(text), 0);
    const starts = p.advance(10_000, url);
    // 看 [ 文 字 | 吧：5 个字有时间，其余不占
    expect(starts).toEqual([0, 28, 56, 84, 112]);
    expect(p.shown).toBe(cpLen(text));
    expect(p.pending).toBe(0);
  });
});

describe('trimBatches 去掉最新的几个没显示的字', () => {
  const b = (id: number, n: number) => ({ id, n, at: id * 10 });
  it('配合 makeCuts：结尾的符号一到，前面显示出来的最后几个字的批不变（不再落一次）', () => {
    // 「加粗」两个字各一批，接着 ** 到了：* 的批不能算在「加粗」头上
    const before = makeCuts(2, [b(1, 1), b(2, 1)]);
    const after = makeCuts(2, trimBatches([b(1, 1), b(2, 1), b(3, 1), b(4, 1)], 2));
    expect(after).toEqual(before);
  });
});
