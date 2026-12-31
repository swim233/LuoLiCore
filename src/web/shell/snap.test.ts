import { describe, expect, it } from 'vitest';
import { cutOf, seat, snapRect, stepsOf } from './snap';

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

  it('副本的位置：外层落在整数个设备像素上，加上零头还是原来的位置，大小不变', () => {
    const r = { left: 1456.14, top: 702.36, width: 390.26, height: 274.66 };
    const [at, rest] = seat(r, 1.25);
    expect(at.left * 1.25).toBeCloseTo(Math.round(r.left * 1.25), 9);
    expect(at.top * 1.25).toBeCloseTo(Math.round(r.top * 1.25), 9);
    expect(at.left + rest.left).toBeCloseTo(r.left, 9);
    expect(at.top + rest.top).toBeCloseTo(r.top, 9);
    expect([at.width, at.height]).toEqual([r.width, r.height]);
  });

  it('一起动的一起取整：总是整数个设备像素；差不到半个像素的几行挪一样多，行距不跳', () => {
    const dpr = 1.25;
    for (let i = 0; i <= 60; i++) {
      const layer = 7 - i * 0.117;
      const steps = stepsOf(dpr, layer, Math.round(layer * dpr) / dpr);
      const [a, b, far] = [steps(layer + 0.3), steps(layer - 0.05), steps(layer * 3 + 2)];
      expect(a).toBe(Math.round(layer * dpr) / dpr);
      expect(b).toBe(a);
      expect(Math.abs(far * dpr - Math.round(far * dpr))).toBeLessThan(1e-9);
      expect(Math.abs(far - (layer * 3 + 2)) * dpr).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it('滚出列表的字：露在外面的上下各裁掉多少，整个出去时全裁掉', () => {
    const see = { top: 100, bottom: 300 };
    expect(cutOf(150, 20, see)).toEqual({ top: 0, bottom: 0 });
    expect(cutOf(90, 20, see)).toEqual({ top: 10, bottom: 0 });
    expect(cutOf(295, 20, see)).toEqual({ top: 0, bottom: 15 });
    expect(cutOf(-500, 20, see).top).toBe(20);
    expect(cutOf(900, 20, see).bottom).toBe(20);
  });
});
