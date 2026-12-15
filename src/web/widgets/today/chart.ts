/* 今日概况里每小时回复数的画法。全是纯函数，不碰 DOM：输入是 24 项的每小时回复数、现在是几点、图的实际大小（CSS 像素），
   输出是画图要用的坐标和路径。画图的组件只管把它们摆出来：全屏里带刻度的曲线图（DayChart.tsx，dayChartGeometry）和桌面卡片里的柱子图（CardChart.tsx，同一套刻度加 hourBars）。
   两种图都是跟着实际大小画的：1 个单位就是 1 个 CSS 像素，字和线宽不会跟着图拉伸；点就是每一小时真的回复数，不抹平。 */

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

/** 过这几个点连成顺滑的线，保形：每一段的曲线都夹在两端的点之间，不冲高、不冲低，最高点和最低点就是数据里的点（全屏的图用，点就是真的回复数）。
    每一点的斜率取两边斜率的调和平均（任何一边是平的，或两边一升一降时取 0），两头用单边的三点公式再限幅（Fritsch–Carlson 的保形法）。点的横坐标须递增。少于两个点没有线，返回空串 */
export function monotonePath(pts: readonly Pt[]): string {
  const n = pts.length;
  if (n < 2) return '';
  const f = (v: number) => String(Math.round(v * 10) / 10);
  const dx = pts.slice(1).map((p, i) => p.x - pts[i].x);
  const dy = pts.slice(1).map((p, i) => p.y - pts[i].y);
  const sl = dy.map((v, i) => v / dx[i]);
  const m: number[] = new Array(n);
  if (n === 2) {
    m[0] = m[1] = sl[0];
  } else {
    for (let i = 1; i < n - 1; i++) {
      if (sl[i - 1] * sl[i] <= 0) m[i] = 0;
      else {
        const w1 = 2 * dx[i] + dx[i - 1],
          w2 = dx[i] + 2 * dx[i - 1];
        m[i] = (w1 + w2) / (w1 / sl[i - 1] + w2 / sl[i]);
      }
    }
    const end = (h0: number, h1: number, d0: number, d1: number) => {
      const e = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
      if (e * d0 <= 0) return 0;
      if (d0 * d1 <= 0 && Math.abs(e) > 3 * Math.abs(d0)) return 3 * d0;
      return e;
    };
    m[0] = end(dx[0], dx[1], sl[0], sl[1]);
    m[n - 1] = end(dx[n - 2], dx[n - 3], sl[n - 2], sl[n - 3]);
  }
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d +=
      `C${f(pts[i].x + h)} ${f(pts[i].y + m[i] * h)}` +
      ` ${f(pts[i + 1].x - h)} ${f(pts[i + 1].y - m[i + 1] * h)}` +
      ` ${f(pts[i + 1].x)} ${f(pts[i + 1].y)}`;
  }
  return d;
}

/* ---------- 桌面卡片 ---------- */
/** 桌面卡片上的小标签：「现在 19 点 · 1」，现在这一小时的回复数。今天一次回复都没有时没有 */
export function nowTag(hoursIn: readonly number[], nowIn: number): string | null {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  return maxUpTo(hours, now) > 0 ? `现在 ${now} 点 · ${hours[now]}` : null;
}

/* ---------- 全屏：带刻度的图 ---------- */
/** 图里四周留的空（CSS 像素）：左边是纵轴的数字，上面放右上角的小标签，下面是钟点的刻度 */
export interface DayPad {
  l: number;
  r: number;
  t: number;
  b: number;
}
export const DAY_PAD: DayPad = { l: 36, r: 8, t: 36, b: 26 };

/** 纵轴的数字右对齐在纵轴左边 8 的地方，最宽的那个数（纵轴的顶）的左边缘正好落在图的左边，所以左边留的空随位数变：位数 × 数字宽加 8（11 的字，一位数字宽 6.11，四舍五入取整）。
    桌面卡片用：字对在卡片的 20 的线上，不像全屏里固定留 36 */
export const axisGutter = (axisMax: number) =>
  Math.round(String(Math.max(0, Math.round(axisMax))).length * 6.11) + 8;

/** 纵轴的顶：今天最多的那一小时的回复数向上取到偶数（至少 2），纵轴标 0、一半、顶，三个都是整数 */
export const axisTop = (max: number) => Math.max(2, Math.ceil(max / 2) * 2);

/** 虚线的 stroke-dasharray：线长 len，短划 dash、空 gap 按这个比例排，把空的宽度调一调，让两头正好都是短划（放不下两段时画实线） */
export function dashFit(len: number, dash: number, gap: number): string {
  const n = Math.round((len + gap) / (dash + gap));
  if (n < 2) return 'none';
  const g = (len - n * dash) / (n - 1);
  return `${dash} ${Math.max(0, +g.toFixed(4))}`;
}

/** 全屏图上的小标签：「现在 19 点 · 1」，最多的那一小时「最多 17 点 · 6」（和现在是同一小时时只出「现在」）；今天一次回复都没有时没有 */
export function readoutTags(
  hoursIn: readonly number[],
  nowIn: number,
): Array<{ kind: 'now' | 'peak'; text: string }> {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  if (maxUpTo(hours, now) <= 0) return [];
  const out: Array<{ kind: 'now' | 'peak'; text: string }> = [
    { kind: 'now', text: `现在 ${now} 点 · ${hours[now]}` },
  ];
  const peak = peakHour(hours, now);
  if (peak !== now) out.push({ kind: 'peak', text: `最多 ${peak} 点 · ${hours[peak]}` });
  return out;
}

