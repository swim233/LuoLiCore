import { clamp } from '@luoli/ui/util';
import type { Point, Rect } from './snap';

/* 只有整页才有的东西，展开、收起的途中怎么走。页面在元素上写属性，morph.ts 量好两头以后叫 rideOf，每画一帧叫一次 draw：
   - data-ride：跟着同一个滚动区里挨着的那条飞着的一起挪，不先停在终点等。同一行里就有飞着的，和它一步不差；
     夹在上下两条中间的，离谁近就多跟谁一些（两条走的路不一样长，只跟一条会撞上另一条）；只有一边有的，跟那一边。
     一条飞着的都没有，就不挪，随整块淡入。
     卡片里挨得近、整页里隔得开的（中间展开着内容），途中下面那条会挤上来：从底边把挤不下的一截裁掉，不压字；
   - data-late：走完四分之三才淡进来，收起时先淡掉；到那时还有字要从它上面过（飞着的标题、别的行，或者它自己正从栏头的名字上过），等过完再淡。
     整页里什么都没飞的时候没有要让的，也随整块淡入。
   横着挪的是整个滚动区，各行只挪自己和它差的：行自己往左挪会被滚动区的边切掉。
   开头量一次，途中滚了才重新量；每帧只写样式。挪的都是整数个设备像素，直接用飞着的那一份这一帧挪了多少，不另外取整。
   正在淡出的那份卡片里也认 data-ride，走法不一样的地方看 ride-card.ts */

/** 从 a 一路匀着走到 b 的一块 */
export interface Path {
  a: Rect;
  b: Rect;
}
/** 一条飞着的 */
export interface Lead extends Path {
  /** 在哪个滚动区里 */
  clip: Element | null;
  /** 这一帧离停下来的地方多远，morph.ts 每帧写 */
  off: Point;
}
/** 跟得了的：停在哪、在哪个滚动区里、这一帧离停下来的地方多远。整页里的行跟 Lead，卡片副本里的跟 CardLead */
type Anchor = Pick<Lead, 'b' | 'clip' | 'off'>;
/** 跟谁：从 a 到 b 取 k 成 */
export interface Follow<T> {
  a: T;
  b: T;
  k: number;
}

const mid = (r: Rect) => r.top + r.height / 2;
const holds = (r: Rect, y: number) => y >= r.top && y <= r.top + r.height;
const sameLine = (a: Rect, b: Rect) => holds(a, mid(b)) || holds(b, mid(a));
const apart = (a: Rect, b: Rect) =>
  Math.max(0, a.left - b.left - b.width, b.left - a.left - a.width);

/** 两块最后一次碰着是走到几成。没碰着过是 0；停下来还碰着的等不到它让开，也是 0 */
export function leaveAt(x: Path, y: Path): number {
  /* 四个方向各叠进去多少，都大于 0 才是碰着。每个方向都是匀着变的 */
  const over = (u: Rect, v: Rect) => [
    u.left + u.width - v.left,
    v.left + v.width - u.left,
    u.top + u.height - v.top,
    v.top + v.height - u.top,
  ];
  const ends = over(x.b, y.b);
  let from = 0;
  let to = 1;
  over(x.a, y.a).forEach((s, i) => {
    const e = ends[i];
    if (s <= 0 && e <= 0) to = 0;
    else if (s <= 0) from = Math.max(from, s / (s - e));
    else if (e <= 0) to = Math.min(to, s / (s - e));
  });
  return from < to && to < 1 ? to : 0;
}

/* 只改深浅、颜色的样式，和关键帧自带的几项。两种写法都认：background-color、backgroundColor */
const STILL =
  /^(opacity|visibility|fill|stroke|.*color|background.*|.*shadow|.*filter|outline.*|clip-?path|offset|computedOffset|easing|composite)$/i;
/** 动画改的这几样样式里，有没有会让东西挪地方的 */
export const canMove = (names: readonly string[]) => names.some((n) => !STILL.test(n));

