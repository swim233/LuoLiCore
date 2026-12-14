import type { Rect } from './morph';

/* 外框矩形的吸附（纯函数，morph.tsx 的 shellRectAt 用）：四条边各自落在整数的设备像素上，和浏览器画没有变换的真元素时一样。 */

/** 四条边各自吸附到设备像素（dpr 是设备像素比）：宽高取吸附后的右边、下边减左边、上边，不各自凑整，所以相邻两帧的边只会差整数个设备像素 */
export function snapRect(r: Rect, dpr: number): Rect {
  const q = (v: number) => Math.round(v * dpr) / dpr;
  const left = q(r.left);
  const top = q(r.top);
  return { left, top, width: q(r.left + r.width) - left, height: q(r.top + r.height) - top };
}

/** 两个矩形之间按 k（0 是 a，1 是 b）取中间值 */
export function mixRect(a: Rect, b: Rect, k: number): Rect {
  const m = (x: number, y: number) => x + (y - x) * k;
  return {
    left: m(a.left, b.left),
    top: m(a.top, b.top),
    width: m(a.width, b.width),
    height: m(a.height, b.height),
  };
}
