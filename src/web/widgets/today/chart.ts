/* 今日概况里每小时回复数的画法：曲线。全是纯函数，不碰 DOM：输入是 24 项的每小时回复数、现在是几点、图的实际大小（CSS 像素），
   输出是画图要用的坐标和路径。画图的组件只管把它们摆出来：桌面卡片里的光带（HourChart.tsx，chartGeometry）、全屏里带刻度的图（DayChart.tsx，dayChartGeometry）。
   两种图都是跟着实际大小画的：1 个单位就是 1 个 CSS 像素，字和线宽不会跟着图拉伸；抹平、取点、曲线的算法是同一份。 */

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

/** 过这几个点连成顺滑的线（Catmull-Rom 转三次贝塞尔，系数 1/6），控制点不低于底线（y 不超过 base）。少于两个点没有线，返回空串。卡片用：点是抹平过的，只是装饰 */
export function curvePath(pts: readonly Pt[], base: number): string {
  if (pts.length < 2) return '';
  const f = (n: number) => String(Math.round(n * 10) / 10);
  const cl = (y: number) => Math.min(base, y);
  let d = `M${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i],
      p1 = pts[i],
      p2 = pts[i + 1],
      p3 = pts[i + 2] ?? p2,
      t = 1 / 6;
    const c1: Pt = { x: p1.x + (p2.x - p0.x) * t, y: cl(p1.y + (p2.y - p0.y) * t) };
    const c2: Pt = { x: p2.x - (p3.x - p1.x) * t, y: cl(p2.y - (p3.y - p1.y) * t) };
    d += `C${f(c1.x)} ${f(c1.y)} ${f(c2.x)} ${f(c2.y)} ${f(p2.x)} ${f(p2.y)}`;
  }
  return d;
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

/* ---------- 桌面卡片：光带 ---------- */
/** 桌面卡片上的小标签：「现在 19 点 · 1」，现在这一小时的回复数。今天一次回复都没有（画不出曲线）时没有 */
export function nowTag(hoursIn: readonly number[], nowIn: number): string | null {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  return maxUpTo(hours, now) > 0 ? `现在 ${now} 点 · ${hours[now]}` : null;
}

export interface ChartGeo {
  width: number;
  height: number;
  /** 曲线最高能到的高度（纵轴的顶）和底线 */
  top: number;
  base: number;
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
  /** 纵轴到今天最多的那一小时的回复数 */
  max: number;
}

/** 卡片上光带的全部坐标。width、height 是图的实际大小（CSS 像素）；top 是曲线最高能到的高度（不写 30），footer 是底线下面留的高度（不写 8） */
export function chartGeometry(
  hoursIn: readonly number[],
  nowIn: number,
  width: number,
  height: number,
  o: { top?: number; footer?: number } = {},
): ChartGeo {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  const top = o.top ?? 30;
  const base = Math.max(top + 8, height - (o.footer ?? 8));
  const x = (h: number) => (h / 23) * width;
  const max = maxUpTo(hours, now);
  const y = (v: number) => base - (max > 0 ? v / max : 0) * (base - top);

  const sm = smoothedUpTo(hours, now);
  const pts: Pt[] = sm.map((v, h) => ({ x: x(h), y: y(v) }));
  const nowPt: Pt = max > 0 ? pts[now] : { x: x(now), y: base };
  const hasLine = max > 0 && pts.length >= 2;
  const line = hasLine ? curvePath(pts, base) : '';
  const area = hasLine ? `${line}L${nowPt.x.toFixed(1)} ${base}L0 ${base}Z` : '';
  return {
    width,
    height,
    top,
    base,
    baseSolid: { from: 0, to: x(now) },
    baseFuture: { from: x(now), to: width },
    hasLine,
    line,
    area,
    now: nowPt,
    pts,
    max,
  };
}

/* ---------- 全屏：带刻度的图 ---------- */
/** 图里四周留的空（CSS 像素）：左边是纵轴的数字，上面放右上角的小标签，下面是钟点的刻度 */
export const DAY_PAD = { l: 36, r: 8, t: 36, b: 26 } as const;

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

export interface DayGeo {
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
): DayGeo {
  const hours = normalizeHours(hoursIn);
  const now = clampHour(nowIn);
  const { l, r, t, b } = DAY_PAD;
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
