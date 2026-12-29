import { describe, expect, it } from 'vitest';
import { toLocalPx, zoomOf } from './zoom';

describe('放在 CSS zoom 里：视口像素和元素自己的 css 像素', () => {
  it('toLocalPx：有 zoom 时视口像素除以缩放；舞台放大和顶栏缩放叠着时按连乘的倍数', () => {
    expect(toLocalPx(260 * 1.25, 1.25)).toBe(260);
    expect(toLocalPx(32 * 1.1, 1.1)).toBeCloseTo(32, 10);
    expect(toLocalPx(0, 1.25)).toBe(0);
    expect(toLocalPx(-12.5, 1.25)).toBe(-10);
    const z = zoomOf({ currentCSSZoom: 1.25 * 1.4 });
    expect(toLocalPx(100, z)).toBeCloseTo(100 / 1.75, 10);
  });
});
