/* 今日概况里每小时回复数的画法：小形态的柱子、大形态的曲线（光带）。全是纯函数，不碰 DOM：输入是 24 项的每小时回复数、现在是几点、图的实际大小（CSS 像素），
   输出是画图要用的坐标、路径、读数标签的位置。画图的组件（HourChart.tsx、Today.tsx 里的柱子）只管把它们摆出来。
   曲线图是跟着实际大小画的：1 个单位就是 1 个 CSS 像素，字和线宽不会跟着图拉伸。 */

export interface Pt {
  x: number;
  y: number;
}

/** 24 项的每小时回复数补齐、取整成非负数（长度不对、有 NaN 时不出错） */
export function normalizeHours(hours: readonly number[]): number[] {
  return Array.from({ length: 24 }, (_, h) => {
    const v = Math.round(hours[h] ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  });
}
/** 现在这一小时收到 0～23 */
export const clampHour = (now: number) =>
  Math.min(23, Math.max(0, Math.floor(Number.isFinite(now) ? now : 0)));

/** 今天最多的那一小时的回复数（只看到现在这一小时；没有回复是 0） */
export function maxUpTo(hours: readonly number[], now: number): number {
  let m = 0;
  for (let h = 0; h <= now; h++) m = Math.max(m, hours[h] ?? 0);
  return m;
}
/** 回复数最多的那一小时（只看到现在；并列时取最晚的；一次回复都没有返回 -1） */
export function peakHour(hours: readonly number[], now: number): number {
  let best = -1,
    m = 0;
  for (let h = 0; h <= now; h++)
    if ((hours[h] ?? 0) > 0 && (hours[h] ?? 0) >= m) {
      m = hours[h] ?? 0;
      best = h;
    }
  return best;
}

/** 1-2-1 抹平一遍：每一项取（左 + 2 × 自己 + 右）/ 4，两头没有邻居时用自己顶上 */
export function smooth121(a: readonly number[]): number[] {
  return a.map((v, i) => {
    const l = i > 0 ? a[i - 1] : v,
      r = i < a.length - 1 ? a[i + 1] : v;
    return (l + 2 * v + r) / 4;
  });
}
/** 画曲线用的数：0 点到现在这一小时，抹平两遍（只用画出来的那几个小时，未来的不参与） */
export function smoothedUpTo(hours: readonly number[], now: number): number[] {
  return smooth121(smooth121(hours.slice(0, now + 1)));
}

/** 过这几个点连成顺滑的线（Catmull-Rom 转三次贝塞尔，系数 1/6），控制点不低于底线（y 不超过 base）。少于两个点没有线，返回空串 */
export function curvePath(pts: readonly Pt[], base: number): string {
  if (pts.length < 2) return '';
  const f = (n: number) => String(Math.round(n * 10) / 10);
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i],
      p1 = pts[i],
      p2 = pts[i + 1],
      p3 = pts[i + 2] ?? p2,
      t = 1 / 6;
    const c1: Pt = { x: p1.x + (p2.x - p0.x) * t, y: Math.min(base, p1.y + (p2.y - p0.y) * t) };
    const c2: Pt = { x: p2.x - (p3.x - p1.x) * t, y: Math.min(base, p2.y - (p3.y - p1.y) * t) };
    d += `C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  return d;
}

/* ---------- 柱子（小形态） ---------- */
export interface Bar {
  hour: number;
  kind: 'past' | 'now' | 'future';
  /** 高度，占柱子区高度的百分比：过去的小时按数目定高（最矮 5%，一次都没有也留这一点），没到的是 7% 的一小截 */
  pct: number;
}
export function bars(hours: readonly number[], now: number): Bar[] {
  const n = clampHour(now);
  const max = Math.max(1, maxUpTo(hours, n));
  return Array.from({ length: 24 }, (_, h) => {
    if (h > n) return { hour: h, kind: 'future', pct: 7 };
    return {
      hour: h,
      kind: h === n ? 'now' : 'past',
      pct: Math.max(5, ((hours[h] ?? 0) / max) * 100),
    };
  });
}

/* ---------- 曲线（大形态） ---------- */
/** 图上的字（刻度的字 10.5px，读数的字 11.5px 加粗）；读数小标签的高、两头的内边距、标签离点的距离 */
export const TICK_FONT = 10.5;
export const READOUT_FONT = 11.5;
export const READOUT_H = 22;
export const READOUT_PAD = 7;
export const READOUT_GAP = 12;
/** 「现在」的读数不居中：小标签的左边在点的左边这么远，往右伸出去（点在最右边，和「最多」的那个错开；demo 的摆法） */
export const READOUT_NUDGE = 4;
/** 标签和标签之间至少留这么宽的空 */
const LABEL_GAP = 4;

/** 一段字大概多宽（像素）：汉字一个字宽，数字 0.58，空格 0.28，间隔号 0.3，别的拉丁字母 0.6。画图的组件量得到真实的字宽时传 measure 进去，这个只是量不到时的估计（偏宽一点，宁可标签里多留白） */
export function estimateTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) {
    if (/[0-9]/.test(ch)) em += 0.58;
    else if (ch === ' ') em += 0.28;
    else if (ch === '·') em += 0.3;
    else if (/[⺀-鿿＀-￯]/.test(ch)) em += 1;
    else em += 0.6;
  }
  return em * fontSize;
}

export interface Readout {
  kind: 'now' | 'peak';
  text: string;
  /** 小标签的矩形（左上角和大小）和字的位置（水平居中） */
  x: number;
  y: number;
  w: number;
  h: number;
  tx: number;
  ty: number;
}
export interface Tick {
  hour: number;
  label: string;
  x: number;
  anchor: 'start' | 'middle' | 'end';
}
export interface ChartGeo {
  width: number;
  height: number;
  /** 曲线最高能到的高度（纵轴的顶，读数的小标签在它上面）和底线 */
  top: number;
  base: number;
  /** 横线：两道虚线的 y */
  grid: number[];
  /** 底线：实的画到现在，往后虚的（现在是 23 点时没有虚的那一段，to 等于 from） */
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
  /** 有没有线（至少两个小时、今天有回复才有）；line 是线的路径，area 是线下面的面（封到底线） */
  hasLine: boolean;
  line: string;
  area: string;
  /** 「现在」那一点 */
  now: Pt;
  /** 线上各小时的点（0 点到现在） */
  pts: Pt[];
  ticks: Tick[];
  /** 读数：现在这一小时、最多的那一小时。一次回复都没有时没有；两个是同一个小时只有「现在」 */
  readouts: Readout[];
  /** 纵轴到今天最多的那一小时的回复数 */
  max: number;
}

const TICKS: Array<[number, string, Tick['anchor']]> = [
  [0, '0 点', 'start'],
  [6, '6', 'middle'],
  [12, '12', 'middle'],
  [18, '18', 'middle'],
  [23, '24', 'end'],
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w + LABEL_GAP &&
  b.x < a.x + a.w + LABEL_GAP &&
  a.y < b.y + b.h + LABEL_GAP &&
  b.y < a.y + a.h + LABEL_GAP;

/** 放读数的小标签：先放第一个（在它的点上面，居中或照 align 的 start 从点往右排，左右不伸出图外；上面放不下就放点的下面），第二个和第一个压着时依次试：叠在第一个上面、挪到第一个的左边、右边、放在自己的点下面；都不行就留在原处。
    返回的矩形都在 [0, width] × [0, base] 以内 */
export function placeReadouts(
  items: Array<{ pt: Pt; w: number; align?: 'center' | 'start' }>,
  width: number,
  base: number,
  h = READOUT_H,
): Rect[] {
  const placed: Rect[] = [];
  const inside = (r: Rect) => r.x >= 0 && r.x + r.w <= width && r.y >= 0 && r.y + r.h <= base;
  const clampX = (x: number, w: number) => Math.max(0, Math.min(width - w, x));
  for (const { pt, w, align } of items) {
    const x = clampX(align === 'start' ? pt.x - READOUT_NUDGE : pt.x - w / 2, w);
    const above: Rect = { x, y: pt.y - READOUT_GAP - h, w, h };
    const below: Rect = { x, y: pt.y + READOUT_GAP, w, h };
    const a = placed[0];
    // 第二个：先试点的上面，再叠在第一个上面，再挪到第一个的左边、右边（还在上面那一排），实在不行才放点的下面（那里常压着线）
    const cands: Rect[] = a
      ? [
          above,
          { x, y: Math.min(a.y, above.y) - LABEL_GAP - h, w, h },
          { x: clampX(a.x - LABEL_GAP - w, w), y: above.y, w, h },
          { x: clampX(a.x + a.w + LABEL_GAP, w), y: above.y, w, h },
          below,
        ]
      : [above, below];
    const ok = cands.find((r) => inside(r) && placed.every((p) => !overlaps(r, p)));
    placed.push(ok ?? { ...above, y: Math.max(0, above.y) });
  }
  return placed;
}

/** 曲线图的全部坐标。width、height 是图的实际大小（CSS 像素）；measure 量一段字的宽度（默认估计） */
export function chartGeometry(
  hoursIn: readonly number[],
  nowIn: number,
  width: number,
  height: number,
  measure: (text: string, fontSize: number) => number = estimateTextWidth,
): ChartGeo {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  // 图的下面留 40：底线下面是刻度的字（离底线 20），再往下留一点空，和 demo 一样
  const top = Math.min(36, Math.max(8, height * 0.175));
  const base = Math.max(top + 8, height - 40);
  const x = (h: number) => (h / 23) * width;
  const max = maxUpTo(hours, now);
  const y = (v: number) => base - (max > 0 ? v / max : 0) * (base - top);

  const sm = smoothedUpTo(hours, now);
  const pts: Pt[] = sm.map((v, h) => ({ x: x(h), y: y(v) }));
  const nowPt: Pt = max > 0 ? pts[now] : { x: x(now), y: base };
  const hasLine = max > 0 && pts.length >= 2;
  const line = hasLine ? curvePath(pts, base) : '';
  const area = hasLine ? `${line}L${nowPt.x.toFixed(1)} ${base}L0 ${base}Z` : '';

  const readouts: Readout[] = [];
  if (max > 0) {
    const peak = peakHour(hours, now);
    const specs: Array<{ kind: Readout['kind']; hour: number; text: string }> = [
      { kind: 'now', hour: now, text: `${now} 点 · ${hours[now]}` },
    ];
    if (peak !== now)
      specs.push({ kind: 'peak', hour: peak, text: `最多 ${peak} 点 · ${hours[peak]}` });
    // 先放「现在」：它在最右边，位置最挤
    const items = specs.map((s) => ({
      pt: pts[s.hour],
      w: measure(s.text, READOUT_FONT) + 2 * READOUT_PAD,
      align: s.kind === 'now' ? ('start' as const) : ('center' as const),
    }));
    const rects = placeReadouts(items, width, base);
    specs.forEach((s, i) => {
      const r = rects[i];
      readouts.push({
        kind: s.kind,
        text: s.text,
        ...r,
        tx: r.x + r.w / 2,
        ty: r.y + r.h / 2 + READOUT_FONT * 0.35,
      });
    });
  }

  return {
    width,
    height,
    top,
    base,
    grid: [top, (top + base) / 2],
    baseSolid: { from: 0, to: x(now) },
    baseFuture: { from: x(now), to: width },
    hasLine,
    line,
    area,
    now: nowPt,
    pts,
    ticks: TICKS.map(([hour, label, anchor]) => ({ hour, label, anchor, x: x(hour) })),
    readouts,
    max,
  };
}
