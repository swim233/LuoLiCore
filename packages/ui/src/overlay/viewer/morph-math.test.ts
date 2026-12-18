import { describe, expect, it } from 'vitest';
import {
  insetsOf,
  intersect,
  lerpRect,
  morph,
  restFrame,
  styleOf,
  thumbFrame,
  toLocalRect,
  usableThumb,
} from './morph-math';

const nat = { w: 1600, h: 1000 };
const stage = { x: 0, y: 0, w: 1000, h: 600 };

describe('打开、关闭的两头', () => {
  it('小图比例和图一样：图盒就是小图那一块，窗口没有裁', () => {
    const f = thumbFrame({ x: 100, y: 200, w: 160, h: 100 }, 10, nat);
    expect(f.box.x).toBeCloseTo(100);
    expect(f.box.y).toBeCloseTo(200);
    expect(f.box.w).toBeCloseTo(160);
    expect(f.box.h).toBeCloseTo(100);
    expect(insetsOf(f)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    expect(f.radius).toBe(10);
  });

  it('小图是被裁的格子（比图瘦）：按 cover 盖满，多出来的左右被裁，图不变形', () => {
    const f = thumbFrame({ x: 0, y: 0, w: 100, h: 100 }, 0, nat);
    // 盖满 100×100：图 1600×1000 放大到高 100，宽 160
    expect(f.box.w).toBeCloseTo(160);
    expect(f.box.h).toBeCloseTo(100);
    expect(f.box.w / f.box.h).toBeCloseTo(nat.w / nat.h);
    const ins = insetsOf(f);
    expect(ins.left).toBeCloseTo(30);
    expect(ins.right).toBeCloseTo(30);
    expect(ins.top).toBeCloseTo(0);
    expect(ins.bottom).toBeCloseTo(0);
  });

  it('静止的一头：适合窗口时窗口就是整张图，放大超出舞台时窗口是舞台', () => {
    const fit = restFrame(nat, { scale: 0.5, cx: 500, cy: 300 }, stage);
    expect(fit.box).toEqual({ x: 100, y: 50, w: 800, h: 500 });
    expect(fit.vis).toEqual(fit.box);
    const big = restFrame(nat, { scale: 1, cx: 700, cy: 300 }, stage);
    expect(big.vis).toEqual(stage);
    expect(insetsOf(big).left).toBeGreaterThan(0);
  });

  it('舞台不在看图层的左上角时（四周留边、下面有信息条）位置算上舞台的位置', () => {
    const f = restFrame(nat, { scale: 0.5, cx: 400, cy: 250 }, { x: 0, y: 0, w: 800, h: 500 });
    expect(f.box.x).toBe(0);
    const g = restFrame(nat, { scale: 0.5, cx: 400, cy: 250 }, { x: 50, y: 20, w: 800, h: 500 });
    expect(g.box.x).toBe(50);
    expect(g.box.y).toBe(20 + 250 - 250);
  });
});

describe('插值', () => {
  const a = thumbFrame({ x: 20, y: 700, w: 100, h: 100 }, 12, nat);
  const b = restFrame(nat, { scale: 0.5, cx: 500, cy: 300 }, stage);

  it('两头对得上', () => {
    expect(morph(a, b, 0)).toEqual(a);
    expect(morph(a, b, 1)).toEqual(b);
  });

  it('中间每一步窗口都在图盒里面（裁边不会是负数），圆角从小图的走到 0', () => {
    for (let i = 0; i <= 20; i++) {
      const f = morph(a, b, i / 20);
      const x = intersect(f.box, f.vis);
      expect(x.w).toBeCloseTo(f.vis.w);
      expect(x.h).toBeCloseTo(f.vis.h);
      const ins = insetsOf(f);
      for (const v of Object.values(ins)) expect(v).toBeGreaterThanOrEqual(0);
    }
    expect(morph(a, b, 0.5).radius).toBeCloseTo(6);
    expect(morph(a, b, 1).radius).toBe(0);
  });

  it('中途反向：同一个进度画出同一个画面（原路回去）', () => {
    expect(morph(a, b, 0.37)).toEqual(morph(a, b, 0.37));
    expect(lerpRect(a.box, b.box, 0.5).w).toBeCloseTo((a.box.w + b.box.w) / 2);
  });
});

describe('写成样式', () => {
  it('缩放是图盒宽除以图元素的宽；窗口和圆角的数换成图元素自己的像素', () => {
    const f = thumbFrame({ x: 10, y: 20, w: 100, h: 100 }, 8, nat);
    const s = styleOf(f, { w: 800, h: 500 });
    // 图盒宽 160：缩放 0.2
    expect(s.transform).toBe('translate(-20px, 20px) scale(0.2)');
    // 左右各裁 30 个屏幕像素 = 150 个图元素的像素；圆角 8 → 40
    expect(s.clipPath).toBe('inset(0px 150px 0px 150px round 40px)');
  });

  it('没有圆角、没有裁边时 round 不写', () => {
    const f = restFrame(nat, { scale: 0.5, cx: 500, cy: 300 }, stage);
    expect(styleOf(f, { w: 800, h: 500 }).clipPath).toBe('inset(0px 0px 0px 0px)');
  });
});

describe('小图能不能当起点', () => {
  const view = { x: 0, y: 0, w: 1000, h: 700 };
  it('在视口里的、只露出一半的可以；没有面积、整个在视口外的不行', () => {
    expect(usableThumb({ x: 100, y: 100, w: 50, h: 50 }, view)).toBe(true);
    expect(usableThumb({ x: 100, y: 680, w: 50, h: 50 }, view)).toBe(true);
    expect(usableThumb({ x: 100, y: 100, w: 0, h: 0 }, view)).toBe(false);
    expect(usableThumb({ x: 100, y: 800, w: 50, h: 50 }, view)).toBe(false);
    expect(usableThumb({ x: -200, y: 100, w: 50, h: 50 }, view)).toBe(false);
  });
});

describe('视口坐标换成看图层自己的坐标', () => {
  it('减去位置，除以 CSS zoom', () => {
    expect(
      toLocalRect({ left: 300, top: 150, width: 200, height: 100 }, { x: 100, y: 50 }, 2),
    ).toEqual({
      x: 100,
      y: 50,
      w: 100,
      h: 50,
    });
    expect(toLocalRect({ left: 30, top: 40, width: 10, height: 20 }, { x: 0, y: 0 }, 1)).toEqual({
      x: 30,
      y: 40,
      w: 10,
      h: 20,
    });
  });
});
