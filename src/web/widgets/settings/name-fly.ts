import { settled, springStep, SPRING_SOFT } from '@luoli/ui/easing';
import type { Body } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { SLOW } from '../../lib/debug';
import { cutOf, seat, stepsOf } from '../../shell/snap';
import type { Point, Rect, Span } from '../../shell/snap';
import { inkOf, isWord, wordOf } from '../../shell/word';
import type { Word } from '../../shell/word';

/* 点开一项时，名称从那一行飞到标题；退回来时飞回那一行。一行字怎么从一头的样子变成另一头的由 shell/word.ts 画，这里管位置：
   一个数 p 从 0（行）到 1（标题），弹簧推着走，半路上反过来只是换了终点。路上只走整数个设备像素，最后一帧正好画在终点再换回真身。
   两头各有看得见的范围，行滚到标题栏下面的部分裁掉；途中列表滚了就重新量行那一头 */

interface Flight {
  word: Word;
  row: HTMLElement;
  title: HTMLElement;
  /** 字在两头停下来时占的位置（屏幕上的坐标） */
  a: Rect;
  b: Rect;
  cut: string;
}
interface Trip extends Body {
  /** 哪一项。同一项反过来时接着用 */
  key: string;
  goal: 0 | 1;
  main: HTMLElement;
  layer: HTMLElement;
  /** 行所在的滚动区 */
  clip: HTMLElement;
  flights: Flight[];
  see: { a: Span; b: Span };
  scrolled: boolean;
  ended: boolean;
  last: number;
  raf: number;
  onScroll: () => void;
}
let trip: Trip | null = null;

/* 页自己正在横着滑，量到的要减掉滑了多远 */
function slidOf(el: HTMLElement): Point {
  const page = el.closest<HTMLElement>('.set-page');
  if (!page) return { left: 0, top: 0 };
  const m = new DOMMatrixReadOnly(getComputedStyle(page).transform);
  return { left: m.m41, top: m.m42 };
}
function endOf(el: HTMLElement, up: number, height: number): Rect {
  const r = inkOf(el);
  const slid = slidOf(el);
  return { left: r.left - slid.left, top: r.top - slid.top - up, width: r.width, height };
}
const spanOf = (r: DOMRect): Span => ({ top: r.top, bottom: r.bottom });

