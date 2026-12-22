import { clockLabel, hourTicks, maxUpTo, niceTop } from './chart';
import type { HourTick } from './chart';
import { abbrCount, splitTokens } from './format';
import type { TokenParts } from './format';
import { TICK_SHAPE, TOKEN_CARD_TOP } from './ticks';
import type { Surface } from './ticks';

/* 「token 消耗趋势」（桌面卡片和全屏，今天）：每小时一根，只画到现在这一小时。命中缓存在下、未命中在上叠成一根，输出另起一根细柱紧挨在右边，
   三项同一把刻度。全是纯函数，不碰 DOM；画图的组件是 TokenChart.tsx。 */

/** 服务给的每小时 token 补成 24 项、分成命中缓存、未命中、输出 */
export function tokenHourParts(
  hours: readonly Parameters<typeof splitTokens>[0][] | undefined,
): TokenParts[] {
  return Array.from({ length: 24 }, (_, h) => splitTokens(hours?.[h]));
}

/** 两个地方柱子的画法：width 是叠起来那一根加一半输出柱的宽，outWidth 输出柱宽，stackGap 是叠起来两段之间的缝 */
const BARS = {
  card: { width: 9, outWidth: 3.2, radius: 2.5, stackGap: 1.2, minOut: 2.4 },
  full: { width: 20, outWidth: 7, radius: 4, stackGap: 2, minOut: 3 },
} as const;
/** 两根之间的缝 */
const PAIR_GAP = 1.5;
/** 叠起来的一段至少这么高 */
const MIN_SEG = 1.2;
/** 没有 token 的小时画的那一道 */
export const EMPTY_H = 2;
/** 纵轴数字里一个字符的宽（估计） */
const CHAR_W = 6.3;
/** 钟点离「现在」的白点这么近（横向）就不写 */
const DOT_CLEAR = 19;

export interface TokenBarSize {
  /** 叠起来那一根的宽、输出柱的宽、两根之间的缝；all 是三者之和 */
  main: number;
  out: number;
  gap: number;
  all: number;
}
/** 一格（一小时，跨天的图是几小时、一天……）宽 cell 时两根的宽：两根加缝不超过格宽的 0.8，超过就按比例缩；
    格子宽时最多放大到 maxScale 倍（跨天的图根数少） */
export function tokenBarSize(cell: number, surface: Surface, maxScale = 1): TokenBarSize {
  const s = BARS[surface];
  const main = s.width - s.outWidth / 2;
  const k = Math.min(maxScale, (0.8 * cell) / (main + PAIR_GAP + s.outWidth));
  return {
    main: main * k,
    out: s.outWidth * k,
    gap: PAIR_GAP * Math.min(1, k),
    all: (main + s.outWidth) * k + PAIR_GAP * Math.min(1, k),
  };
}

export interface TokenGeo {
  width: number;
  height: number;
  top: number;
  base: number;
  left: number;
  right: number;
  axisMax: number;
  grid: Array<{ v: number; y: number }>;
  cell: number;
  nowHour: number;
  size: TokenBarSize;
  /** 时间轴的钟点（和白点撞上的那一个不在里面） */
  ticks: HourTick[];
  /** 「现在」这一小时下面的白点 */
  dot: { x: number; y: number; r: number };
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
}

/** 图的全部坐标：纵轴右边的宽度按 parts 的项数分格（今天 24 项）。纵轴的顶看现在为止各项的输入和输出里最大的那个。
    range：跨天的图，时间轴、白点不在这里（ticks 是空的），底线从第 first 根起是实的 */
export function tokenGeometry(
  parts: readonly TokenParts[],
  nowIdx: number,
  width: number,
  height: number,
  surface: Surface,
  range?: { first: number },
): TokenGeo {
  const shape = TICK_SHAPE[surface];
  const axisMax = niceTop(
    maxUpTo(
      parts.map((p) => Math.max(p.hit + p.miss, p.out)),
      nowIdx,
    ),
  );
  const chars = Math.max(...[axisMax, axisMax / 2].map((v) => abbrCount(v).length));
  const l = shape.labelGap + Math.ceil(chars * CHAR_W);
  const t = surface === 'card' ? TOKEN_CARD_TOP : shape.top;
  const base = Math.max(t + 8, height - shape.bottom);
  const cell = Math.max(1, width - l) / parts.length;
  const dot = {
    x: l + cell * (nowIdx + 0.5),
    y: base + (surface === 'full' ? 10 : 8),
    r: surface === 'full' ? 3 : 2.2,
  };
  const edge = l + cell * (nowIdx + 1);
  return {
    width,
    height,
    top: t,
    base,
    left: l,
    right: width,
    axisMax,
    grid: [axisMax / 2, axisMax].map((v) => ({ v, y: base - (v / axisMax) * (base - t) })),
    cell,
    nowHour: nowIdx,
    size: tokenBarSize(cell, surface, range ? (surface === 'full' ? 1.3 : 1.5) : 1),
    /* 24:00 靠右对齐，它的中心往左偏约 15 */
    ticks: range
      ? []
      : hourTicks(shape.hourStep, l, width).filter(
          (k) => Math.abs((k.anchor === 'end' ? width - 15 : k.x) - dot.x) > DOT_CLEAR,
        ),
    dot,
    baseSolid: { from: l + cell * (range?.first ?? 0), to: edge },
    baseFuture: { from: edge, to: width },
  };
}