/** 停在 r 的一块跟着谁走 */
export function followOf<T extends { b: Rect }>(r: Rect, leads: readonly T[]): Follow<T> | null {
  /* 一行里飞着好几样的，跟左右离得最近的；一样近（都在这一块里面）的，跟最宽的 */
  const pick = (line: readonly T[]) =>
    line.reduce((x, y) => {
      const d = apart(r, y.b) - apart(r, x.b);
      return d < 0 || (d === 0 && y.b.width > x.b.width) ? y : x;
    });
  const near = (side: readonly T[]) => {
    if (!side.length) return null;
    const far = (t: T) => Math.abs(mid(t.b) - mid(r));
    const first = side.reduce((x, y) => (far(y) < far(x) ? y : x));
    return pick(side.filter((t) => sameLine(t.b, first.b)));
  };
  const own = leads.filter((t) => sameLine(r, t.b));
  if (own.length) {
    const a = pick(own);
    return { a, b: a, k: 0 };
  }
  const up = near(leads.filter((t) => mid(t.b) < mid(r)));
  const down = near(leads.filter((t) => mid(t.b) >= mid(r)));
  if (up && down) {
    const from = mid(up.b);
    return { a: up, b: down, k: (mid(r) - from) / (mid(down.b) - from) };
  }
  const one = up ?? down;
  return one && { a: one, b: one, k: 0 };
}

/* 停下来就叠着这么一点点的，也算在下面；挤不下的不到这么多，不裁 */
const TOUCH = 1;
/** r 停下来时紧挨在它下面的一行：左右错开的不算，没有高度的（收着的）不算 */
export function belowOf<T extends { b: Rect }>(r: Rect, all: readonly T[]): T[] {
  const end = r.top + r.height;
  const under = all.filter(
    ({ b }) => b.height > 0 && b.width > 0 && b.top >= end - TOUCH && apart(r, b) === 0,
  );
  if (!under.length) return [];
  const first = under.reduce((x, y) => (y.b.top < x.b.top ? y : x));
  return under.filter((t) => sameLine(t.b, first.b));
}
/* 走完四分之三才淡进来；再晚也留这么一点路淡，不会一下子蹦出来 */
const LATE_FROM = 0.75;
const LATE_LAST = 0.97;
/* 行高比字高：上下各让掉这么多，挨着的两行才不算碰着 */
const SLACK = 2;

export interface Row<T> {
  el: HTMLElement;
  at: Follow<T>;
  /** 停下来在哪 */
  b: Rect;
  /** 上面那一行让到哪为止 */
  top: number;
  /** 停下来时紧挨在它下面的 */
  below: Row<T>[];
  /** 这一帧离停下来的地方多远，不算底下那一层自己挪的 */
  now: Point;
}
/** 量一个元素（给了 own 就是那一块）停下来在哪 */
export type RectOf = (el: HTMLElement, own?: DOMRect) => Rect;

/** root 里写了 data-ride、有得跟的行，按滚动区分开。只读不写 */
export function rowsOf<T extends Anchor>(root: HTMLElement, leads: readonly T[], rectOf: RectOf) {
  const range = document.createRange();
  /* 里面头一行字（一张图）的上边。字按字号那么高算：行距里是空的，不用让 */
  const headOf = (el: HTMLElement, b: Rect) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (n instanceof Text ? !n.data.trim() : !(n as Element).matches('img,svg')) continue;
      range.selectNode(n);
      const line = range.getClientRects()[0];
      if (!line?.height) continue;
      const r = rectOf(el, line);
      return n instanceof Text
        ? mid(r) - parseFloat(getComputedStyle(n.parentElement!).fontSize) / 2
        : r.top;
    }
    return b.top;
  };
  const areas = new Map<HTMLElement | null, Row<T>[]>();
  for (const el of root.querySelectorAll<HTMLElement>('[data-ride]')) {
    if (el.parentElement?.closest('[data-ride]')) continue; // 外面那一块已经带着它走了
    const clip = el.closest<HTMLElement>('[data-fly-clip]');
    const b = rectOf(el);
    const at = followOf(
      b,
      leads.filter((l) => l.clip === clip),
    );
    if (!at) continue;
    const row = { el, at, b, top: b.top, below: [], now: { left: 0, top: 0 } };
    const rows = areas.get(clip);
    if (rows) rows.push(row);
    else areas.set(clip, [row]);
  }
  for (const rows of areas.values()) {
    for (const r of rows) r.top = headOf(r.el, r.b);
    for (const r of rows) if (r.b.height) r.below = belowOf(r.b, rows);
  }
  return areas;
}
const between = (a: number, b: number, k: number) => a + (b - a) * k;
/** 这一帧跟到哪：layer 是底下那一层自己挪了多远 */
export function nowOf({ a, b, k }: Follow<Anchor>, layer: Point, dpr: number): Point {
  const one = (key: 'left' | 'top') =>
    Math.round(between(a.off[key], b.off[key], k) * dpr) / dpr - layer[key];
  return { left: one('left'), top: one('top') };
}
/** 开头离停下来的地方多远，上下按中线算 */
export function awayOf({ at: { a, b, k } }: { at: Follow<Path> }): Point {
  return {
    left: between(a.a.left - a.b.left, b.a.left - b.b.left, k),
    top: between(mid(a.a) - mid(a.b), mid(b.a) - mid(b.b), k),
  };
}
/** 各行都挪好以后，下面的挤上来了，从底边裁掉多少。裁的边落在整数个设备像素上 */
export function squeezeOf({ b, below, now }: Row<unknown>, dpr: number): string {
  const room = Math.min(...below.map((t) => t.top + t.now.top - now.top));
  const cut = b.top + b.height - Math.floor(room * dpr + 0.01) / dpr;
  return cut > TOUCH ? `inset(-99px -99px ${cut}px)` : '';
}

