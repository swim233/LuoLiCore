import { describe, expect, it } from 'vitest';
import {
  axisGutter,
  axisTop,
  clampHour,
  dashFit,
  dayChartGeometry,
  DAY_PAD,
  hourAtX,
  hourBars,
  maxUpTo,
  monotonePath,
  normalizeHours,
  nowTag,
  peakHour,
  readoutTags,
} from './chart';

const hoursOf = (pairs: Record<number, number>) =>
  Array.from({ length: 24 }, (_, h) => pairs[h] ?? 0);
/* 例子里的一天：0～19 点，合计 51 */
const SAMPLE = [0, 0, 0, 0, 0, 0, 1, 1, 3, 4, 5, 4, 3, 4, 5, 6, 4, 3, 4, 4];
const sampleHours = () => [...SAMPLE, 0, 0, 0, 0];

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
    expect(maxUpTo(sampleHours(), 19)).toBe(6);
    expect(maxUpTo(sampleHours(), 12)).toBe(5);
    expect(maxUpTo(hoursOf({ 22: 9 }), 19)).toBe(0);
  });
  it('peakHour：并列取最晚的，一次回复都没有是 −1', () => {
    expect(peakHour(sampleHours(), 19)).toBe(15);
    expect(peakHour(hoursOf({ 3: 5, 9: 5, 12: 2 }), 19)).toBe(9);
    expect(peakHour(hoursOf({}), 19)).toBe(-1);
  });
});

