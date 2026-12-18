/* 看图层里缩放和拖动的数学（纯函数，不碰 DOM，node 里能 import；ImageViewer 用）。
   坐标：舞台（放图的那块地方）的左上角是原点，单位是 CSS 像素。一张图用「视图」说清楚它此刻在哪：
   - scale：一个图像像素占几个 CSS 像素；
   - cx、cy：图的中心在舞台里的位置。
   几个固定的档（limitsOf）：
   - actual 原图大小：图的一个像素对屏幕的一个像素，即 1 / devicePixelRatio（放在 CSS zoom 里时调用的人把 zoom 乘进 dpr）；
   - fit 适合窗口：整张图放得进舞台的最大比例，但不超过原图大小——图本来就比舞台小时按原图大小显示，不放大糊掉；
   - 最小是 fit，最大是原图大小的 4 倍（MAX_FACTOR）；小图也能从原图大小往上放到 4 倍。
   拖动时边不留空：图比舞台大的那个方向，图的边不能拖进舞台里面；图比舞台小的方向，图居中。 */

export interface Size {
  w: number;
  h: number;
}
export interface Pt {
  x: number;
  y: number;
}
export interface View {
  scale: number;
  cx: number;
  cy: number;
}
export interface Limits {
  /** 适合窗口 */
  fit: number;
  /** 原图大小（一个像素对一个屏幕像素） */
  actual: number;
  min: number;
  max: number;
}

/** 最大放到原图大小的几倍 */
export const MAX_FACTOR = 4;

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** 这张图在这块舞台里的几个档。图或舞台没有大小（还没量到）时全按 1，别的函数照常不出 NaN */
export function limitsOf(img: Size, stage: Size, dpr: number): Limits {
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const actual = 1 / d;
  if (!(img.w > 0 && img.h > 0 && stage.w > 0 && stage.h > 0))
    return { fit: actual, actual, min: actual, max: actual * MAX_FACTOR };
  const contain = Math.min(stage.w / img.w, stage.h / img.h);
  const fit = Math.min(contain, actual);
  return { fit, actual, min: fit, max: actual * MAX_FACTOR };
}

/** 适合窗口的视图：居中 */
export function fitView(l: Limits, stage: Size): View {
  return { scale: l.fit, cx: stage.w / 2, cy: stage.h / 2 };
}

/** 图此刻在舞台里画多大 */
export const sizeAt = (img: Size, scale: number): Size => ({ w: img.w * scale, h: img.h * scale });

/** 把视图的位置夹到合法的范围：图比舞台大的方向，图的边不进舞台里面；比舞台小的方向居中 */
export function clampView(v: View, img: Size, stage: Size): View {
  const { w, h } = sizeAt(img, v.scale);
  const cx = w <= stage.w ? stage.w / 2 : clamp(v.cx, stage.w - w / 2, w / 2);
  const cy = h <= stage.h ? stage.h / 2 : clamp(v.cy, stage.h - h / 2, h / 2);
  return { scale: v.scale, cx, cy };
}

/** 图有没有超出舞台（能不能拖） */
export function canPan(v: View, img: Size, stage: Size): boolean {
  const { w, h } = sizeAt(img, v.scale);
  return w > stage.w + 0.5 || h > stage.h + 0.5;
}

/** 拖动：位置挪 dx、dy，夹到合法的范围 */
export function panBy(v: View, dx: number, dy: number, img: Size, stage: Size): View {
  return clampView({ scale: v.scale, cx: v.cx + dx, cy: v.cy + dy }, img, stage);
}

/** 换一个比例，让舞台里的 at 那一点下面的图像点不动（以 at 为中心缩放）；比例夹在 [min, max] 里，位置再夹到合法的范围 */
export function zoomAt(v: View, scale: number, at: Pt, l: Limits, img: Size, stage: Size): View {
  const s = clamp(scale, l.min, l.max);
  const k = s / v.scale;
  return clampView(
    { scale: s, cx: at.x + (v.cx - at.x) * k, cy: at.y + (v.cy - at.y) * k },
    img,
    stage,
  );
}

/** 滚轮的一格换成比例的倍数：向上滚（deltaY 为负）放大。ctrl 是触控板捏合（Chrome 里带 Ctrl 的滚轮，每格的数小，系数大）。
    deltaMode：0 像素、1 行、2 页，先换成像素；一个事件最多按 ±240 像素算 */