export interface Ride {
  /** 画一帧：走到几成，底下那一层离停下来的地方多远 */
  draw(p: number, layer: Point, dpr: number): void;
  /** 撤掉写过的样式。keepLate：没淡进来的先别露出来（这一层正要淡掉） */
  clear(keepLate?: boolean): void;
}

export const move = (el: HTMLElement, x: number, y: number) => {
  el.style.translate = `${x}px ${y}px`;
};

/** root 是这份内容，rectOf 量一个元素停下来在哪（和 leads 同一种坐标），held 是藏着的真身；
    layer 是底下那一层开头离停下来的地方多远，others 是内容外面的字（飞着的标题、栏头的名字）。只读不写 */
export function rideOf(
  root: HTMLElement,
  leads: readonly Lead[],
  rectOf: RectOf,
  held: readonly HTMLElement[],
  layer: Point,
  others: readonly Path[],
): Ride | null {
  if (!leads.length) return null;
  const range = document.createRange();
  const areas = rowsOf(root, leads, rectOf);
  /* 晚点出来的一块里各走各的几格：里面有跟着走的，一格一格算；自己在跟着走的里面，照它算；都不是，只跟着滚动区左右挪 */
  const partsOf = (el: HTMLElement): [HTMLElement, Point][] => {
    const rows = areas.get(el.closest<HTMLElement>('[data-fly-clip]')) ?? [];
    const inner = rows.filter((r) => r.el !== el && el.contains(r.el));
    if (inner.length) return inner.map((r) => [r.el, awayOf(r)]);
    const own = rows.find((r) => r.el.contains(el));
    if (own) return [[el, awayOf(own)]];
    const left = rows.length ? Math.min(...rows.map((r) => awayOf(r).left)) : layer.left;
    return [[el, { left, top: layer.top }]];
  };
  const words = [...leads, ...others];
  const lastTouch = ([el, away]: [HTMLElement, Point]) => {
    range.selectNodeContents(el);
    const r = rectOf(el, range.getBoundingClientRect());
    const b = { ...r, top: r.top + SLACK, height: r.height - SLACK * 2 };
    const path = { a: { ...b, left: b.left + away.left, top: b.top + away.top }, b };
    return Math.max(0, ...words.map((o) => leaveAt(o, path)));
  };
  const late = [...root.querySelectorAll<HTMLElement>('[data-late]')]
    .filter((el) => !held.includes(el))
    .map((el) => {
      const from = Math.max(LATE_FROM, ...partsOf(el).map(lastTouch));
      return { el, from: Math.min(LATE_LAST, from) };
    });
  if (!areas.size && !late.length) return null;
  return {
    draw(p, layer, dpr) {
      for (const [clip, rows] of areas) {
        for (const r of rows) r.now = nowOf(r.at, layer, dpr);
        const x = clip ? Math.min(...rows.map((r) => r.now.left)) : 0;
        if (clip) move(clip, x, 0);
        for (const r of rows) {
          move(r.el, r.now.left - x, r.now.top);
          r.el.style.clipPath = squeezeOf(r, dpr);
        }
      }
      for (const { el, from } of late)
        el.style.opacity = String(clamp((p - from) / (1 - from), 0, 1));
    },
    clear(keepLate) {
      for (const [clip, rows] of areas) {
        if (clip) clip.style.translate = '';
        for (const { el } of rows) el.style.translate = el.style.clipPath = '';
      }
      if (!keepLate) for (const { el } of late) el.style.opacity = '';
    },
  };
}
