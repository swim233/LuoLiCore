import { describe, expect, it } from 'vitest';
import { mixRect, snapRect } from './snap';

const onGrid = (v: number, dpr: number) => Math.abs(v * dpr - Math.round(v * dpr)) < 1e-9;

describe('外框矩形吸附到设备像素', () => {
  it('四条边都落在整数的设备像素上（125%）', () => {
    const r = snapRect({ left: 33.3, top: 66.1, width: 488.6, height: 522.4 }, 1.25);
    for (const v of [r.left, r.top, r.left + r.width, r.top + r.height])
      expect(onGrid(v, 1.25)).toBe(true);
  });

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

  it('已经在格子上的矩形不变；整数缩放下边落在整数 CSS 像素上', () => {
    const r = { left: 24, top: 66, width: 993.2, height: 1060 };
    expect(snapRect({ left: 24, top: 66, width: 993, height: 1060 }, 1)).toEqual({
      left: 24,
      top: 66,
      width: 993,
      height: 1060,
    });
    const s = snapRect(r, 1);
    expect(Number.isInteger(s.left + s.width)).toBe(true);
    expect(snapRect(s, 1)).toEqual(s);
  });

  it('和浏览器画真元素时一样：半个设备像素往大的一边凑（757.5 个设备像素的上边落在 758）', () => {
    expect(snapRect({ left: 0, top: 606, width: 10, height: 10 }, 1.25).top).toBe(758 / 1.25);
  });
});

describe('两个矩形之间取中间值', () => {
  const a = { left: 0, top: 0, width: 100, height: 50 };
  const b = { left: 10, top: 20, width: 200, height: 150 };
  it('0 是前一个，1 是后一个，0.5 是正中', () => {
    expect(mixRect(a, b, 0)).toEqual(a);
    expect(mixRect(a, b, 1)).toEqual(b);
    expect(mixRect(a, b, 0.5)).toEqual({ left: 5, top: 10, width: 150, height: 100 });
  });
});
