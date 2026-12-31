import { clamp } from '@luoli/ui/util';
import { markLeft } from './bins';
import type { AxisMark, Cut } from './bins';
import { abbrCount } from './format';
import { easeOut } from './motion';
import type { Series } from './series';

/* 图画在画布上：卡片里的样子和整页里的样子是同一套画法，k 是 0（卡片）到 1（整页），展开、收起时逐帧用同一个 k 画（shell/morph.ts 的 registerPlot）。
   横线只有两道（纵轴的一半和顶），换范围、换图时留在原处。这里只画，不读版面；什么时候画、现在走到哪在 chart-view.ts。 */

/** 时间轴的字留的高、上面留的空、纵轴的数留的宽（卡片不写纵轴的数） */
const FOOT = 22;
const HEAD = 8;
export const GUTTER = 46;
/** 数是 0 的那一根画这么高 */
const ZERO_H = 2;
/** 输出那一根至少这么高 */
const MIN_OUT = 2.5;
const RADIUS = 4;
/** 叠着的两段之间的缝 */
const SEAM = 1.5;
/** 指着一根时别的暗到几成 */
const DIMMED = 0.42;

/** 一个从 from 走到 to 的数，t0 是开始的时刻 */
export interface Tween {
  from: number;
  to: number;
  t0: number;
  ms: number;
}
export const valueOf = (w: Tween, now: number) =>
  w.ms > 0 ? w.from + (w.to - w.from) * easeOut((now - w.t0) / w.ms) : w.to;
export const running = (w: Tween, now: number) => now - w.t0 < w.ms;

/** 一种分法的各根，和它们从哪走过来：was 是换数之前各段占纵轴的几成 */
export interface Side {
  s: Series;
  was: readonly (readonly number[])[] | null;
  move: Tween;
}
/** 选过的一种范围和图。换掉的缩下去、淡掉，走完才拿掉 */
export interface Layer {
  key: string;
  /** 卡片里的分法、整页里的分法。整页宽，一根代表的时间可能更短；一样时是同一个 */
  sides: readonly [Side, Side];
  /** 两种分法不一样时，各根切成哪几截：长开时每一截从卡片里的那根走到整页里的那根，不叠着两套。一样时是空的 */
  cuts: readonly Cut[];
  grow: Tween;
  seen: Tween;
}
/** 时间轴上的一个字：card、page 是卡片、整页里写不写它 */
export interface AxisText {
  mark: AxisMark;
  n: number;
  width: number;
  card: boolean;
  page: boolean;
}
export interface Scene {
  layers: readonly Layer[];
  axis: readonly AxisText[];
  /** 有记录以前空着的地方写的字 */
  since: {
    text: string;
    width: number;
    n: number;
    first: number;
    card: boolean;
    page: boolean;
  } | null;
  /** 纵轴的数占的宽 */
  gutter: number;
  /** 指着第几根，没有是 -1 */
  hot: number;
}
export interface Ink {
  bars: readonly [string, string, string];
  hot: string;
  text: string;
  line: string;
}

/** 第 j 段第 i 根占纵轴的几成 */
export function partOf({ s, was, move }: Side, j: number, i: number, now: number): number {
  const to = s.segs[j][i] / s.top;
  if (!was || !running(move, now)) return to;
  const from = was[j][i];
  return from + (to - from) * valueOf(move, now);
}

/** 图里放柱子的地方从哪开始 */
export const plotLeft = (gutter: number, k: number) => gutter * k;

/** 形变最后三成才淡进来的：只有整页才有的东西 */
export const lateOf = (k: number) => clamp((k - 0.7) / 0.3, 0, 1);
/** 只在卡片里写的字先淡完，只在整页里写的再淡进来：两套日子挨得近，叠着看不清 */
const cardText = (k: number) => clamp(1 - (k - 0.1) / 0.25, 0, 1);
const pageText = (k: number) => clamp((k - 0.4) / 0.3, 0, 1);
/** 两种分法之间走到哪了。两头慢慢起、慢慢停，提前到位：最后一段只是长大，看不到还没合拢的缝 */
const splitOf = (k: number) => {
  const s = clamp(k / 0.85, 0, 1);
  return s * s * (3 - 2 * s);
};

type Ctx = CanvasRenderingContext2D;