/* 取整余下的零头写进里面那一层，和真身的字取整得一样；浏览器的版面以 1/64 个设备像素为单位，多给一点点免得掉到下一格 */
function shift(el: HTMLElement, { left, top }: Point, dpr: number) {
  const unit = 64 * dpr;
  const fit = (v: number) => {
    const n = Math.round(v * unit);
    return `${(n + Math.sign(n) * 0.1) / unit}px`;
  };
  el.style.left = fit(left);
  el.style.top = fit(top);
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;

function draw(t: Trip) {
  const dpr = window.devicePixelRatio || 1;
  const base = t.layer.getBoundingClientRect();
  /* 几段字一起取整，间距才不会来回跳 */
  const x = stepsOf(dpr, 0, 0);
  const y = stepsOf(dpr, 0, 0);
  const half = t.p < 0.5 ? 0 : 1;
  /* 行在标题栏下面露着的上沿走得快些：字不在标题栏里多留一截 */
  const quick = Math.min(1, t.p / 0.7);
  const see = {
    top: mix(t.see.a.top, t.see.b.top, quick),
    bottom: mix(t.see.a.bottom, t.see.b.bottom, t.p),
  };
  for (const f of t.flights) {
    const end = half ? f.b : f.a;
    const [at, rest] = seat(end, dpr);
    const left = at.left + x((t.p - half) * (f.b.left - f.a.left));
    const top = at.top + y((t.p - half) * (f.b.top - f.a.top));
    f.word.el.style.transform = `translate3d(${left - base.left}px,${top - base.top}px,0)`;
    shift(f.word.el.firstElementChild as HTMLElement, rest, dpr);
    f.word.paint(t.p, Math.max(0, Math.min(1, t.p)));
    const over = cutOf(top, f.word.height, see);
    const cut = over.top || over.bottom ? `inset(${over.top}px -2px ${over.bottom}px)` : '';
    if (cut !== f.cut) f.word.el.style.clipPath = f.cut = cut;
  }
}

/* 列表滚了：行那一头重新量。被长列表拿掉的停在原处 */
function follow(t: Trip) {
  t.scrolled = false;
  for (const f of t.flights) if (f.row.isConnected) f.a = endOf(f.row, f.word.up[0], f.word.height);
}

function land() {
  const t = trip;
  if (!t) return;
  trip = null;
  cancelAnimationFrame(t.raf);
  t.clip.removeEventListener('scroll', t.onScroll);
  for (const f of t.flights) {
    f.word.el.remove();
    f.row.style.opacity = '';
    f.title.style.opacity = '';
  }
}

function tick(now: number) {
  const t = trip;
  if (!t) return;
  if (t.ended) return land();
  if (t.scrolled) follow(t);
  /* 卡住的一帧最多算 34 毫秒：从停住的地方接着走，不跳过一截 */
  springStep(t, t.goal, Math.min(34, now - t.last) / 1000 / SLOW, SPRING_SOFT);
  t.last = now;
  t.ended = settled(t, t.goal);
  draw(t);
  t.raf = requestAnimationFrame(tick);
}

const wordsIn = (el: Element | null | undefined) => [
  ...(el?.querySelectorAll<HTMLElement>('[data-fly]') ?? []),
];

/** 正在飞的那一项放下（换了分组、关了设置） */
export const dropFly = land;

/**
 * 让 key 这一项的名称飞起来。row 是列表里的那一行，title 是标题；to 是飞去哪一头。
 * 行不在眼前、两边的字对不上时不飞，返回假
 */
export function flyName(
  key: string,
  to: 0 | 1,
  {
    main,
    row,
    title,
  }: { main: HTMLElement; row: Element | null | undefined; title: Element | null },
): boolean {
  if (trip?.key === key && trip.flights.every((f) => f.row.isConnected)) {
    /* 半路反过来：标题可能是新的一份，藏的、最后换回的都是它 */
    const next = wordsIn(title);
    trip.goal = to;
    trip.ended = false;
    trip.flights.forEach((f, i) => {
      if (!next[i] || next[i] === f.title) return;
      f.title = next[i];
      f.title.style.opacity = '0';
    });
    return true;
  }
  land();
  const layer = main.querySelector<HTMLElement>(':scope > .set-fly');
  const head = main.querySelector<HTMLElement>(':scope > .set-head');
  const rows = wordsIn(row);
  const titles = wordsIn(title);
  const clip = rows[0]?.closest<HTMLElement>('[data-fly-clip]');
  if (!motionOn() || !layer || !head || !clip || !rows.length || rows.length !== titles.length)
    return false;
  if (!rows.every((r, i) => isWord(r, titles[i]))) return false;
  const top = head.getBoundingClientRect();
  const see = {
    a: { top: top.bottom, bottom: clip.getBoundingClientRect().bottom },
    b: spanOf(top),
  };
  const at = inkOf(rows[0]);
  const y = at.top - slidOf(rows[0]).top;
  if (!at.width || y + at.height <= see.a.top || y >= see.a.bottom) return false;

  const dpr = window.devicePixelRatio || 1;
  const words = rows.map((r, i) => wordOf(r, titles[i], dpr));
  layer.append(...words.map((w) => w.el));
  for (const w of words) w.read();
  const flights = words.map((word, i): Flight => {
    const { height, up } = word;
    word.el.style.height = `${height}px`;
    return {
      word,
      row: rows[i],
      title: titles[i],
      a: endOf(rows[i], up[0], height),
      b: endOf(titles[i], up[1], height),
      cut: '',
    };
  });
  for (const f of flights) {
    f.word.el.style.width = `${Math.max(f.a.width, f.b.width) + 2}px`;
    f.row.style.opacity = f.title.style.opacity = '0';
  }
  const t: Trip = {
    key,
    goal: to,
    main,
    layer,
    clip,
    flights,
    see,
    p: 1 - to,
    v: 0,
    land: null,
    scrolled: false,
    ended: false,
    last: performance.now(),
    raf: 0,
    onScroll: () => (t.scrolled = true),
  };
  clip.addEventListener('scroll', t.onScroll, { passive: true });
  trip = t;
  draw(t);
  t.raf = requestAnimationFrame((now) => {
    /* 第一帧画起点：点击处理用掉的时间不算飞过的 */
    t.last = now;
    t.raf = requestAnimationFrame(tick);
  });
  return true;
}
