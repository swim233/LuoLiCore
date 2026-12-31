import { describe, expect, it } from 'vitest';
import { POP, SOFT, bezierSteps, softAt, softSteps, springCurve, SPRING_VIEW } from './easing';

/* CSS 里用的弹簧曲线：走到哪了由 linear(…) 里的点说了算，点是等间隔的 */
const pointsOf = (css: string) =>
  /^linear\((.*)\)$/
    .exec(css)![1]
    .split(',')
    .map((v) => Number(v));
/** 从什么时候（毫秒）起离终点一直不到 1% */
const nearOf = ({ ms, css }: { ms: number; css: string }) => {
  const p = pointsOf(css);
  return ((p.findLastIndex((v) => Math.abs(v - 1) >= 0.01) + 1) * ms) / (p.length - 1);
};

describe('弹簧写成的 CSS 曲线', () => {
  it.each([
    ['位移', SOFT],
    ['整页', springCurve(SPRING_VIEW)],
  ])('%s：不冲过头，离终点不到 1% 以后很快停下，正好停在终点', (_name, curve) => {
    const p = pointsOf(curve.css);
    expect(p[0]).toBe(0);
    expect(p.at(-1)).toBe(1);
    expect(p).toEqual([...p].sort((a, b) => a - b));
    expect(curve.ms - nearOf(curve)).toBeLessThan(60);
  });

  it.each([
    [66, 1.25],
    [8, 1.1],
    [-300, 1],
  ])(
    '带字的位移 %i 像素、缩放 %f：每一格离终点都是整数个设备像素，只往前走，走法和原来的差不到一格',
    (px, dpr) => {
      const all = Math.abs(px) * dpr;
      const pts = /^linear\((.*),1\)$/
        .exec(softSteps(px, dpr))![1]
        .split(',')
        .map((s) => s.split(' ').map(parseFloat));
      const smooth = pointsOf(SOFT.css);
      let last = -1;
      for (const [v, at] of pts) {
        const left = (1 - v) * all;
        expect(Math.abs(left - Math.round(left))).toBeLessThan(0.01);
        expect(v).toBeGreaterThanOrEqual(last);
        last = v;
        const x = (at / 100) * (smooth.length - 1);
        const i = Math.min(smooth.length - 2, Math.floor(x));
        const p = smooth[i] + (smooth[i + 1] - smooth[i]) * (x - i);
        expect(Math.abs(v - p) * all).toBeLessThan(1.5 + all * 0.01);
      }
      expect(last).toBe(1);
    },
  );

  it('按 cubic-bezier 走的位移：每一刻都在整像素上，快慢和那条曲线一样，停在终点', () => {
    const pts = /^linear\((.*),1\)$/
      .exec(bezierSteps([0, 0, 0.58, 1], 40, 150, 1.25))![1]
      .split(',')
      .map((v) => v.split(' ').map(parseFloat));
    for (const [v] of pts) expect(Math.abs(v * 50 - Math.round(v * 50))).toBeLessThan(0.01);
    /* ease-out 走到一半的时间时已经走了 68% */
    expect(pts.findLast(([, at]) => at <= 50)![0]).toBeCloseTo(0.68, 1);
    expect(pts.at(-1)![0]).toBe(1);
  });

  it('自己逐帧算的和写成 CSS 的是同一条，时间出了头就停在两头', () => {
    const p = pointsOf(SOFT.css);
    p.forEach((v, i) => expect(Math.abs(softAt(i / (p.length - 1)) - v)).toBeLessThan(0.005));
    expect([softAt(-1), softAt(2)]).toEqual([0, 1]);
  });

  it('弹出来的小东西：冲过头一次再回来，回来以后不再晃', () => {
    const p = pointsOf(POP.css);
    const top = p.indexOf(Math.max(...p));
    expect(p[top]).toBeGreaterThan(1.03);
    expect(p[top]).toBeLessThan(1.08);
    expect(p.slice(top)).toEqual(p.slice(top).sort((a, b) => b - a));
    expect(p.at(-1)).toBe(1);
    expect(POP.ms - nearOf(POP)).toBeLessThan(80);
  });
});
