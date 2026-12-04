import { describe, expect, it } from 'vitest';
import { toLocalPx, zoomFactor, zoomOf } from './zoom';

describe('放在 CSS zoom 里：视口像素和元素自己的 css 像素', () => {
  it('zoomFactor：没有、不是正数、不是有限数时当成 1', () => {
    expect(zoomFactor(undefined)).toBe(1);
    expect(zoomFactor(0)).toBe(1);
    expect(zoomFactor(-2)).toBe(1);
    expect(zoomFactor(Number.NaN)).toBe(1);
    expect(zoomFactor(Number.POSITIVE_INFINITY)).toBe(1);
    expect(zoomFactor(1)).toBe(1);
    expect(zoomFactor(1.25)).toBe(1.25);
    expect(zoomFactor(0.9)).toBe(0.9);
  });
  it('zoomOf：取元素的 currentCSSZoom；浏览器不认（没有这个属性）时是 1', () => {
    expect(zoomOf({ currentCSSZoom: 1.75 })).toBe(1.75);
    expect(zoomOf({})).toBe(1);
    expect(zoomOf({ currentCSSZoom: 0 })).toBe(1);
  });
  it('toLocalPx：没有 zoom（1）时数一点不变，写进样式的字符串也和以前一样', () => {
    for (const n of [0, 28, 32, 131.5625, 70.921875, 259.99609375, 0.00390625, -0.403125, 7.75]) {
      expect(toLocalPx(n, 1)).toBe(n);
      expect(`${toLocalPx(n, 1)}px`).toBe(`${n}px`);
    }
  });
  it('toLocalPx：有 zoom 时视口像素除以缩放；舞台放大和顶栏缩放叠着时按连乘的倍数', () => {
    expect(toLocalPx(260 * 1.25, 1.25)).toBe(260);
    expect(toLocalPx(32 * 1.1, 1.1)).toBeCloseTo(32, 10);
    expect(toLocalPx(0, 1.25)).toBe(0);
    expect(toLocalPx(-12.5, 1.25)).toBe(-10);
    const z = zoomOf({ currentCSSZoom: 1.25 * 1.4 });
    expect(toLocalPx(100, z)).toBeCloseTo(100 / 1.75, 10);
  });
});
