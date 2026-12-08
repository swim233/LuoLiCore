import { describe, expect, it } from 'vitest';
import {
  chartGeometry,
  clampHour,
  curvePath,
  estimateTextWidth,
  maxUpTo,
  normalizeHours,
  nowTag,
  peakHour,
  placeReadouts,
  READOUT_PAD,
  smooth121,
  smoothedUpTo,
  type ChartGeo,
} from './chart';

const hoursOf = (pairs: Record<number, number>) =>
  Array.from({ length: 24 }, (_, h) => pairs[h] ?? 0);
/* demo 里的那一天：0～19 点，合计 51 */
const DEMO = [0, 0, 0, 0, 0, 0, 1, 1, 3, 4, 5, 4, 3, 4, 5, 6, 4, 3, 4, 4];
const demoHours = () => [...DEMO, 0, 0, 0, 0];

describe('normalizeHours、clampHour', () => {
  it('补成 24 项，负数、小数、NaN 当 0 或取整', () => {
    const h = normalizeHours([1, -2, 2.4, Number.NaN]);
    expect(h).toHaveLength(24);
    expect(h.slice(0, 5)).toEqual([1, 0, 2, 0, 0]);
  });
  it('现在这一小时收到 0～23', () => {
    expect(clampHour(-3)).toBe(0);
    expect(clampHour(19.7)).toBe(19);
    expect(clampHour(40)).toBe(23);
    expect(clampHour(Number.NaN)).toBe(0);
  });
});

describe('最多的那一小时', () => {
  it('maxUpTo 只看到现在这一小时', () => {
    expect(maxUpTo(demoHours(), 19)).toBe(6);
    expect(maxUpTo(demoHours(), 12)).toBe(5);
    expect(maxUpTo(hoursOf({ 22: 9 }), 19)).toBe(0);
  });
  it('peakHour：并列取最晚的，一次回复都没有是 −1', () => {
    expect(peakHour(demoHours(), 19)).toBe(15);
    expect(peakHour(hoursOf({ 3: 5, 9: 5, 12: 2 }), 19)).toBe(9);
    expect(peakHour(hoursOf({}), 19)).toBe(-1);
  });
});

describe('1-2-1 抹平', () => {
  it('一遍：单独一个尖变成 1、2、1（除以 4 的权重），两头用自己顶上', () => {
    expect(smooth121([0, 0, 4, 0, 0])).toEqual([0, 1, 2, 1, 0]);
    expect(smooth121([4, 0, 0])).toEqual([3, 1, 0]);
  });
  it('常数不变，总高度在中间不变', () => {
    expect(smooth121([3, 3, 3, 3])).toEqual([3, 3, 3, 3]);
  });
  it('smoothedUpTo：抹两遍，只用到现在这一小时，未来的数不参与', () => {
    const a = smoothedUpTo(hoursOf({ 2: 4, 20: 100 }), 5);
    expect(a).toHaveLength(6);
    expect(a[2]).toBeCloseTo(1.5, 9); // 0 0 4 0 0 0 → 一遍 0 1 2 1 0 0 → 两遍的第 2 项 (1+4+1)/4
    expect(Math.max(...a)).toBeLessThan(4);
  });
});

describe('curvePath：顺滑的线', () => {
  it('少于两个点没有线', () => {
    expect(curvePath([], 100)).toBe('');
    expect(curvePath([{ x: 0, y: 10 }], 100)).toBe('');
  });
  it('过每个点：每一段都是三次贝塞尔，终点是下一个点', () => {
    const d = curvePath(
      [
        { x: 0, y: 50 },
        { x: 10, y: 20 },
        { x: 20, y: 40 },
      ],
      100,
    );
    expect(d.startsWith('M0 50')).toBe(true);
    expect(d.match(/C/g)).toHaveLength(2);
    expect(d.endsWith('20 40')).toBe(true);
  });
  it('控制点不低于底线：陡降的地方也不会画到底线下面', () => {
    const base = 100;
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 100 },
      { x: 20, y: 100 },
      { x: 30, y: 100 },
    ];
    const nums = curvePath(pts, base)
      .split(/[MCL]/)
      .filter(Boolean)
      .map((seg) => seg.trim().split(' ').map(Number));
    for (const seg of nums)
      for (let i = 1; i < seg.length; i += 2) expect(seg[i]).toBeLessThanOrEqual(base);
  });
});

describe('nowTag：卡片上的小标签', () => {
  it('现在这一小时和它的回复数', () => {
    expect(nowTag(demoHours(), 19)).toBe('现在 19 点 · 4');
    expect(nowTag(demoHours(), 21)).toBe('现在 21 点 · 0');
  });
  it('今天一次回复都没有：没有', () => {
    expect(nowTag(hoursOf({}), 10)).toBeNull();
  });
  it('现在之后的小时不算：现在之前没有回复时也没有', () => {
    expect(nowTag(hoursOf({ 15: 3 }), 10)).toBeNull();
  });
});