/** 一根：几段从底往上叠，只有最上面的上端是圆角。round 是左上、右上两个角，不写是整根的 */
function pile(
  c: Ctx,
  x: number,
  w: number,
  base: number,
  hs: readonly number[],
  inks: readonly string[],
  round: readonly [number, number] = [w / 2, w / 2],
) {
  const all = hs.reduce((a, h) => a + h, 0);
  const [lt, rt] = round.map((v) => Math.min(RADIUS, v, all));
  const r = Math.max(lt, rt);
  let top = hs.length - 1;
  while (top > 0 && hs[top] <= 0) top--;
  const seam = (j: number) => (j > 0 && hs[j] > SEAM * 2 ? SEAM : 0);
  /* 最上面那段矮得装不下圆角：整根一起裁 */
  const clip = hs[top] - seam(top) < r;
  if (clip) {
    c.save();
    c.beginPath();
    c.roundRect(x, base - all, w, all, [lt, rt, 0, 0]);
    c.clip();
  }
  let y = base;
  hs.forEach((h, j) => {
    if (h <= 0) return;
    c.fillStyle = inks[j];
    if (j === top && !clip) {
      c.beginPath();
      c.roundRect(x, y - h, w, h - seam(j), [lt, rt, 0, 0]);
      c.fill();
    } else c.fillRect(x, y - h, w, h - seam(j));
    y -= h;
  });
  if (clip) c.restore();
}

