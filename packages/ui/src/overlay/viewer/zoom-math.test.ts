import { describe, expect, it } from 'vitest';
import {
  MAX_FACTOR,
  canPan,
  clampView,
  fitView,
  limitsOf,
  panBy,
  sizeAt,
  stepZoom,
  toggleScale,
  wheelFactor,
  zoomAt,
} from './zoom-math';

const stage = { w: 1000, h: 600 };

describe('几个档', () => {
  it('大图：适合窗口是放得进舞台的最大比例；原图大小按 devicePixelRatio 换算；最大是原图的 4 倍', () => {
    const l = limitsOf({ w: 4000, h: 2000 }, stage, 1.25);
    expect(l.fit).toBeCloseTo(0.25); // min(1000/4000, 600/2000) = .25，小于原图大小 0.8
    expect(l.actual).toBeCloseTo(0.8);
    expect(l.min).toBe(l.fit);
    expect(l.max).toBeCloseTo(0.8 * MAX_FACTOR);
  });

  it('宽的、高的各按卡得住的那一边', () => {
    expect(limitsOf({ w: 2000, h: 600 }, stage, 1).fit).toBeCloseTo(0.5);
    expect(limitsOf({ w: 600, h: 3000 }, stage, 1).fit).toBeCloseTo(0.2);
  });

  it('比舞台小的图：适合窗口就是原图大小，不放大；仍能往上放到 4 倍', () => {
    const l = limitsOf({ w: 320, h: 200 }, stage, 1);
    expect(l.fit).toBe(1);
    expect(l.actual).toBe(1);
    expect(l.max).toBe(4);
    const l2 = limitsOf({ w: 320, h: 200 }, stage, 2);
    expect(l2.fit).toBe(0.5);
    expect(l2.max).toBe(2);
  });

  it('还没量到大小（0、NaN）时给一组正常的数，不出 NaN', () => {
    for (const l of [
      limitsOf({ w: 0, h: 0 }, stage, 1),
      limitsOf({ w: 100, h: 100 }, { w: 0, h: 0 }, 1),
      limitsOf({ w: 100, h: 100 }, stage, Number.NaN),
    ]) {
      expect(Number.isFinite(l.fit) && Number.isFinite(l.max)).toBe(true);
      expect(l.min).toBeLessThanOrEqual(l.max);
    }
  });

  it('适合窗口的视图居中', () => {
    const l = limitsOf({ w: 4000, h: 2000 }, stage, 1);
    expect(fitView(l, stage)).toEqual({ scale: l.fit, cx: 500, cy: 300 });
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

  it('一个方向大、一个方向小：大的方向能拖，小的方向居中', () => {
    const v = clampView({ scale: 0.4, cx: 900, cy: 50 }, img, stage); // 1600×800：宽高都大
    expect(v.cx).toBe(800);
    expect(v.cy).toBe(200);
    const wide = clampView({ scale: 0.45, cx: 0, cy: 0 }, { w: 4000, h: 1000 }, stage); // 1800×450
    expect(wide.cx).toBe(100);
    expect(wide.cy).toBe(300);
  });

  it('canPan：图超出舞台才能拖', () => {
    expect(canPan({ scale: 0.25, cx: 500, cy: 300 }, img, stage)).toBe(false);
    expect(canPan({ scale: 0.5, cx: 500, cy: 300 }, img, stage)).toBe(true);
  });

  it('panBy 拖了以后仍在边界里', () => {
    const v = { scale: 0.5, cx: 1000, cy: 500 };
    expect(panBy(v, 300, 300, img, stage)).toEqual({ scale: 0.5, cx: 1000, cy: 500 });
    expect(panBy(v, -100, -50, img, stage)).toEqual({ scale: 0.5, cx: 900, cy: 450 });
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

  it('比例夹在最小和最大之间', () => {
    const v = { scale: 0.5, cx: 1000, cy: 500 };
    expect(zoomAt(v, 100, { x: 0, y: 0 }, l, img, stage).scale).toBe(l.max);
    expect(zoomAt(v, 0.0001, { x: 500, y: 300 }, l, img, stage).scale).toBe(l.min);
  });

  it('缩回适合窗口时回到居中', () => {
    const v = { scale: 1, cx: 900, cy: 100 };
    const back = zoomAt(v, l.fit, { x: 123, y: 77 }, l, img, stage);
    expect(back.cx).toBe(500);
    expect(back.cy).toBe(300);
  });

  it('放大以后位置仍在合法的范围里', () => {
    const z = zoomAt({ scale: l.fit, cx: 500, cy: 300 }, 4, { x: 0, y: 0 }, l, img, stage);
    expect(z).toEqual(clampView(z, img, stage));
  });
});

describe('滚轮、双击', () => {
  it('向上滚放大，向下滚缩小；捏合的系数更大；一个事件的幅度有上限', () => {
    expect(wheelFactor(-100, 0, false)).toBeGreaterThan(1);
    expect(wheelFactor(100, 0, false)).toBeLessThan(1);
    expect(wheelFactor(-100, 0, false) * wheelFactor(100, 0, false)).toBeCloseTo(1);
    expect(wheelFactor(-5, 0, true)).toBeGreaterThan(wheelFactor(-5, 0, false));
    expect(wheelFactor(-100000, 0, false)).toBe(wheelFactor(-240, 0, false));
    expect(wheelFactor(-3, 1, false)).toBeCloseTo(wheelFactor(-48, 0, false));
  });

  it('双击：适合窗口 → 原图大小 → 适合窗口', () => {
    const l = limitsOf({ w: 4000, h: 2000 }, stage, 1.25);
    expect(toggleScale(l.fit, l)).toBeCloseTo(l.actual);
    expect(toggleScale(l.actual, l)).toBe(l.fit);
    expect(toggleScale(l.max, l)).toBe(l.fit);
    expect(toggleScale(l.fit * 1.01, l)).toBeCloseTo(l.actual);
  });

  it('小图双击：从原图大小放大到 2 倍，再回来；2 倍超过最大时取最大', () => {
    const l = limitsOf({ w: 320, h: 200 }, stage, 1);
    expect(toggleScale(1, l)).toBe(2);
    expect(toggleScale(2, l)).toBe(1);
    expect(sizeAt({ w: 320, h: 200 }, 2)).toEqual({ w: 640, h: 400 });
  });
});

describe('平滑缩放的一帧', () => {
  const img = { w: 4000, h: 2000 };
  const l = limitsOf(img, stage, 1);

  it('光标下的点本来够得着时：逐帧逼近目标，最后正好落在目标上，每一帧光标下面的图像点都不动', () => {
    const start = { scale: 0.25, cx: 500, cy: 300 };
    let v = start;
    const at = { x: 700, y: 200 };
    const imgPt = (view: typeof v) => ({
      x: (at.x - view.cx) / view.scale,
      y: (at.y - view.cy) / view.scale,
    });
    const p0 = imgPt(v);
    let done = false;
    let last = v.scale;
    for (let i = 0; i < 200 && !done; i++) {
      const r = stepZoom(v, { scale: 1, anchor: at, from: start }, 16, 60, l, img, stage);
      v = r.view;
      done = r.done;
      expect(v.scale).toBeGreaterThanOrEqual(last);
      last = v.scale;
      const p = imgPt(v);
      expect(p.x).toBeCloseTo(p0.x, 5);
      expect(p.y).toBeCloseTo(p0.y, 5);
    }
    expect(done).toBe(true);
    expect(v.scale).toBe(1);
  });

  it('终点要夹进范围时：路上锚点不动、偏移随进度补上，没有跳变，终点是夹过的视图', () => {
    /* 图比舞台小时（适合窗口 1000×500，舞台高 600），在靠左上角的点放大：终点要把图的边拉回舞台边 */
    const start = { scale: 0.25, cx: 500, cy: 300 };
    const at = { x: 30, y: 30 };
    const goal = { scale: 0.5, anchor: at, from: start };
    const end = clampView(zoomAt(start, 0.5, at, l, img, stage), img, stage);
    let v = start;
    let done = false;
    let last = start;
    for (let i = 0; i < 300 && !done; i++) {
      const r = stepZoom(v, goal, 16, 60, l, img, stage);
      v = r.view;
      done = r.done;
      // 每一帧只走一小步：位置不会一步跳很远
      expect(Math.abs(v.cx - last.cx)).toBeLessThan(120);
      expect(Math.abs(v.cy - last.cy)).toBeLessThan(120);
      last = v;
    }
    expect(done).toBe(true);
    expect(v).toEqual(end);
  });

  it('没有锚点：比例和位置一起回到目标（回到适合窗口）', () => {
    let v = { scale: 1, cx: 900, cy: 100 };
    let done = false;
    for (let i = 0; i < 400 && !done; i++) {
      const r = stepZoom(v, { scale: l.fit, cx: 500, cy: 300 }, 16, 80, l, img, stage);
      v = r.view;
      done = r.done;
    }
    expect(done).toBe(true);
    expect(v).toEqual({ scale: l.fit, cx: 500, cy: 300 });
  });

  it('目标比例夹在范围里；已经在目标上就是走完了', () => {
    const r = stepZoom(
      { scale: l.max, cx: 500, cy: 300 },
      { scale: 99, anchor: { x: 0, y: 0 } },
      16,
      60,
      l,
      img,
      stage,
    );
    expect(r.done).toBe(true);
    expect(r.view.scale).toBe(l.max);
  });
});