/* 读数的小标签：在图里面、互相不压着 */
function checkReadouts(g: ChartGeo) {
  for (const r of g.readouts) {
    expect(r.x).toBeGreaterThanOrEqual(-1e-9);
    expect(r.x + r.w).toBeLessThanOrEqual(g.width + 1e-9);
    expect(r.y).toBeGreaterThanOrEqual(-1e-9);
    expect(r.y + r.h).toBeLessThanOrEqual(g.base + 1e-9);
  }
  if (g.readouts.length === 2) {
    const [a, b] = g.readouts;
    const sep = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
    expect(sep).toBe(true);
  }
}

describe('chartGeometry：曲线图的坐标', () => {
  it('demo 的那一天：线、面、现在那一点、两个读数、五个刻度', () => {
    const g = chartGeometry(demoHours(), 19, 318, 172);
    expect(g.hasLine).toBe(true);
    expect(g.line.startsWith('M0 ')).toBe(true);
    expect(g.area.endsWith(`L0 ${g.base}Z`)).toBe(true);
    expect(g.pts).toHaveLength(20);
    expect(g.now.x).toBeCloseTo((19 / 23) * 318, 6);
    expect(g.readouts.map((r) => r.text)).toEqual(['19 点 · 4', '最多 15 点 · 6']);
    expect(g.ticks.map((t) => t.label)).toEqual(['0 点', '6', '12', '18', '24']);
    expect(g.ticks[4].x).toBeCloseTo(318, 9);
    expect(g.baseSolid.to).toBeCloseTo(g.now.x, 9);
    expect(g.baseFuture.to).toBe(318);
    expect(g.grid).toHaveLength(2);
    checkReadouts(g);
  });
  it('纵轴到今天最多的那一小时：最高的一点（抹平以前）不超过顶，线上所有点都在顶和底线之间', () => {
    const g = chartGeometry(demoHours(), 19, 318, 172);
    for (const p of g.pts) {
      expect(p.y).toBeGreaterThanOrEqual(g.top - 1e-9);
      expect(p.y).toBeLessThanOrEqual(g.base + 1e-9);
    }
  });
  it('跟着图的实际大小画：宽高变了，坐标按比例走，字的大小（读数小标签的高）不变', () => {
    const a = chartGeometry(demoHours(), 19, 318, 172);
    const b = chartGeometry(demoHours(), 19, 1000, 172);
    expect(b.now.x / a.now.x).toBeCloseTo(1000 / 318, 6);
    expect(a.readouts[0].h).toBe(b.readouts[0].h);
    expect(b.base).toBe(a.base);
  });
  it('一次回复都没有：没有线、没有面、没有读数，「现在」那一点落在底线上', () => {
    const g = chartGeometry(hoursOf({}), 14, 318, 172);
    expect(g.hasLine).toBe(false);
    expect(g.line).toBe('');
    expect(g.area).toBe('');
    expect(g.readouts).toEqual([]);
    expect(g.now.y).toBe(g.base);
    expect(g.now.x).toBeCloseTo((14 / 23) * 318, 9);
  });
  it('只有一个小时有回复：有线，读数两个（现在、最多）都在图里', () => {
    const g = chartGeometry(hoursOf({ 8: 5 }), 15, 318, 172);
    expect(g.hasLine).toBe(true);
    expect(g.readouts.map((r) => r.text)).toEqual(['15 点 · 0', '最多 8 点 · 5']);
    checkReadouts(g);
  });
  it('现在是 0 点：只有一个点，没有线；有回复时出「现在」的读数', () => {
    const g = chartGeometry(hoursOf({ 0: 3 }), 0, 318, 172);
    expect(g.hasLine).toBe(false);
    expect(g.pts).toHaveLength(1);
    expect(g.now.x).toBe(0);
    expect(g.readouts.map((r) => r.text)).toEqual(['0 点 · 3']);
    checkReadouts(g);
    expect(chartGeometry(hoursOf({}), 0, 318, 172).readouts).toEqual([]);
  });
  it('现在是 23 点：线画满，底线全是实的，「现在」在最右，读数不伸出去', () => {
    const h = Array.from({ length: 24 }, (_, i) => (i === 23 ? 9 : (i * 7) % 5));
    const g = chartGeometry(h, 23, 318, 172);
    expect(g.now.x).toBeCloseTo(318, 9);
    expect(g.baseFuture.from).toBeCloseTo(g.baseFuture.to, 9);
    checkReadouts(g);
    const now = g.readouts.find((r) => r.kind === 'now')!;
    expect(now.x + now.w).toBeLessThanOrEqual(318 + 1e-9);
  });
  it('两个读数是同一个小时只出「现在」这一个', () => {
    const g = chartGeometry(hoursOf({ 5: 2, 10: 7 }), 10, 318, 172);
    expect(g.readouts.map((r) => r.kind)).toEqual(['now']);
    expect(g.readouts[0].text).toBe('10 点 · 7');
  });
  it('「现在」在最右、「最多」也在最右附近：两个小标签在图里面、不互相压着', () => {
    const cases: Array<[number, Record<number, number>]> = [
      [23, { 21: 9, 22: 6, 23: 7 }], // 最多在 21 点，现在 23 点，高度差不多
      [23, { 22: 9, 23: 8 }], // 最多在紧挨着的前一小时
      [22, { 20: 9, 21: 8, 22: 8.2 }],
      [19, { 17: 6, 18: 6, 19: 5 }],
    ];
    for (const [now, p] of cases)
      for (const w of [180, 260, 318, 700]) {
        const g = chartGeometry(hoursOf(p), now, w, 172);
        expect(g.readouts.length).toBe(2);
        checkReadouts(g);
      }
  });
  it('随机的数据、各种大小：读数的小标签总在图里、不压着（图的宽不小于 260、高不小于 120）', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    for (let i = 0; i < 400; i++) {
      const now = Math.floor(rnd() * 24);
      const h = Array.from({ length: 24 }, () => (rnd() < 0.3 ? 0 : Math.floor(rnd() * 12)));
      const w = 260 + Math.floor(rnd() * 900);
      const ht = 120 + Math.floor(rnd() * 100);
      checkReadouts(chartGeometry(h, now, w, ht));
    }
  });
  it('量得到真实的字宽时用真实的：小标签的宽跟着字宽走', () => {
    const wide = chartGeometry(demoHours(), 19, 318, 172, () => 100);
    expect(wide.readouts[0].w).toBe(100 + 2 * READOUT_PAD);
    expect(estimateTextWidth('19 点 · 4', 11.5)).toBeGreaterThan(40);
  });
});