export function wheelFactor(deltaY: number, deltaMode: number, ctrl: boolean): number {
  const px = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? 100 : 1);
  return Math.exp(-clamp(px, -240, 240) * (ctrl ? 0.01 : 0.0018));
}

/** 双击：在适合窗口和原图大小之间切换。此刻（几乎）是适合窗口就去原图大小；已经放大了就回适合窗口。
    小图（适合窗口就是原图大小）没处可去，改放大到原图的 2 倍（不超过最大） */
export function toggleScale(scale: number, l: Limits): number {
  const atFit = scale <= l.fit * 1.02;
  if (!atFit) return l.fit;
  return l.actual > l.fit * 1.02 ? l.actual : Math.min(l.max, l.actual * 2);
}

/** 向目标逼近一步：指数的，dtMs 是这一帧过去的时间，tauMs 是时间常数（越小越快）；离得够近就直接到 */
export function approach(
  cur: number,
  goal: number,
  dtMs: number,
  tauMs: number,
  eps: number,
): number {
  if (Math.abs(goal - cur) <= eps) return goal;
  return cur + (goal - cur) * (1 - Math.exp(-Math.max(0, dtMs) / tauMs));
}

/* 平滑缩放的一帧：目标比例 goal.scale 和锚点 goal.anchor（舞台里的一点，缩放时它下面的图像点不动）。
   位置不是每一帧都夹进合法的范围（图比舞台小时每帧都居中，光标下的点就跟不住）：
   - 路上按「锚点不动」算：从出发的视图 from 起，比例到 s 时图的中心 = 锚点 + (出发的中心 − 锚点) × s / 出发的比例；
   - 终点那一刻要夹进合法的范围，夹出来的偏移（终点夹过的减去没夹的）随比例走过的进度（对数里的，0 到 1）逐步补上，
     所以夹不夹都没有跳变，不需要夹时（光标下的点本来就够得着）路上每一帧锚点都不动；
   anchor 为空是「回到适合窗口」之类不带锚点的：比例、位置各自逼近目标（goal.cx、goal.cy），每一帧夹进合法的范围。
   返回新的视图和有没有走完（走完时正好落在目标上）。比例在对数里逼近，放大缩小一样快 */
export interface ZoomGoal {
  scale: number;
  /** 以舞台里这一点为中心缩放；不给就按 cx、cy 一起逼近 */
  anchor?: Pt;
  /** 有 anchor 时：设这个目标那一刻的视图（路上的位置从它算起）；不给用此刻的视图 */
  from?: View;
  /** 没有 anchor 时的目标位置 */
  cx?: number;
  cy?: number;
}
const EPS_LOG = 0.0005;
const EPS_PX = 0.25;

export function stepZoom(
  v: View,
  goal: ZoomGoal,
  dtMs: number,
  tauMs: number,
  l: Limits,
  img: Size,
  stage: Size,
): { view: View; done: boolean } {
  const target = clamp(goal.scale, l.min, l.max);
  const ln = approach(Math.log(v.scale), Math.log(target), dtMs, tauMs, EPS_LOG);
  const scale = ln === Math.log(target) ? target : Math.exp(ln);
  if (goal.anchor) {
    const a = goal.anchor;
    const f = goal.from ?? v;
    const at = (s: number): View => ({
      scale: s,
      cx: a.x + ((f.cx - a.x) * s) / f.scale,
      cy: a.y + ((f.cy - a.y) * s) / f.scale,
    });
    const span = Math.log(target) - Math.log(f.scale);
    const p = Math.abs(span) < 1e-9 ? 1 : clamp((Math.log(scale) - Math.log(f.scale)) / span, 0, 1);
    const raw = at(scale);
    const end = at(target);
    const fixed = clampView(end, img, stage);
    const view = {
      scale,
      cx: raw.cx + (fixed.cx - end.cx) * p,
      cy: raw.cy + (fixed.cy - end.cy) * p,
    };
    return { view: scale === target ? fixed : view, done: scale === target };
  }
  const gx = goal.cx ?? v.cx;
  const gy = goal.cy ?? v.cy;
  const cx = approach(v.cx, gx, dtMs, tauMs, EPS_PX);
  const cy = approach(v.cy, gy, dtMs, tauMs, EPS_PX);
  const view = clampView({ scale, cx, cy }, img, stage);
  return { view, done: scale === target && cx === gx && cy === gy };
}
