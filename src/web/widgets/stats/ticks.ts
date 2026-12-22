import { axisGutter, axisTop, clockLabel, hourTicks, maxUpTo } from './chart';
import type { HourTick } from './chart';

/* 「回复趋势」今天那张（桌面卡片和全屏）画成细竖条（刻度）：每一根是一个时段（15、20 或 30 分钟）真的回复数。全是纯函数，不碰 DOM：
   输入是服务给的每 5 分钟的回复数（288 项）、现在几点几分、图的实际大小（CSS 像素），输出是画图要用的坐标、高度和亮度；画图的组件是 ReplyChart.tsx。
   - 全屏固定每小时 3 根（FULL_PER）；卡片每小时几根按图的宽度定（ticksPerHour），2、3、4 里取放得下的最大那个；
   - 高度按回复数（纵轴的顶是各根里最大的数向上取到偶数，至少 2），亮度也按回复数（越大越亮），数是 0 的画一点点出头、最暗；还没到的时段不画；
   - 「现在」那一根白色，落在现在的分钟上；
   - 鼠标移进卡片时（只在卡片有）过去的竖条一根接一根长高（WAVE_*、liftFactor）。 */

/** 5 分钟段补齐到 288 项、取整成非负数（长度不对、有 NaN 时不出错） */
export function normalizeSlots(slots: readonly number[]): number[] {
  return Array.from({ length: 288 }, (_, i) => {
    const v = Math.round(slots[i] ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  });
}

export type PerHour = 2 | 3 | 4;
export type Surface = 'card' | 'full';
/** 全屏固定每 20 分钟一根 */
export const FULL_PER: PerHour = 3;

/** 一根竖条（含它旁边的空）至少这么宽（CSS 像素）：再窄了粗细对不齐设备像素，亮度的差也看不清。
    用户平时 125% 缩放下卡片的行宽约 448，算下来每小时 3 根；100% 下约 560，4 根；最窄的卡片行宽 236，2 根 */
export const MIN_CELL = 5.2;
/** 图左边留的空的估计（纵轴的数字一位数时 14，右边不留）：画竖条的宽是行宽减去它。行宽是量得到的，纵轴的数字多宽要等数据算出来，而数据又要看每小时几根，所以这里用估计的 */
const SIDE_ALLOW = 14;
/** 每小时画几根：行宽（卡片里这一行的宽，CSS 像素）放得下的最大那个（4、3、2 依次试，每一根占的宽不小于 MIN_CELL），都放不下是 2 */
export function ticksPerHour(rowWidth: number): PerHour {
  const inner = rowWidth - SIDE_ALLOW;
  for (const per of [4, 3] as const) if (inner / (24 * per) >= MIN_CELL) return per;
  return 2;
}

/** 5 分钟段合并成每小时 per 根（2 根是 30 分钟一根，3 根是 20 分钟，4 根是 15 分钟），共 24 × per 根 */
export function mergeSlots(slotsIn: readonly number[], per: number): number[] {
  const slots = normalizeSlots(slotsIn);
  const step = 12 / per;
  return Array.from({ length: 24 * per }, (_, j) => {
    let n = 0;
    for (let i = j * step; i < (j + 1) * step; i++) n += slots[i];
    return n;
  });
}

/** 现在落在第几根（整排里的序号，从 0 起）：每根管 60 ÷ per 分钟 */
export function nowTick(hour: number, minute: number, per: number): number {
  const m = 24 * per;
  const j = Math.floor((hour * 60 + minute) / (60 / per));
  return Math.max(0, Math.min(m - 1, Number.isFinite(j) ? j : 0));
}

/** 第 j 根管的时段，如「14:20–14:40」（最后一根的结尾写 24:00） */
export function tickSpan(j: number, per: number): string {
  const len = 60 / per;
  return `${clockLabel(j * len)}–${clockLabel((j + 1) * len)}`;
}
/** 悬停一根时顶上小标签的字：时段和这一根的回复数，如「14:20–14:40 · 3」 */
export const tickReadout = (j: number, per: number, count: number): string =>
  `${tickSpan(j, per)} · ${count}`;

/* ---------- 图的坐标 ---------- */
/** 图里四周留的空（CSS 像素）：左边按纵轴数字的位数留（axisGutter，全屏的数字离纵轴再远 2），右边不留；
    卡片上面 24 放悬停的小标签、再加 14 给悬停时往上长高；下面放钟点 */
const TAG_ROOM = 24;
export const HEADROOM = 14;

/** 两个地方画法不一样的数：上下留的空、纵轴数字和纵轴隔多远、钟点几小时一个、竖条上端的圆角 */
export const TICK_SHAPE = {
  card: { top: TAG_ROOM + HEADROOM, bottom: 22, labelGap: 8, hourStep: 6, radius: 2 },
  full: { top: 36, bottom: 26, labelGap: 10, hourStep: 3, radius: 3 },
} as const;

export interface TickGeo {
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
  /** 时间轴的钟点 */
  ticks: HourTick[];
  /** 一共几根、每根占的宽、「现在」是第几根 */
  m: number;
  cell: number;
  nowIdx: number;
  /** 底线的实线画到「现在」那一根的右边，往后是虚线 */
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
}

/** 图的全部坐标：钟面从 0 点到 24 点铺满纵轴右边的宽度，24 × per 根各占一格，只画到「现在」那一根；
    纵轴的顶是各根里最大的数（只看到「现在」）向上取到偶数，至少 2。width、height 是图的实际大小（CSS 像素）。
    values 是各根的回复数（mergeSlots 的结果） */
export function tickGeometry(
  values: readonly number[],
  nowIdx: number,
  per: number,
  width: number,
  height: number,
  surface: Surface = 'card',
): TickGeo {
  const shape = TICK_SHAPE[surface];
  const axisMax = axisTop(maxUpTo(values, nowIdx));
  const l = axisGutter(axisMax) + shape.labelGap - 8;
  return {
    ...barFrame(24 * per, nowIdx, 0, axisMax, l, width, height, surface),
    ticks: hourTicks(shape.hourStep, l, width),
  };
}

/** 回复图除了时间轴以外的坐标：纵轴右边（从 l 起）的宽分给 m 根，纵轴的顶是 axisMax；底线从第 first 根到「现在」那一根是实的，别处是虚的 */
export function barFrame(
  m: number,
  nowIdx: number,
  first: number,
  axisMax: number,
  l: number,
  width: number,
  height: number,
  surface: Surface,
): Omit<TickGeo, 'ticks'> {
  const shape = TICK_SHAPE[surface];
  const t = shape.top;
  const inner = Math.max(1, width - l);
  const base = Math.max(t + 8, height - shape.bottom);
  const y = (v: number) => base - (v / axisMax) * (base - t);
  const cell = inner / m;
  const from = l + cell * first;
  const edge = l + cell * (nowIdx + 1);
  return {
    width,
    height,
    top: t,
    base,
    left: l,
    right: width,
    axisMax,
    grid: [axisMax / 2, axisMax].map((v) => ({ v, y: y(v) })),
    m,
    cell,
    nowIdx,
    baseSolid: { from, to: edge },
    baseFuture: { from: edge, to: width },
  };
}

/** 鼠标在图里横向第 px 个像素对着哪一根：0 到「现在」那一根，超出的夹进去 */
export function tickAtX(g: TickGeo, px: number): number {
  const j = Math.floor((px - g.left) / g.cell);
  return Math.max(0, Math.min(g.nowIdx, Number.isFinite(j) ? j : 0));
}

/* ---------- 高度 ---------- */
/** 数是 0 的那一根画这么高（CSS 像素），贴着底线「出头」，和还没到的时段（不画）分得开 */
export const ZERO_H = 3;
/** 有回复的那一根至少这么高：一次回复在纵轴很高的图里也比 0 的那一根明显高一截 */
export const TICK_MIN_H = 5;

/** 一根竖条该有的高：数是 0 是 ZERO_H，有回复的按纵轴（顶是 axisMax、整个图的高是 span），至少 TICK_MIN_H */
export function tickHeight(v: number, axisMax: number, span: number): number {
  if (v <= 0) return ZERO_H;
  return Math.max(TICK_MIN_H, Math.min(span, (v / axisMax) * span));
}

/** 入场、更新的过程中一根竖条此刻的高：
    q 是走到的比例（占纵轴的，补间的值，走完是 v ÷ axisMax），pres 是这一根出现了多少（0 到 1，走完是 1）。
    出现时先出头（ZERO_H × pres），数大的再按比例长到该有的高；纵轴的顶变了 q 平滑地换，各根一起缩放 */
export function tickHeightAt(
  v: number,
  axisMax: number,
  span: number,
  q: number,
  pres: number,
): number {
  const full = tickHeight(v, axisMax, span);
  const r = v > 0 ? v / axisMax : 0;
  const s = r > 0 ? q / r : 0;
  return Math.max(0, ZERO_H * pres + (full - ZERO_H) * s);
}

/* ---------- 亮度 ---------- */
/* 亮度是一个 0 到 1 的「亮度档」L，入场、更新时补间的就是它：
   - 还没到的时段不画；过去的时段入场以前是 0（不画），入场时从 0 亮到自己的档；
   - 自己的档（levelOf）：数是 0 是 ZERO_LEVEL（最暗）；有回复的从 FLOOR 起，到最多的那一根是 1，中间按回复数占最多的比例线性走；
   - 档换成看得见的样子（lookOf）：L 从 0 到 PEAK_AT，部件色从暗到满；再往上掺白，到 1 是 WHITE_MAX 的白（接近白，带一点部件色）加一圈部件色的光。 */
export const ZERO_LEVEL = 0.24;
const FLOOR = 0.36;
const PEAK_AT = 0.72;
const WHITE_MAX = 0.82;
const GLOW_MAX = 7;

/** 过去的一根 v 次回复（今天最多的一根 max 次）的亮度档 */
export function levelOf(v: number, max: number): number {
  if (v <= 0 || max <= 0) return ZERO_LEVEL;
  return FLOOR + (1 - FLOOR) * Math.min(1, v / max);
}

export interface TickLook {
  /** 部件色的不透明度 */
  alpha: number;
  /** 掺白的比例 0 到 1 */
  white: number;
  /** 光的半径（像素），0 是没有光 */
  glow: number;
}
export function lookOf(level: number): TickLook {
  const l = Math.max(0, Math.min(1, level));
  const alpha = Math.min(1, l / PEAK_AT);
  const up = Math.max(0, (l - PEAK_AT) / (1 - PEAK_AT));
  return { alpha, white: up * WHITE_MAX, glow: up * up * GLOW_MAX };
}

/** 看得见的颜色：部件色掺上 white 的白 */
export const tickColor = (white: number) =>
  white > 0.005
    ? `color-mix(in srgb, var(--ll-white) ${(white * 100).toFixed(1)}%, var(--ll-lit-hue))`
    : 'var(--ll-lit-hue)';
/** 光的颜色 */
export const GLOW_COLOR = 'color-mix(in srgb, var(--ll-lit-hue) 75%, transparent)';

/** 「现在」那一根的样子：白，带一圈光 */
export const NOW_LOOK: TickLook = { alpha: 1, white: 1, glow: 5 };
export const mixLook = (a: TickLook, b: TickLook, t: number): TickLook => ({
  alpha: a.alpha + (b.alpha - a.alpha) * t,
  white: a.white + (b.white - a.white) * t,
  glow: a.glow + (b.glow - a.glow) * t,
});

/* ---------- 宽度取整到设备像素 ----------
   细竖条的宽取整成整数个设备像素（125% 缩放时 2 个 CSS 像素是 2.5 个设备像素，有的画成 2 个、有的画成 3 个，粗细不一会盖过亮度的差别）：
   宽 2 → 3 个设备像素（2.4 个 CSS 像素），「现在」那根宽 4 → 5 个设备像素（正好 4）；100% 缩放时还是 2 和 4。竖条的横向位置也对到设备像素上。
   d 是设备像素比（window.devicePixelRatio）。 */
/** 把一个 CSS 像素的长度取整成整数个设备像素（至少 1 个） */
export const snapLen = (css: number, d: number) => Math.max(1, Math.round(css * d)) / d;
/** 把一个 CSS 像素的位置取整到设备像素上 */
export const snapPos = (css: number, d: number) => Math.round(css * d) / d;
/** 一根竖条的宽：平时 2 个 CSS 像素（整数个设备像素）；每一格（整排宽 ÷ 根数）窄到装不下一根加一样宽的空时缩窄，最细 1 个设备像素 */
export function thinWidth(cell: number, d: number): number {
  const base = Math.max(1, Math.round(2 * d));
  return Math.max(1, Math.min(base, Math.floor((cell * d) / 1.9))) / d;
}
/** 「现在」那一根的宽：4 个 CSS 像素（整数个设备像素），不比平时的窄 */
export const nowWidth = (cell: number, d: number) => Math.max(thinWidth(cell, d), snapLen(4, d));
/** 全屏的竖条宽：平时 8、「现在」那一根 10；格子窄时按格宽缩（不超过格宽的 0.45，「现在」0.56），同样对齐设备像素 */
export const fullWidth = (cell: number, d: number) => snapLen(Math.min(8, cell * 0.45), d);
export const fullNowWidth = (cell: number, d: number) => snapLen(Math.min(10, cell * 0.56), d);
/** 跨天的图根数少，竖条宽一些：格宽的 0.45，卡片 2.4～12、全屏 4～22；「现在」那一根宽 2，但不超过格宽的 0.7 */
export function rangeWidths(cell: number, d: number, surface: Surface) {
  const [min, max] = surface === 'card' ? [2.4, 12] : [4, 22];
  const bar = Math.min(max, Math.max(cell * 0.45, min));
  return [snapLen(bar, d), snapLen(Math.max(bar, Math.min(cell * 0.7, bar + 2)), d)] as const;
}

/* ---------- 悬停长高 ----------
   鼠标移进卡片（卡片入场，.w-card[data-lit-in]）时过去的竖条一根接一根长高，带一点回弹（照以前任务卡片刻度的悬停）：
   - 整排扫过去的总时长 WAVE_SWEEP_MS（以前 60 格 × 9 毫秒），每根错开 WAVE_SWEEP_MS ÷ 根数，前面整体晚 0.08 秒（styles/stats-anim.css 里写的），每根 0.6 秒，曲线是库的 --ll-lit-ease-out（会冲过头再回来）；移走一起缩回，0.5 秒，不错开；
   - 每一根按同一个倍数（liftFactor）从底线往上长，数越大长得越多；纵轴的横线和数跟着按同一个倍数挪（不错开，0.6 秒、同一条曲线），读起来仍然对得上；底线、横轴的钟点不动；
   - 过去的、有回复的竖条长（含「现在」那一根）；数是 0 的和还没到的不长；
   - 用 CSS 的 transform（竖条是 scaleY、原点在底，横线和数是 translateY）做，不动版面；样式在 styles/stats-anim.css。
     transform 的好处：形变的副本（shell/faceUtil.ts 的 cloneFace）复制时本来就带着正在走的 transform 的当前值，波浪走到一半时副本和真卡片对得上；动画关掉、.no-tr、.is-frozen 的规矩都是现成的。 */
export const WAVE_SWEEP_MS = 540;
/** 最高的那一根最多往上长这么多像素 */
export const LIFT_MAX_PX = 15;
/** 悬停的小标签（顶上、高 21.75）下沿再留 2.25 像素：长高后的竖条的顶不许比这条线更靠上（图上面的 24 像素就是给这个小标签留的） */
export const TAG_CLEAR_Y = TAG_ROOM;
/** 长高后最上面那条横线的 y 不许小于这个数（它的数字在线的上下，再往上会被图的上沿裁掉） */
export const GRID_CLEAR_Y = 6;
/* 卡片的 token 图上面还有一条（窄卡片的图例在那里，下沿在 y ≈ 18；放得下在标题行时空着，留给悬停的小标签），长高后最上面那条横线会贴上去，所以这一张单独多留、单独限一条线；回复图不用 */
/** 卡片 token 图最上面那条横线平时的 y：比回复图多留 8，和图例隔得开 */
export const TOKEN_CARD_TOP = 46;
/** 卡片 token 图长高后最上面那条横线的 y 不许小于这个数（离图例下沿约 18 像素） */
export const TOKEN_GRID_CLEAR_Y = 36;
/** 第 j 根（共 m 根）起长的延迟，毫秒（不含前面整体晚的 0.08 秒） */
export const waveDelay = (j: number, m: number) => (j * WAVE_SWEEP_MS) / m;

/** 悬停时各根（以及横线、数）共用的倍数（竖条的高和横线离底线的距离都乘它）。
    hMax：会长高的竖条里最高的那根平时的高（像素）；base：底线的 y；top：平时最上面那条横线的 y。三个限制取最小：
    ① 最高的那根最多长 LIFT_MAX_PX；② 长高后它的顶不越过 TAG_CLEAR_Y（不碰悬停的小标签）；③ 最上面那条横线长高后不越过 gridClear（默认 GRID_CLEAR_Y：它的数字不被图的上沿裁掉；token 图给 TOKEN_GRID_CLEAR_Y）。
    没有会长高的竖条时是 1（不长）；最高的那根本来就顶到 TAG_CLEAR_Y 时也是 1。 */
export function liftFactor(
  hMax: number,
  base: number,
  top: number,
  gridClear = GRID_CLEAR_Y,
): number {
  if (hMax <= 0 || base <= top) return 1;
  const k = Math.min(
    1 + LIFT_MAX_PX / hMax,
    (base - TAG_CLEAR_Y) / hMax,
    (base - gridClear) / (base - top),
  );
  return Math.max(1, k);
}
