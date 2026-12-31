export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/* 整页外框的矩形（纯函数，morph.ts 用） */

/** 四条边各自吸附到设备像素（dpr 是设备像素比）：宽高取吸附后的右边、下边减左边、上边，不各自凑整，所以相邻两帧的边只会差整数个设备像素 */
export function snapRect(r: Rect, dpr: number): Rect {
  const q = (v: number) => Math.round(v * dpr) / dpr;
  const left = q(r.left);
  const top = q(r.top);
  return { left, top, width: q(r.left + r.width) - left, height: q(r.top + r.height) - top };
}

export interface Point {
  left: number;
  top: number;
}

/** 左上角吸附到设备像素，大小不变；第二个是余下的零头，两个加起来还是原来的位置。
    副本要和真身逐像素对上：真身的字是按总的位置取整的，副本的外层摆在整数个设备像素上、零头留在里面，取整才一样 */
export function seat(r: Rect, dpr: number): [Rect, Point] {
  const { left, top } = snapRect(r, dpr);
  return [
    { ...r, left, top },
    { left: r.left - left, top: r.top - top },
  ];
}

/** 一帧里大家共用的取整：给一个东西这一帧离它那一头多远，返回挪几个整的设备像素。
    from、to 是底下那一层的：该挪多少、取整以后挪了多少。别的只把自己和它差多少取整，差不到半个像素的挪一样多；各取各的，行距会来回跳一个像素 */
export function stepsOf(dpr: number, from: number, to: number): (v: number) => number {
  const seen: [number, number][] = [[from, to]];
  return (v) => {
    const same = seen.find(([w]) => Math.abs(w - v) * dpr < 0.5);
    if (same) return same[1];
    const s = to + Math.round((v - from) * dpr) / dpr;
    seen.push([v, s]);
    return s;
  };
}

/** 竖直方向的一段 */
export interface Span {
  top: number;
  bottom: number;
}

/** 摆在 top、高 h 的一块，露在 see 外面的上下各有多少：滚出列表的字只画露得出来的那一段 */
export function cutOf(top: number, h: number, see: Span): Span {
  const over = (v: number) => Math.min(h, Math.max(0, v));
  return { top: over(see.top - top), bottom: over(top + h - see.bottom) };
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
