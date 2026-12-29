import { describe, expect, it } from 'vitest';
import { MAX_FACTOR, clampView, limitsOf, zoomAt } from './zoom-math';

const stage = { w: 1000, h: 600 };

describe('几个档', () => {
  it('大图：适合窗口是放得进舞台的最大比例；原图大小按 devicePixelRatio 换算；最大是原图的 4 倍', () => {
    const l = limitsOf({ w: 4000, h: 2000 }, stage, 1.25);
    expect(l.fit).toBeCloseTo(0.25); // min(1000/4000, 600/2000) = .25，小于原图大小 0.8
    expect(l.actual).toBeCloseTo(0.8);
    expect(l.min).toBe(l.fit);
    expect(l.max).toBeCloseTo(0.8 * MAX_FACTOR);
  });
});

describe('拖动的边界', () => {
  const img = { w: 4000, h: 2000 };

  it('图比舞台大的方向，边不能拖进舞台里面；小的方向居中', () => {
    // 放到 0.5：图 2000×1000，比舞台宽也高
    const v = { scale: 0.5, cx: 500, cy: 300 };
    expect(clampView({ ...v, cx: 5000, cy: 5000 }, img, stage)).toEqual({
      scale: 0.5,
      cx: 1000, // 图左边贴着舞台左边：cx = 图宽的一半
      cy: 500,
    });
    expect(clampView({ ...v, cx: -5000, cy: -5000 }, img, stage)).toEqual({
      scale: 0.5,
      cx: 0, // 图右边贴着舞台右边：cx = 舞台宽 − 图宽的一半
      cy: 100,
    });
    // 放到 0.2：图 800×400，比舞台小，居中
    expect(clampView({ scale: 0.2, cx: 10, cy: 10 }, img, stage)).toEqual({
      scale: 0.2,
      cx: 500,
      cy: 300,
    });
  });
});

describe('以某点为中心缩放', () => {
  const img = { w: 4000, h: 2000 };
  const l = limitsOf(img, stage, 1);

  it('缩放以后光标下面的图像点不动（没有被边界夹到时）', () => {
    const v = { scale: 0.5, cx: 1000, cy: 500 };
    const at = { x: 400, y: 250 };
    const imgPt = (view: typeof v) => ({
      x: (at.x - view.cx) / view.scale,
      y: (at.y - view.cy) / view.scale,
    });
    const before = imgPt(v);
    const after = imgPt(zoomAt(v, 0.8, at, l, img, stage));
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });
});