describe('placeReadouts：小标签的摆法', () => {
  it('单独一个：在点的上面居中；贴着左右边时往里挪；上面放不下放到点的下面', () => {
    const [mid] = placeReadouts([{ pt: { x: 150, y: 80 }, w: 60 }], 300, 140);
    expect(mid.x).toBe(120);
    expect(mid.y).toBe(80 - 12 - 22);
    const [right] = placeReadouts([{ pt: { x: 300, y: 80 }, w: 60 }], 300, 140);
    expect(right.x).toBe(240);
    const [left] = placeReadouts([{ pt: { x: 0, y: 80 }, w: 60 }], 300, 140);
    expect(left.x).toBe(0);
    const [low] = placeReadouts([{ pt: { x: 150, y: 20 }, w: 60 }], 300, 140);
    expect(low.y).toBe(20 + 12);
  });
  it('align 是 start 时：小标签的左边在点的左边一点、往右伸出去；贴着右边时往里挪', () => {
    const [a] = placeReadouts([{ pt: { x: 100, y: 80 }, w: 60, align: 'start' }], 300, 140);
    expect(a.x).toBe(96);
    const [b] = placeReadouts([{ pt: { x: 300, y: 80 }, w: 60, align: 'start' }], 300, 140);
    expect(b.x).toBe(240);
  });
  it('demo 的那一天：「现在」往右伸（右边顶着图的边）、「最多」居中在自己的点上面，两个不压着', () => {
    const g = chartGeometry(demoHours(), 19, 400, 172);
    const now = g.readouts.find((r) => r.kind === 'now')!;
    const peak = g.readouts.find((r) => r.kind === 'peak')!;
    expect(now.x).toBeCloseTo(g.now.x - 4, 6);
    expect(peak.x + peak.w / 2).toBeCloseTo(g.pts[15].x, 6);
    expect(peak.x + peak.w).toBeLessThanOrEqual(now.x);
  });
});

describe('chartGeometry：卡片上的画法', () => {
  it('top、footer 能指定：底线离图底 footer，曲线最高到 top', () => {
    const g = chartGeometry(demoHours(), 19, 400, 200, undefined, { top: 30, footer: 8 });
    expect(g.top).toBe(30);
    expect(g.base).toBe(192);
    const ys = g.pts.map((p) => p.y);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(30 - 1e-9);
    expect(Math.max(...ys)).toBeLessThanOrEqual(192 + 1e-9);
  });
  it('不写时和原来一样：底线下面留 40', () => {
    const g = chartGeometry(demoHours(), 19, 400, 200);
    expect(g.base).toBe(160);
  });
});
