import type { Pt, Size, View } from './zoom-math';

/* 看图层打开、关闭时图从小图「长」出来、缩回去的数学（纯函数，不碰 DOM）。
   一张图每一刻用一个「画面」（Frame）说清楚：
   - box：整张图画在哪、画多大（坐标是看图层自己的，左上角为原点，CSS 像素）；
   - vis：看得见的那一块窗口（图盒裁出来的）：静止时是图盒和舞台的交；小图是被裁的格子（相册里的格子、cover）时是那个格子；
   - radius：窗口的圆角（小图的圆角，静止时是 REST_RADIUS）。
   打开、关闭都在两个画面之间插值：一头是小图（thumbFrame：图盖满小图那一块、按 cover 裁），一头是静止的画面（restFrame：此刻的视图）。
   盒、窗口、圆角各自线性插值：两头的窗口都在各自的盒里，线性插值以后窗口仍在盒里（凸组合），所以裁出来的边永远不会是负数。
   进度 e（0 在小图、1 在静止）由用的人给；打开到一半反向，e 从当前的值往回走，画面原路回去。 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Frame {
  box: Rect;
  vis: Rect;
  radius: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) };
}

/** 两块的交；不相交时是一块没有面积的（宽高 0，位置取 a 的） */
export function intersect(a: Rect, b: Rect): Rect {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  return x2 > x1 && y2 > y1
    ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
    : { x: a.x, y: a.y, w: 0, h: 0 };
}

/** 看图层里静止时图的圆角 */
const REST_RADIUS = 14;

/** r 露在 seen 里的那一段；整个在外面时是贴着近的那条边、没有面积的一条，图就收进那条边里 */
export function seenOf(r: Rect, seen: Rect): Rect {
  const fit = (v: number, from: number, size: number) => Math.min(from + size, Math.max(from, v));
  const x = fit(r.x, seen.x, seen.w);
  const y = fit(r.y, seen.y, seen.h);
  return {
    x,
    y,
    w: fit(r.x + r.w, seen.x, seen.w) - x,
    h: fit(r.y + r.h, seen.y, seen.h) - y,
  };
}

/** 小图一头的画面：图按 cover 盖满小图那一块（比例对得上时刚好，对不上时多出来的被裁掉），窗口是小图在 seen 里露出来的那一段，圆角取小图的 */
export function thumbFrame(thumb: Rect, radius: number, nat: Size, seen: Rect): Frame {
  const s = Math.max(thumb.w / nat.w, thumb.h / nat.h);
  const w = nat.w * s;
  const h = nat.h * s;
  const cx = thumb.x + thumb.w / 2;
  const cy = thumb.y + thumb.h / 2;
  return { box: { x: cx - w / 2, y: cy - h / 2, w, h }, vis: seenOf(thumb, seen), radius };
}

/** 静止的一头：图在视图（scale、cx、cy 是相对舞台的）里的样子，舞台在 stage（看图层自己的坐标）；窗口是图盒和舞台的交，没有圆角 */
export function restFrame(nat: Size, view: View, stage: Rect): Frame {
  const w = nat.w * view.scale;
  const h = nat.h * view.scale;
  const box = { x: stage.x + view.cx - w / 2, y: stage.y + view.cy - h / 2, w, h };
  return { box, vis: intersect(box, stage), radius: REST_RADIUS };
}

/** 两个画面之间插值：e 是 0（a）到 1（b）的进度 */
export function morph(a: Frame, b: Frame, e: number): Frame {
  return {
    box: lerpRect(a.box, b.box, e),
    vis: lerpRect(a.vis, b.vis, e),
    radius: lerp(a.radius, b.radius, e),
  };
}

/** 窗口离图盒四边各多远（屏幕像素，不会是负数） */
export function insetsOf(f: Frame) {
  const l = Math.max(0, f.vis.x - f.box.x);
  const t = Math.max(0, f.vis.y - f.box.y);
  const r = Math.max(0, f.box.x + f.box.w - (f.vis.x + f.vis.w));
  const b = Math.max(0, f.box.y + f.box.h - (f.vis.y + f.vis.h));
  return { top: t, right: r, bottom: b, left: l };
}

const px = (v: number) => `${Math.round(v * 1000) / 1000}px`;

/** 画面写成样式：图元素本身按 base 的大小排在看图层的左上角（transform-origin 在左上），位置和缩放写 transform；
    窗口和圆角写 clip-path，数要换成图元素自己的像素（除以缩放） */
export function styleOf(f: Frame, base: Size): { transform: string; clipPath: string } {
  const k = base.w > 0 ? f.box.w / base.w : 1;
  const ins = insetsOf(f);
  const u = (v: number) => px(k > 0 ? v / k : 0);
  const r = f.radius > 0 ? ` round ${u(f.radius)}` : '';
  return {
    transform: `translate(${px(f.box.x)}, ${px(f.box.y)}) scale(${Math.round(k * 100000) / 100000})`,
    clipPath: `inset(${u(ins.top)} ${u(ins.right)} ${u(ins.bottom)} ${u(ins.left)}${r})`,
  };
}

/** 小图能不能当打开、关闭动画的起点：有面积、至少有一部分在 bounds（视口，或看图层的范围）里。不行就改成淡入淡出 */
export function usableThumb(rect: Rect, bounds: Rect): boolean {
  if (!(rect.w >= 1 && rect.h >= 1)) return false;
  return intersect(rect, bounds).w > 0;
}

/** 视口里的一块换成看图层自己的坐标：减去看图层的位置，再除以 CSS zoom（量出来的是视口像素） */
export function toLocalRect(
  r: { left: number; top: number; width: number; height: number },
  origin: Pt,
  zoom: number,
): Rect {
  return {
    x: (r.left - origin.x) / zoom,
    y: (r.top - origin.y) / zoom,
    w: r.width / zoom,
    h: r.height / zoom,
  };
}