/** 路径里的各段：起点，以及每一段三次贝塞尔的两个控制点和终点 */
const segmentsOf = (d: string) => {
  const nums = (t: string) => (t.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const [start, ...rest] = d.split('C');
  const [x0, y0] = nums(start);
  return {
    start: { x: x0, y: y0 },
    segs: rest.map((t) => {
      const [c1x, c1y, c2x, c2y, x, y] = nums(t);
      return { c1: { x: c1x, y: c1y }, c2: { x: c2x, y: c2y }, to: { x, y } };
    }),
  };
};

describe('monotonePath：过每个点、不冲高也不冲低的线', () => {
  it('少于两个点没有线', () => {
    expect(monotonePath([])).toBe('');
    expect(monotonePath([{ x: 0, y: 10 }])).toBe('');
  });
  it('过每个点：每一段是三次贝塞尔，终点是下一个点', () => {
    const pts = [
      { x: 0, y: 50 },
      { x: 10, y: 20 },
      { x: 20, y: 40 },
    ];
    const { start, segs } = segmentsOf(monotonePath(pts));
    expect(start).toEqual(pts[0]);
    expect(segs.map((s) => s.to)).toEqual(pts.slice(1));
  });
  it('每一段的控制点都夹在这一段两端的点之间：尖峰、陡降、平台、突然的一个点都不冲出去', () => {
    const series = [
      [0, 0, 20, 0, 0],
      [1, 20, 1, 1, 1],
      [0, 3, 3, 3, 12, 0, 0, 9],
      [5, 4, 3, 2, 1, 0],
      [0, 0, 0, 0],
      [7, 0, 7, 0, 7],
    ];
    for (const ys of series) {
      const pts = ys.map((y, i) => ({ x: i * 10, y: 100 - y }));
      const { segs } = segmentsOf(monotonePath(pts));
      segs.forEach((s, i) => {
        const lo = Math.min(pts[i].y, pts[i + 1].y);
        const hi = Math.max(pts[i].y, pts[i + 1].y);
        for (const c of [s.c1, s.c2]) {
          expect(c.y).toBeGreaterThanOrEqual(lo - 0.06);
          expect(c.y).toBeLessThanOrEqual(hi + 0.06);
        }
      });
    }
  });
  it('平的地方是平的，不起伏', () => {
    const pts = [0, 1, 2, 3].map((i) => ({ x: i * 10, y: 70 }));
    const { segs } = segmentsOf(monotonePath(pts));
    for (const s of segs) {
      expect(s.c1.y).toBe(70);
      expect(s.c2.y).toBe(70);
    }
  });
  it('只有两个点：一条直线的斜率', () => {
    const { segs } = segmentsOf(
      monotonePath([
        { x: 0, y: 0 },
        { x: 30, y: 60 },
      ]),
    );
    expect(segs[0].c1).toEqual({ x: 10, y: 20 });
    expect(segs[0].c2).toEqual({ x: 20, y: 40 });
  });
});

describe('nowTag：卡片上的小标签', () => {
  it('现在这一小时和它的回复数', () => {
    expect(nowTag(sampleHours(), 19)).toBe('现在 19 点 · 4');
    expect(nowTag(sampleHours(), 21)).toBe('现在 21 点 · 0');
  });
  it('今天一次回复都没有：没有', () => {
    expect(nowTag(hoursOf({}), 10)).toBeNull();
  });
  it('现在之后的小时不算：现在之前没有回复时也没有', () => {
    expect(nowTag(hoursOf({ 15: 3 }), 10)).toBeNull();
  });
});

describe('axisTop：纵轴的顶', () => {
  it('最多的那一小时向上取到偶数，至少 2，一半也是整数', () => {
    expect(axisTop(0)).toBe(2);
    expect(axisTop(1)).toBe(2);
    expect(axisTop(2)).toBe(2);
    expect(axisTop(3)).toBe(4);
    expect(axisTop(6)).toBe(6);
    expect(axisTop(7)).toBe(8);
    for (let m = 0; m < 50; m++) expect(Number.isInteger(axisTop(m) / 2)).toBe(true);
  });
});

describe('dashFit：虚线两头都是短划', () => {
  it('空的宽度调过以后，n 个短划加 n − 1 个空正好是线长', () => {
    for (const [len, dash, gap] of [
      [600, 3, 5],
      [1234.5, 3, 5],
      [80, 2, 5],
    ] as const) {
      const [d, g] = dashFit(len, dash, gap).split(' ').map(Number);
      expect(d).toBe(dash);
      const n = Math.round((len + gap) / (dash + gap));
      expect(n * d + (n - 1) * g).toBeCloseTo(len, 1);
    }
  });
  it('放不下两段时没有虚线（none）', () => {
    expect(dashFit(5, 3, 5)).toBe('none');
    expect(dashFit(0, 3, 5)).toBe('none');
  });
});

describe('readoutTags：全屏图上的小标签', () => {
  it('现在和最多的那一小时各一个', () => {
    expect(readoutTags(sampleHours(), 19)).toEqual([
      { kind: 'now', text: '现在 19 点 · 4' },
      { kind: 'peak', text: '最多 15 点 · 6' },
    ]);
  });
  it('现在就是最多的那一小时时只出「现在」；并列取最晚的', () => {
    expect(readoutTags(hoursOf({ 5: 2, 9: 6 }), 9)).toEqual([
      { kind: 'now', text: '现在 9 点 · 6' },
    ]);
    expect(readoutTags(hoursOf({ 5: 6, 9: 6 }), 12)[1].text).toBe('最多 9 点 · 6');
  });
  it('今天一次回复都没有（或现在之前没有）：没有', () => {
    expect(readoutTags(hoursOf({}), 10)).toEqual([]);
    expect(readoutTags(hoursOf({ 15: 3 }), 10)).toEqual([]);
  });
});

describe('dayChartGeometry：全屏图的坐标', () => {
  it('钟面铺满左右留空之内：0 点的刻度在左留空上，24 点的刻度在右留空前；每个点在这一小时的正中', () => {
    const g = dayChartGeometry(sampleHours(), 19, 1000, 260);
    const inner = 1000 - DAY_PAD.l - DAY_PAD.r;
    expect(g.ticks.map((t) => t.hour)).toEqual([0, 6, 12, 18, 24]);
    expect(g.ticks[0].x).toBe(DAY_PAD.l);
    expect(g.ticks[4].x).toBe(1000 - DAY_PAD.r);
    expect(g.ticks[2].x).toBeCloseTo(DAY_PAD.l + inner / 2, 6);
    expect(g.pts).toHaveLength(20);
    expect(g.pts[0].x).toBeCloseTo(DAY_PAD.l + inner / 48, 6);
    expect(g.pts[19].x).toBeCloseTo(DAY_PAD.l + (inner * 19.5) / 24, 6);
  });
  it('纵轴：顶是最多那一小时向上取偶数，横线在一半和顶，线上的点都在顶和底线之间', () => {
    const g = dayChartGeometry(sampleHours(), 19, 1000, 260);
    expect(g.axisMax).toBe(6);
    expect(g.grid.map((l) => l.v)).toEqual([3, 6]);
    expect(g.grid[1].y).toBe(g.top);
    expect(g.grid[0].y).toBeCloseTo((g.top + g.base) / 2, 6);
    expect(g.base).toBe(260 - DAY_PAD.b);
    for (const p of g.pts) {
      expect(p.y).toBeGreaterThanOrEqual(g.top - 1e-9);
      expect(p.y).toBeLessThanOrEqual(g.base + 1e-9);
    }
  });
  it('线只画到现在：底线实的到「现在」，往后虚的到右边；面封到底线，从第一个点到现在', () => {
    const g = dayChartGeometry(sampleHours(), 19, 1000, 260);
    expect(g.baseSolid).toEqual({ from: DAY_PAD.l, to: g.now.x });
    expect(g.baseFuture).toEqual({ from: g.now.x, to: 1000 - DAY_PAD.r });
    expect(
      g.area.endsWith(`L${g.now.x.toFixed(1)} ${g.base}L${g.pts[0].x.toFixed(1)} ${g.base}Z`),
    ).toBe(true);
  });
  it('点就是每一小时真的回复数：曲线经过它们，悬停的点落在真的值上', () => {
    const hours = sampleHours();
    const g = dayChartGeometry(hours, 19, 1000, 260);
    g.pts.forEach((p, h) => {
      expect(p.y).toBeCloseTo(g.base - (hours[h] / g.axisMax) * (g.base - g.top), 6);
    });
    const { start, segs } = segmentsOf(g.line);
    expect(Math.abs(start.y - g.pts[0].y)).toBeLessThan(0.06);
    segs.forEach((s, i) => {
      expect(Math.abs(s.to.x - g.pts[i + 1].x)).toBeLessThan(0.06);
      expect(Math.abs(s.to.y - g.pts[i + 1].y)).toBeLessThan(0.06);
    });
  });
  it('最高的那一小时正好碰到它的值：纵轴的顶是它时曲线的最高处就在顶上，不低一截也不冲出去', () => {
    const g = dayChartGeometry(hoursOf({ 10: 1, 11: 20, 12: 1 }), 12, 800, 260);
    expect(g.axisMax).toBe(20);
    expect(g.pts[11].y).toBeCloseTo(g.top, 6);
    const ys = g.line
      .match(/-?\d+(\.\d+)?/g)!
      .map(Number)
      .filter((_, k) => k % 2 === 1);
    expect(Math.abs(Math.min(...ys) - g.top)).toBeLessThan(0.06);
    expect(Math.max(...ys)).toBeLessThanOrEqual(g.base + 1e-9);
  });
  it('回复数是 0 的小时在底线上，曲线在它们旁边也不画到底线下面', () => {
    const g = dayChartGeometry(hoursOf({ 5: 9, 6: 0, 7: 0, 8: 9, 9: 0 }), 9, 800, 260);
    expect(g.pts[6].y).toBe(g.base);
    const ys = g.line
      .match(/-?\d+(\.\d+)?/g)!
      .map(Number)
      .filter((_, k) => k % 2 === 1);
    expect(Math.max(...ys)).toBeLessThanOrEqual(g.base + 0.06);
  });
  it('一次回复都没有：没有线、没有面，纵轴顶是 2，「现在」那一点落在底线上', () => {
    const g = dayChartGeometry(hoursOf({}), 10, 800, 260);
    expect(g.hasLine).toBe(false);
    expect(g.area).toBe('');
    expect(g.axisMax).toBe(2);
    expect(g.now.y).toBe(g.base);
  });
});

describe('桌面卡片里图的留白', () => {
  it('纵轴最宽的那个数的左边缘落在图的左边：左边按位数留，每位 6.11（11 的字）加右边隔开的 8', () => {
    expect(axisGutter(2)).toBe(14);
    expect(axisGutter(6)).toBe(14);
    expect(axisGutter(10)).toBe(20);
    expect(axisGutter(120)).toBe(26);
  });
  it('纵轴的顶是 10 以上时留的空比个位数宽一位', () => {
    expect(axisGutter(axisTop(9))).toBe(20); // 9 向上取偶是 10
    expect(axisGutter(axisTop(5))).toBe(14); // 5 向上取偶是 6
  });
  it('按给的留白排：钟面从左边留空画到右边留空，0 点在左边、24 点在右边，底线、顶线跟着上下的留空', () => {
    const pad = { l: 14, r: 7, t: 24, b: 22 };
    const g = dayChartGeometry(sampleHours(), 19, 600, 300, pad);
    expect(g.left).toBe(14);
    expect(g.right).toBe(593);
    expect(g.ticks[0].x).toBe(14);
    expect(g.ticks[4].x).toBe(593);
    expect(g.base).toBe(278);
    expect(g.top).toBe(24);
    const top = g.grid[g.grid.length - 1];
    expect(top.y).toBe(24); // 纵轴的顶画在上面留空的下沿
    expect(g.grid[0].y).toBeCloseTo((24 + 278) / 2, 5); // 一半在正中
  });
  it('不给留白就是全屏的那一份，和以前一样', () => {
    const a = dayChartGeometry(sampleHours(), 19, 1000, 260);
    const b = dayChartGeometry(sampleHours(), 19, 1000, 260, DAY_PAD);
    expect(a).toEqual(b);
  });
  it('悬停的小时按给的留白算：图左边留空以内是 0 点，右边留空以外是现在这一小时', () => {
    const g = dayChartGeometry(sampleHours(), 19, 600, 300, { l: 14, r: 7, t: 24, b: 22 });
    expect(hourAtX(g, 0, 19)).toBe(0);
    expect(hourAtX(g, 599, 19)).toBe(19);
    expect(hourAtX(g, 14 + (593 - 14) * (9.5 / 24), 19)).toBe(9);
  });
});

describe('hourBars：桌面卡片里的柱子', () => {
  const pad = { l: 14, r: 7, t: 24, b: 22 };
  const geo = (hours: number[], now: number) => dayChartGeometry(hours, now, 600, 300, pad);

  it('只画到现在这一小时，一次回复也没有的小时没有柱子', () => {
    const hours = hoursOf({ 2: 3, 5: 0, 8: 6, 12: 4 });
    const { bars } = hourBars(geo(hours, 9), hours, 9);
    expect(bars.map((b) => b.hour)).toEqual([2, 8]);
  });
  it('高度是这一小时真的回复数，按纵轴的顶算：顶是 6 时 6 次占满，3 次占一半', () => {
    const hours = hoursOf({ 2: 3, 8: 6 });
    const g = geo(hours, 9);
    const { bars } = hourBars(g, hours, 9);
    const span = g.base - g.top;
    expect(bars[1].h).toBeCloseTo(span, 5);
    expect(bars[0].h).toBeCloseTo(span / 2, 5);
    expect(bars[1].y).toBeCloseTo(g.top, 5);
  });
  it('一次回复的小时在纵轴很高时也有最小的高度，看得见', () => {
    const hours = hoursOf({ 3: 1, 4: 200 });
    const { bars } = hourBars(geo(hours, 5), hours, 5);
    expect(bars[0].h).toBe(2);
  });
  it('每根在自己那一格（钟面的一小时）的正中，比一格窄，柱子之间有空', () => {
    const hours = hoursOf({ 0: 1, 1: 2, 23: 3 });
    const g = geo(hours, 23);
    const { slot, bars } = hourBars(g, hours, 23);
    expect(slot).toBeCloseTo((g.right - g.left) / 24, 5);
    for (const b of bars) {
      expect(b.w).toBeLessThan(slot);
      expect(b.x + b.w / 2).toBeCloseTo(g.left + slot * (b.hour + 0.5), 5);
    }
    expect(bars[1].x - (bars[0].x + bars[0].w)).toBeGreaterThan(0);
    expect(bars[2].x + bars[2].w).toBeLessThanOrEqual(g.right);
  });
  it('每根的位置和曲线的点同一个 x：悬停对着的小时在两种图里一样', () => {
    const hours = hoursOf({ 4: 2, 5: 5 });
    const g = geo(hours, 6);
    const { bars } = hourBars(g, hours, 6);
    for (const b of bars) expect(b.x + b.w / 2).toBeCloseTo(g.pts[b.hour].x, 5);
    const mid = bars[0].x + bars[0].w / 2;
    expect(hourAtX(g, mid, 6)).toBe(bars[0].hour);
  });
  it('底线的实线画到现在这一格的右边，往后是虚线；现在是 23 点时没有虚线', () => {
    const hours = hoursOf({ 3: 2 });
    const g = geo(hours, 10);
    const r = hourBars(g, hours, 10);
    expect(r.baseSolid.from).toBe(g.left);
    expect(r.baseSolid.to).toBeCloseTo(g.left + r.slot * 11, 5);
    expect(r.baseFuture.from).toBe(r.baseSolid.to);
    expect(r.baseFuture.to).toBe(g.right);
    const end = hourBars(geo(hours, 23), hours, 23);
    expect(end.baseFuture.to - end.baseFuture.from).toBeCloseTo(0, 5);
  });
  it('今天一次回复都没有：没有柱子', () => {
    const hours = hoursOf({});
    expect(hourBars(geo(hours, 12), hours, 12).bars).toEqual([]);
  });
  it('轮廓的底边落在底线上，顶在柱子的顶', () => {
    const hours = hoursOf({ 6: 4 });
    const g = geo(hours, 7);
    const { bars } = hourBars(g, hours, 7);
    expect(bars[0].d.startsWith('M')).toBe(true);
    expect(bars[0].d).toContain(`${+g.base.toFixed(2)}`);
    expect(bars[0].y + bars[0].h).toBeCloseTo(g.base, 5);
  });
});

describe('hourAtX：鼠标对着哪一小时', () => {
  it('按钟面分：每一小时占 inner/24 的宽；超出的夹到 0 到现在', () => {
    const g = dayChartGeometry(sampleHours(), 19, 1000, 260);
    const w = (g.right - g.left) / 24;
    expect(hourAtX(g, g.left + w * 3.5, 19)).toBe(3);
    expect(hourAtX(g, g.left + w * 10.01, 19)).toBe(10);
    expect(hourAtX(g, g.left - 30, 19)).toBe(0);
    expect(hourAtX(g, g.right + 30, 19)).toBe(19);
    expect(hourAtX(g, g.left + w * 22, 19)).toBe(19);
  });
});