interface DayGeo {
  width: number;
  height: number;
  /** 纵轴的顶和底线的 y，横向画线的范围 */
  top: number;
  base: number;
  left: number;
  right: number;
  /** 纵轴的顶（回复数） */
  axisMax: number;
  /** 横着的两道虚线（一半、顶）和纵轴上的数字：y、数；0 在底线上 */
  grid: Array<{ v: number; y: number }>;
  /** 钟点的刻度：0、6、12、18、24，x 是钟面整点的位置 */
  ticks: Array<{ hour: number; x: number }>;
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
  hasLine: boolean;
  line: string;
  area: string;
  /** 「现在」那一点 */
  now: Pt;
  /** 线上各小时的点（0 点到现在），每一点在这一小时的正中 */
  pts: Pt[];
}

/** 全屏图的全部坐标（设计稿的画法）：钟面从 0 点到 24 点铺满左右留空之内的宽度，每一小时的点在这一小时的正中；
    点就是每一小时真的回复数（不抹平，带纵轴要准），点之间用保形的曲线连；只画到现在；纵轴的顶向上取到偶数。width、height 是图的实际大小（CSS 像素） */
export function dayChartGeometry(
  hoursIn: readonly number[],
  nowIn: number,
  width: number,
  height: number,
  pad: DayPad = DAY_PAD,
): DayGeo {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  const { l, r, t, b } = pad;
  const inner = Math.max(1, width - l - r);
  const x = (h: number) => l + inner * (h / 24);
  const base = Math.max(t + 8, height - b);
  const max = maxUpTo(hours, now);
  const axisMax = axisTop(max);
  const y = (v: number) => base - (v / axisMax) * (base - t);

  const pts: Pt[] = hours.slice(0, now + 1).map((v, h) => ({ x: x(h + 0.5), y: y(v) }));
  const hasLine = max > 0 && pts.length >= 2;
  const nowPt: Pt = max > 0 ? pts[now] : { x: x(now + 0.5), y: base };
  const line = hasLine ? monotonePath(pts) : '';
  const area = hasLine
    ? `${line}L${nowPt.x.toFixed(1)} ${base}L${pts[0].x.toFixed(1)} ${base}Z`
    : '';
  return {
    width,
    height,
    top: t,
    base,
    left: l,
    right: width - r,
    axisMax,
    grid: [axisMax / 2, axisMax].map((v) => ({ v, y: y(v) })),
    ticks: [0, 6, 12, 18, 24].map((hour) => ({ hour, x: x(hour) })),
    baseSolid: { from: l, to: nowPt.x },
    baseFuture: { from: nowPt.x, to: width - r },
    hasLine,
    line,
    area,
    now: nowPt,
    pts,
  };
}

/** 鼠标在图里横向第 px 个像素对着哪一小时：0 到现在这一小时，超出的夹进去 */
export function hourAtX(g: DayGeo, px: number, nowIn: number): number {
  const inner = Math.max(1, g.right - g.left);
  const h = Math.floor(((px - g.left) / inner) * 24);
  return Math.max(0, Math.min(clampHour(nowIn), h));
}

/* ---------- 桌面卡片：柱子 ---------- */
/** 柱子占一小时那一格宽的比例，余下的是柱子之间的空 */
export const BAR_FILL = 0.66;
/** 有回复的小时，柱子至少这么高（CSS 像素），不然 1 次回复在纵轴 50 次的图里看不见 */
export const BAR_MIN = 2;
/** 柱子顶上两个角的圆角半径（CSS 像素） */
const BAR_R = 2;

export interface Bar {
  hour: number;
  v: number;
  /** 柱子的左边和宽、顶的 y、高（CSS 像素） */
  x: number;
  w: number;
  y: number;
  h: number;
  /** 顶上两个角带圆角、底边落在底线上的轮廓 */
  d: string;
}

/** 24 根柱子里的前 now + 1 根（每小时一根，只画到现在这一小时）：每根在自己那一格（钟面的一小时，和曲线的点同一个位置）的正中，高度是这一小时真的回复数
    按纵轴算（顶是 g.axisMax）；一次回复也没有的小时没有柱子；底线的实线画到现在这一格的右边，往后是虚线 */
export function hourBars(
  g: DayGeo,
  hoursIn: readonly number[],
  nowIn: number,
): {
  slot: number;
  bars: Bar[];
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
} {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  const slot = Math.max(1, g.right - g.left) / 24;
  const w = Math.max(2, +(slot * BAR_FILL).toFixed(2));
  const span = g.base - g.top;
  const bars: Bar[] = [];
  for (let hour = 0; hour <= now; hour++) {
    const v = hours[hour];
    if (v <= 0) continue;
    const x = g.left + slot * hour + (slot - w) / 2;
    const h = Math.max(BAR_MIN, (v / g.axisMax) * span);
    const y = g.base - h;
    const r = Math.min(BAR_R, w / 2, h);
    const f = (n: number) => +n.toFixed(2);
    const d =
      `M${f(x)} ${f(g.base)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}` +
      `H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(g.base)}Z`;
    bars.push({ hour, v, x, w, y, h, d });
  }
  const edge = g.left + slot * (now + 1);
  return {
    slot,
    bars,
    baseSolid: { from: g.left, to: edge },
    baseFuture: { from: edge, to: g.right },
  };
}