interface Area {
  left: number;
  width: number;
  base: number;
  high: number;
  k: number;
  /** 设备像素比；at 是停在一头有多近（1 是停着）：停着时柱子的边对在设备像素上，路上不对，免得各跳各的 */
  dpr: number;
  at: number;
}
/** 各根摆在哪、多宽：thick 是主的那根，thin 是旁边输出的那根，没有时是 0 */
function layout(s: Series, { left, width, k, dpr, at }: Area) {
  const token = s.kind === 'token';
  const pitch = width / s.n;
  const snap = (v: number) => v + (Math.round(v * dpr) / dpr - v) * at;
  const all = token
    ? Math.min(16 + 14 * k, pitch * 0.8)
    : Math.max(1.5, Math.min(15, pitch * 0.62));
  const gap = token ? Math.min(SEAM, all * 0.12) : 0;
  const thin = token ? snap((all - gap) * 0.3) : 0;
  const thick = snap(all - gap - (all - gap) * (token ? 0.3 : 0));
  return { thick, thin, gap, x: (i: number) => snap(left + (i + 0.5) * pitch - all / 2) };
}
function bars(
  c: Ctx,
  side: Side,
  area: Area,
  grow: number,
  alpha: number,
  hot: number,
  ink: Ink,
  now: number,
) {
  const { s } = side;
  const { base, high } = area;
  const token = s.kind === 'token';
  const { thick, thin, gap, x: xOf } = layout(s, area);
  for (let i = s.first; i <= s.now; i++) {
    const x = xOf(i);
    const part = s.segs.map((_, j) => partOf(side, j, i, now) * high * grow);
    if (part.every((h) => h <= 0)) {
      c.globalAlpha = alpha * 0.16;
      c.fillStyle = ink.hot;
      c.fillRect(x, base - ZERO_H, thick + (token ? gap + thin : 0), ZERO_H);
      continue;
    }
    c.globalAlpha = alpha * (hot >= 0 && hot !== i ? DIMMED : 1);
    if (!token) {
      pile(c, x, thick, base, part, [i === s.now || i === hot ? ink.hot : ink.bars[0]]);
      continue;
    }
    pile(c, x, thick, base, part.slice(0, 2), ink.bars);
    if (part[2] > 0)
      pile(c, x + thick + gap, thin, base, [Math.max(MIN_OUT * grow, part[2])], [ink.bars[2]]);
  }
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

/** 两种分法之间：每一截从卡片里的那根走到整页里的那根，位置、宽、高、圆角、颜色一起变。
    只有一头有的那一截（还没到的、有记录以前的），在另一头缩到挨着的那根的边上 */
function split(
  c: Ctx,
  { sides, cuts }: Layer,
  t: number,
  area: Area,
  grow: number,
  alpha: number,
  hot: number,
  ink: Ink,
  now: number,
) {
  const { base, high, dpr } = area;
  const token = sides[0].s.kind === 'token';
  const ends = sides.map((side) => {
    const at = layout(side.s, area);
    const tall = (i: number) => side.s.segs.map((_, j) => partOf(side, j, i, now) * high * grow);
    return (n: number, [u, v]: readonly [number, number], thin: boolean) => {
      const { first, now: last } = side.s;
      const i = Math.max(first, Math.min(last, n));
      if (i !== n) u = v = n < first ? 0 : 1;
      const w = thin ? at.thin : at.thick;
      const x = at.x(i) + (thin ? at.thick + at.gap : 0);
      const part = tall(i);
      const none = part.every((h) => h <= 0);
      return {
        out: i !== n,
        left: x + u * w,
        right: x + v * w,
        /* 数是 0 的那道底线，token 的横跨两根 */
        full: at.x(i) + v * (token ? at.thick + at.gap + at.thin : w),
        hs: thin
          ? [part[2] > 0 ? Math.max(MIN_OUT * grow, part[2]) : 0]
          : token
            ? part.slice(0, 2)
            : part,
        round: [u === 0 ? w / 2 : 0, v === 1 ? w / 2 : 0],
        zero: none ? 1 : 0,
        lit: !token && i === last ? 1 : 0,
      };
    };
  });
  for (const thin of token ? [false, true] : [false]) {
    const list = cuts.flatMap(({ i, j, a, b }) => {
      const [p, q] = [ends[0](i, a, thin), ends[1](j, b, thin)];
      if (p.out && q.out) return [];
      const go = (get: (e: typeof p) => number) => mix(get(p), get(q), t);
      return {
        j,
        left: go((e) => e.left),
        right: go((e) => e.right),
        full: go((e) => e.full),
        hs: p.hs.map((_, n) => go((e) => e.hs[n])),
        round: [go((e) => e.round[0]), go((e) => e.round[1])] as const,
        zero: go((e) => e.zero),
        lit: go((e) => e.lit),
      };
    });
    list.forEach((e, n) => {
      const near = hot < 0 || hot === e.j ? 1 : DIMMED;
      if (!thin && e.zero > 0) {
        c.globalAlpha = alpha * 0.16 * e.zero;
        c.fillStyle = ink.hot;
        c.fillRect(e.left, base - ZERO_H, e.full - e.left, ZERO_H);
      }
      if (e.hs.every((h) => h <= 0)) return;
      /* 刚裂开、快合上的两截之间不到一个像素：多画一点叠过去，不然两边各盖半个像素，会露出一道缝 */
      const gap = list[n + 1] ? (list[n + 1].left - e.right) * dpr : 1;
      const w = e.right - e.left + (0.5 * clamp(1 - gap, 0, 1)) / dpr;
      const lit = hot >= 0 && hot === e.j && !token ? 1 : e.lit;
      const inks = thin ? [ink.bars[2]] : ink.bars;
      if (lit < 1) {
        c.globalAlpha = alpha * near;
        pile(c, e.left, w, base, e.hs, inks, e.round);
      }
      if (lit > 0) {
        c.globalAlpha = alpha * near * lit;
        pile(c, e.left, w, base, e.hs, [ink.hot], e.round);
      }
    });
  }
}

export function paint(
  c: Ctx,
  scene: Scene,
  w: number,
  h: number,
  k: number,
  dpr: number,
  ink: Ink,
  now: number,
) {
  const { layers, axis, since, gutter, hot } = scene;
  const px = (v: number) => Math.round(v * dpr) / dpr;
  const hair = Math.max(1, Math.round(dpr)) / dpr;
  const left = plotLeft(gutter, k);
  const width = w - left;
  const base = px(h - FOOT);
  const high = base - HEAD;
  const late = lateOf(k);
  const cur = layers.at(-1);
  const shown = (t: { card: boolean; page: boolean }) =>
    t.card === t.page ? Number(t.card) : t.page ? pageText(k) : cardText(k);

  c.textBaseline = 'alphabetic';
  const top = cur?.sides[1].s.top;
  for (const f of [0.5, 1]) {
    const y = px(base - high * f);
    c.globalAlpha = 0.055;
    c.fillStyle = ink.line;
    c.fillRect(left, y, width, hair);
    if (!late || top === undefined) continue;
    c.globalAlpha = late;
    c.fillStyle = ink.text;
    c.textAlign = 'right';
    c.fillText(abbrCount(top * f), left - 12, px(y + 4.5));
  }
  c.globalAlpha = 0.12;
  c.fillStyle = ink.line;
  c.fillRect(left, base, width, hair);

  const part = splitOf(k);
  const area: Area = { left, width, base, high, k, dpr, at: Math.abs(2 * k - 1) ** 8 };
  for (const l of layers) {
    const grow = valueOf(l.grow, now);
    const alpha = valueOf(l.seen, now);
    if (alpha <= 0) continue;
    const point = l === cur ? hot : -1;
    if (l.cuts.length && part > 0 && part < 1)
      split(c, l, part, area, grow, alpha, point, ink, now);
    else bars(c, l.sides[part < 1 ? 0 : 1], area, grow, alpha, point, ink, now);
  }

  c.fillStyle = ink.text;
  c.textAlign = 'left';
  for (const t of axis) {
    c.globalAlpha = shown(t);
    if (!c.globalAlpha) continue;
    c.fillText(t.mark.text, left + markLeft(t.mark, t.n, width, t.width), px(h - 3));
  }
  if (since) {
    c.globalAlpha = shown(since);
    if (c.globalAlpha)
      c.fillText(
        since.text,
        left + ((since.first / since.n) * width - since.width) / 2,
        /* 两道横线中间，不让线从字上穿过去 */
        px(base - high / 4 + 4.5),
      );
  }
  c.globalAlpha = 1;
}
