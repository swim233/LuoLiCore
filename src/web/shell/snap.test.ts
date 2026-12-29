import { describe, expect, it } from 'vitest';
import { snapRect } from './snap';

describe('外框矩形吸附到设备像素', () => {
  it('每条边各自取最近的格子（右边、下边不是左边、上边加上凑整的宽高）', () => {
    const dpr = 1.25;
    const near = (v: number) => Math.round(v * dpr) / dpr;
    for (let i = 0; i <= 40; i++) {
      const r = {
        left: 10 - i * 0.13,
        top: 10 - i * 0.07,
        width: 100 + i * 0.31,
        height: 100 + i * 0.19,
      };
      const s = snapRect(r, dpr);
      expect(s.left).toBeCloseTo(near(r.left), 9);
      expect(s.top).toBeCloseTo(near(r.top), 9);
      expect(s.left + s.width).toBeCloseTo(near(r.left + r.width), 9);
      expect(s.top + s.height).toBeCloseTo(near(r.top + r.height), 9);
    }
  });

  it('和浏览器画真元素时一样：半个设备像素往大的一边凑（757.5 个设备像素的上边落在 758）', () => {
    expect(snapRect({ left: 0, top: 606, width: 10, height: 10 }, 1.25).top).toBe(758 / 1.25);
  });
});