export interface TokenSegment {
  kind: keyof TokenParts;
  /** 底边离底线多高、这一段多高 */
  from: number;
  h: number;
  /** 上端是不是圆角（一根最上面的那一段） */
  round: boolean;
}
export interface TokenBar {
  main: TokenSegment[];
  out: TokenSegment | null;
  radius: number;
}
/** 一小时的两根：q 是三项各占纵轴顶的比例，span 是纵轴的高，grow 是长出来的程度（0 到 1，连最小高度和缝一起缩放，三段的比例不变） */
export function tokenBar(q: TokenParts, span: number, surface: Surface, grow: number): TokenBar {
  const s = BARS[surface];
  const kinds = (['hit', 'miss'] as const).filter((k) => q[k] > 0);
  let y = 0;
  const main = kinds.map((kind, i): TokenSegment => {
    const h = Math.max(MIN_SEG, q[kind] * span - (i ? s.stackGap : 0));
    const from = y + (i ? s.stackGap : 0);
    y = from + h;
    return { kind, from: from * grow, h: h * grow, round: i === kinds.length - 1 };
  });
  const out: TokenSegment | null =
    q.out > 0
      ? { kind: 'out', from: 0, h: Math.max(s.minOut, q.out * span) * grow, round: true }
      : null;
  return { main, out, radius: s.radius };
}
/** 这一小时两根里高的那根有多高 */
export function tokenBarTop(bar: TokenBar): number {
  const last = bar.main[bar.main.length - 1];
  return Math.max(last ? last.from + last.h : 0, bar.out?.h ?? 0);
}

/** 悬停的字里的一段：三项里某一项的写上分类（颜色由分类定），日子、「输入」、中间的点这些不写 */
export interface TextPart {
  text: string;
  k?: keyof TokenParts;
}
export const plainText = (parts: readonly TextPart[]) => parts.map((p) => p.text).join('');

const DOT: TextPart = { text: ' · ' };
const outPart = (p: TokenParts): TextPart => ({ k: 'out', text: `输出 ${abbrCount(p.out)}` });

/** 三项写成「命中 … · 未命中 … · 输出 …」 */
export const threeParts = (p: TokenParts): TextPart[] => [
  { k: 'hit', text: `命中 ${abbrCount(p.hit)}` },
  DOT,
  { k: 'miss', text: `未命中 ${abbrCount(p.miss)}` },
  DOT,
  outPart(p),
];

/** 今天第 h 个小时的时段，如「13:00–14:00」 */
export const hourSpan = (h: number) => `${clockLabel(h * 60)}–${clockLabel((h + 1) * 60)}`;

/** 悬停一根的小标签的几种写法，从长到短，哪种都写得出时段或日子：一行「时段 · 命中 … · 未命中 … · 输出 …」；
    两行，下面是三项；两行，下面只写输入、输出（输入是两项之和，不算哪一类） */
export const tokenReadouts = (when: string, p: TokenParts): TextPart[][] => [
  [{ text: when }, DOT, ...threeParts(p)],
  [{ text: `${when}\n` }, ...threeParts(p)],
  [{ text: `${when}\n` }, { text: `输入 ${abbrCount(p.hit + p.miss)}` }, DOT, outPart(p)],
];

/** 消耗分布里有数的横条至少这么宽；一段至少这么宽、段和段之间的缝 */
const USE_MIN_BAR = 8;
const USE_MIN_SEG = 2;
const USE_SEG_GAP = 2;
/** 消耗分布的一根横条里各段至少多宽、前面留多少缝，和整根至少多宽（要装得下有数的几段和缝，不然超出的被裁掉）。
    shown 是各段出现的程度（0 到 1，走完是 1；0 是没有这一段）：入场时整根一起从 0 伸长，更新时多出来、没了的那一段连同缝慢慢长出、收掉 */
export function barLayout(shown: readonly number[]) {
  let before = 0;
  const segs = shown.map((q) => {
    const gap = USE_SEG_GAP * q * Math.min(1, before);
    before += q;
    return { basis: USE_MIN_SEG * q, gap };
  });
  const need = segs.reduce((a, s) => a + s.basis + s.gap, 0);
  return { segs, min: Math.max(USE_MIN_BAR * Math.min(1, Math.max(0, ...shown)), need) };
}
