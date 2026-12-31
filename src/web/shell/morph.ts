import { bezierAt, settled, springStep } from '@luoli/ui/easing';
import type { Bezier, Body } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { createStore } from '@luoli/ui/store';
import { clamp } from '@luoli/ui/util';
import { freezeAt, SLOW } from '../lib/debug';
import { asideOf, inkBox } from './aside';
import type { Aside } from './aside';
import { FrameClock, FrameMeter, warmMeter } from './clock';
import { flyOf, frozen, ghostOf, isPlain } from './ghost';
import { bendOf } from './near';
import { canMove, rideOf } from './ride';
import type { Ride } from './ride';
import { CARD_GONE, rideCard } from './ride-card';
import type { CardRide } from './ride-card';
import { cutOf, mixRect, seat, snapRect, stepsOf } from './snap';
import type { Point, Rect, Span } from './snap';
import { avatarOf, inkOf, isPlate, isWord, plateOf, wordOf } from './word';
import type { Morphing } from './word';
import type { PlaceView } from '../widgets/types';

/* 整页从卡片里长出来、再收回去。一个数 p 管全部：0 是那张卡片，1 是整页，弹簧推着它走（库的 easing.ts，一帧走多久看 clock.ts），中途掉头只是换了终点。
   状态（开着哪个、页面上有哪几份内容）在 state/desk.ts，由 state/actions.ts 先把内容挂上再调这里；这里只管画，不碰 React。
   画的东西都在外框 #view 里（shell/ViewLayer.tsx）：底色层（卡片的底，先淡掉）、内容层 .view-in 和整页的头 #view-head（从 40% 处淡入，往上走 18 像素）、
   最上面的 #view-fx：卡片的副本（四分之一处淡完），和两边写着同名 data-fly 的元素。一行字、头像、空的一块底（<i>）一路从一头的样子变成另一头的（word.ts）；
   别的东西大小不变，两边不一样时两份副本叠着换。
   在滚动区（写着 data-fly-clip）里的，途中滚了就重新量两头（follow），滚出去的部分裁掉。
   只有整页才有的行写着 data-ride、data-late，跟着飞的走、晚点淡入（ride.ts）；卡片的副本里写着 data-ride 的行也跟着飞的走（ride-card.ts），
   别处写着 data-late 的先淡掉，收回来最后才淡入。
   写着 data-dodge 的一组斜着下来会蹭到标题的，整组往右绕一点（near.ts 的 bendOf）；组里没飞的照 --dodge 跟着绕。
   两边写着 data-aside 的不跟着走，待在原处给飞着的让路（aside.ts）。
   路上从头到尾都只走整数个设备像素：外框、内容层、飞的、图一起取整（snap.ts 的 stepsOf）。位移里只要带过零头，浏览器就把字画在错开的底片上，
   以后走到整数也不重画，要等停下换掉那一层才清楚。
   停下来那一帧撤掉所有的 transform、will-change 和行内的透明度，外框用 left、top、width、height 摆在设备像素上，文字才清晰（开发模式下 dev/sharp-check.ts 查漏）。
   终点默认盖住中间和右列，它们在后面淡下去、缩小一点点（#desk，写在一帧的最后，量之前先放平，见 level）；注册的部件给了 place 就按它，后面整个面板压暗（#view-dim），不缩也不藏。
   起点看不见的时候（右列正放着会话的资料）没有卡片可长：整页从小一圈的位置淡入。 */

/** 图（画布）：形变时搬进外框里，按飞到的大小逐帧重画。写着 data-plot 的元素上登记，两边同名的才飞 */
export interface Plot {
  canvas: HTMLCanvasElement;
  /** 按这个大小画；k 是 0（卡片里的样子）到 1（整页里的样子） */
  draw(width: number, height: number, k: number): void;
}
const plots = new WeakMap<Element, Plot>();
export function registerPlot(host: HTMLElement, plot: Plot): () => void {
  plots.set(host, plot);
  return () => {
    if (S.plot?.plot === plot) S.plot = null;
    if (plots.get(host) === plot) plots.delete(host);
  };
}

interface Layer {
  el: HTMLElement;
  /** 停下来多大：切到大小不同的整页时，淡出去的那份还是它原来的大小 */
  box: Rect;
  /** 切换时的淡入、淡出：走了多少毫秒，先等多久，淡出的从多亮开始 */
  t: number;
  wait: number;
  from: number;
  leaving: boolean;
}
/** 副本停在一头时的位置（snap.ts 的 seat）：外层在整数个设备像素上，零头写在里面那一层的版面位置里，两个加起来是真正的位置 */
interface End {
  at: Point;
  rest: Point;
}
interface Fly {
  el: HTMLElement;
  /** 真身：卡片里的、整页里的 */
  from: HTMLElement;
  to: HTMLElement;
  /** 两边同名的元素在外框外面的坐标里各在哪；ends 是副本停在那一头时怎么摆，now 是现在照哪一头摆的 */
  a: Rect;
  b: Rect;
  ends: [End, End];
  now: End | null;
  /** 这一份副本自己多高 */
  h: number;
  /** 外层的高：大小会变的是最大时那么高 */
  tall: number;
  /** 两边长得一样时只有一份；不一样时起点的淡出、终点的淡入；morph 是一份逐帧变样子的 */
  as: 'one' | 'from' | 'to' | 'morph';
  morph?: Morphing;
  /** 飞的是一行字：两头各要从字的上边往上多少才是副本的上边。有它时量的是字，不是元素 */
  up?: [number, number];
  /** 两边各自在哪一段里露得出来；整页的头里的不裁，没有 */
  see: { a: Span; b: Span } | null;
  /** 现在写着的 clip-path */
  cut: string;
  /** 往右绕多少，走到 p 时是它的 p(1−p) */
  bend: number;
  /** 这一帧离整页那一头多远（上下按中线算），跟着它走的行用；near 是离卡片那一头多远，twin 是它在卡片的副本里的那一份 */
  off: Point;
  near: Point;
  twin: HTMLElement | null;
}
const ZERO: Rect = { left: 0, top: 0, width: 0, height: 0 };
const UNSET: End = { at: ZERO, rest: ZERO };
/* 栏头里别的名字：最后三成才一起淡进来。飞的标题要从左边几个上面路过，差 14 像素以内到位才露，不叠着两层字。far 是标题一共要往右走多远；lag 是中途换了起点时比该有的暗多少，跟着 gap 收 */
interface Veil {
  el: HTMLElement;
  far: number;
  lag: number;
}
const VEIL_FROM = 0.7;
const VEIL_NEAR = 14;
const VIEW_RADIUS = 24;
/* 内容层和头从这么低的地方升上来 */
const RISE = 18;
const S = {
  id: null as string | null,
  p: 0,
  v: 0,
  land: null as Body['land'],
  goal: 0 as 0 | 1,
  /** 上一帧已经画在终点了 */
  ended: false,
  raf: 0,
  from: ZERO,
  to: ZERO,
  /** 起点、终点的圆角 */
  r0: 0,
  r1: VIEW_RADIUS,
  place: undefined as PlaceView | undefined,
  /** 起点看不见 */
  bare: false,
  /** 外框正在动（只在淡内容时不动） */
  moving: false,
  /** 中途换了起点：换之前画在哪和换之后算出来在哪的差，后面压暗多少、中间退下去多少的差，过了多少毫秒。很快收成 0，不跳 */
  gap: null as (Rect & { dim: number; sunk: number; t: number }) | null,
  src: null as HTMLElement | null,
  layers: [] as Layer[],
  flies: [] as Fly[],
  veils: [] as Veil[],
  ride: null as Ride | null,
  /** 卡片的副本里跟着走的行 */
  rideCard: null as CardRide | null,
  asides: [] as Aside[],
  /** 要绕开标题的几组，各绕多少（Fly 的 bend） */
  dodges: [] as { el: HTMLElement; bend: number }[],
  dpr: 1,
  /** 飞着的字所在的滚动区滚了，下一帧重新量 */
  scrolled: false,
  /** 那些滚动区，和盯着里面长没长高的 */
  clips: [] as HTMLElement[],
  grown: null as ResizeObserver | null,
  /** 飞着的时候藏起来的真身 */
  held: [] as HTMLElement[],
  ghost: null as HTMLElement | null,
  /** 卡片的副本里写着 data-late、又不跟着走的 */
  late: [] as HTMLElement[],
  plot: null as { plot: Plot; home: HTMLElement; a: Rect; b: Rect } | null,
};
const meter = new FrameMeter();
const clock = new FrameClock(meter);

/** 形变开始、停下时通知（rev 每次停下加一） */
export const morphStore = createStore<{ busy: boolean; rev: number }>({ busy: false, rev: 0 });
/** 形变（打开、收回、切换）还在走 */
export const motionBusy = () => S.raf !== 0;

let onRest: (open: boolean) => void = () => {};
/** 停下来以后要做的（拿掉不要的内容等，state/actions.ts） */
export const setOnRest = (fn: (open: boolean) => void) => {
  onRest = fn;
};

const byId = (id: string) => document.getElementById(id);
const px = (n: number) => `${n}px`;
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const sub = (r: DOMRect, base: DOMRect, dx = 0): Rect => ({
  left: r.left - base.left - dx,
  top: r.top - base.top,
  width: r.width,
  height: r.height,
});
/** 从哪长出来：卡片，或者「设置」的钮 */
export const sourceOf = (id: string) =>
  document.querySelector<HTMLElement>(`[data-src="${CSS.escape(id)}"]`);

/* 中间和右列在途中缩小着，要按停下时的样子量：量之前先放平。这一帧的 draw 会再写上，两头都在画出来之前，看不见 */
const level = () => {
  byId('desk')!.style.transform = '';
};

/* 整页摆在哪：部件自己定的，或者中间和右列合起来的那一块。先按窗口的坐标吸附到设备像素，再换成相对 #app 的 */
function targetOf(place: PlaceView | undefined, base: DOMRect) {
  level();
  const own = place?.({ width: base.width, height: base.height });
  const r = own
    ? { left: own.left + base.left, top: own.top + base.top, width: own.width, height: own.height }
    : byId('desk')!.getBoundingClientRect();
  const s = snapRect(r, window.devicePixelRatio || 1);
  return {
    to: { ...s, left: s.left - base.left, top: s.top - base.top },
    radius: own?.radius ?? VIEW_RADIUS,
  };
}
function measureTo(base: DOMRect) {
  S.dpr = window.devicePixelRatio || 1;
  const { to, radius } = targetOf(S.place, base);
  S.to = to;
  S.r1 = radius;
}
/** 整页停下来多大。挂内容之前就要：页面的 useLayoutEffect 里要量自己、滚到该停的地方，那时这里还没轮到写大小 */
export function viewSize(place?: PlaceView) {
  const { width, height } = targetOf(place, byId('app')!.getBoundingClientRect()).to;
  return { width, height };
}
/* 内容层一开始就是最后的大小，外框再怎么变里面都不用重排 */
function size() {
  const head = byId('view-head');
  if (head) head.style.width = px(S.to.width);
  for (const l of S.layers) {
    if (!l.leaving) l.box = S.to;
    l.el.style.width = px(l.box.width);
    l.el.style.height = px(l.box.height);
  }
}

function clean() {
  S.grown?.disconnect();
  S.grown = null;
  S.clips = [];
  S.ride?.clear();
  S.ride = S.rideCard = null;
  for (const a of S.asides) a.clear();
  S.asides = [];
  for (const { el } of S.dodges) el.style.removeProperty('--dodge');
  S.dodges = [];
  for (const f of S.flies) f.el.remove();
  for (const el of S.held) el.style.opacity = '';
  for (const v of S.veils) v.el.style.opacity = '';
  S.flies = [];
  S.veils = [];
  S.held = [];
  S.ghost?.remove();
  S.ghost = null;
  S.late = [];
  if (S.plot) {
    const { plot, home } = S.plot;
    S.plot = null;
    plot.canvas.style.transform = '';
    home.append(plot.canvas);
    if (home.isConnected) plot.draw(home.clientWidth, home.clientHeight, 1);
  }
}

/* 量的时候用的两样：#app 在哪；右列正在左右滑的话滑了多远，减掉以后是它停下来的位置 */
function frame(src: HTMLElement) {
  level();
  const pane = src.closest<HTMLElement>('[data-pane]');
  return {
    base: byId('app')!.getBoundingClientRect(),
    dx: pane ? new DOMMatrixReadOnly(getComputedStyle(pane).transform).m41 : 0,
  };
}
type Frame = ReturnType<typeof frame>;
const inCard = (el: HTMLElement, { base, dx }: Frame, r = el.getBoundingClientRect()) =>
  sub(r, base, dx);
/* 整页里的元素相对它那一层在哪，那一层停下来以后就在外框的左上角 */
function inView(el: HTMLElement, own = el.getBoundingClientRect()): Rect {
  const host = el.closest<HTMLElement>('.view-in, #view-head')!.getBoundingClientRect();
  const r = sub(own, host);
  return { ...r, left: r.left + S.to.left, top: r.top + S.to.top };
}
/* 副本在一头该摆在哪 */
function endAt(f: Pick<Fly, 'from' | 'to' | 'h' | 'up'>, i: 0 | 1, at: Frame): Rect {
  const el = i ? f.to : f.from;
  const own = f.up && inkOf(el);
  const r = i ? inView(el, own) : inCard(el, at, own);
  return f.up ? { ...r, top: r.top - f.up[i], height: f.h } : r;
}
const heightAt = (f: Fly, i: 0 | 1) => (f.morph && !f.up ? (i ? f.b : f.a).height : f.h);
/* 两头量好了，副本照着摆。大小不变的，按中线对齐 */
function setEnds(f: Fly) {
  const end = (r: Rect, height: number): End => {
    const [at, rest] = seat({ ...r, top: r.top + (r.height - height) / 2, height }, S.dpr);
    return { at, rest };
  };
  f.ends = [end(f.a, heightAt(f, 0)), end(f.b, heightAt(f, 1))];
  f.now = null;
}
/* 露得出来的一段：滚动区去掉上下浮着盖住它的（窗格的标题和输入区、栏头），没有滚动区就是整块 o */
function seeOf(el: HTMLElement, o: Rect, rectOf: (clip: HTMLElement) => Rect): Span {
  const clip = el.closest<HTMLElement>('[data-fly-clip]');
  const { top, height } = clip ? rectOf(clip) : o;
  const see = { top, bottom: top + height };
  if (clip?.matches('.ll-pane-sc, [data-under-head]')) {
    const cs = getComputedStyle(clip);
    see.top += parseFloat(cs.getPropertyValue('--ll-pane-ht')) || 0;
    see.bottom -= parseFloat(cs.getPropertyValue('--ll-pane-hb')) || 0;
  }
  return see;
}

/* 被长列表拿掉的行滚回来是新建的一份：按名字认回来。换了就返回真 */
function adopt(f: Fly) {
  const again = (el: HTMLElement, root: HTMLElement | null | undefined) =>
    el.isConnected
      ? el
      : (root?.querySelector<HTMLElement>(`[data-fly="${CSS.escape(el.dataset.fly!)}"]`) ?? el);
  const from = again(f.from, S.src);
  const to = again(f.to, S.layers.find((l) => !l.leaving)?.el);
  if (from === f.from && to === f.to) return false;
  if (to !== f.to) {
    to.style.opacity = '0';
    S.held.push(to);
  }
  f.from = from;
  f.to = to;
  return true;
}

/* 途中真的滚动了：重新量飞着的字两头在哪。滚动事件在这一帧的动画之前到，量到的就是这一帧的；要多排一次版，所以只在滚了的那一帧量 */
function follow() {
  S.scrolled = false;
  if (!S.src) return;
  S.ride?.clear();
  S.rideCard?.clear();
  const at = frame(S.src);
  /* 滚得太远、被长列表拿掉了的：停在刚好看不见的地方 */
  const gone = (r: Rect, see: Span): Rect => ({
    ...r,
    top: r.top + r.height / 2 < (see.top + see.bottom) / 2 ? see.top - r.height : see.bottom,
  });
  for (const f of S.flies) {
    if (!f.see) continue;
    f.a = f.from.isConnected ? endAt(f, 0, at) : gone(f.a, f.see.a);
    f.b = f.to.isConnected ? endAt(f, 1, at) : gone(f.b, f.see.b);
    setEnds(f);
  }
  board(at);
}

/* 正在回复时内容会长高、整块往上推，飞着的要和它一步不差。
   长高：页面自己在这一帧排完版以后把滚动跟到底（ResizeObserver），等滚动事件就晚了一帧，所以也盯着，跟在它后面重画。
   每次形变开始时现建：建得比页面的晚才排在它后面。一盯上就会报一次，那次不算 */
function watch() {
  const of = (el: HTMLElement) => el.closest<HTMLElement>('[data-fly-clip]');
  const clips = new Set(S.flies.flatMap((f) => (f.see ? [of(f.from), of(f.to)] : [])));
  S.clips = [...clips].filter((c) => c !== null);
  let first = true;
  S.grown = new ResizeObserver(() => {
    if (!first && S.raf && S.moving) {
      follow();
      draw();
    }
    first = false;
  });
  for (const c of S.clips) for (const el of c.children) S.grown.observe(el);
}
/* 推着的时候每一帧都在挪，没有滚动事件。只算挪得动飞着的字的：动画在它身上或外面哪一层，改的又不只是深浅、颜色。
   别的不算，不然鼠标停上去变个色也每帧重量；旁边的变高了归上面的 watch */
const pushing = () =>
  S.clips.some((c) =>
    c.getAnimations({ subtree: true }).some((a) => {
      const e = a.effect;
      return (
        e instanceof KeyframeEffect &&
        a.playState === 'running' &&
        a.timeline === document.timeline &&
        e.getComputedTiming().endTime !== Infinity &&
        S.flies.some((f) => f.see && (e.target?.contains(f.from) || e.target?.contains(f.to))) &&
        canMove(
          a instanceof CSSTransition
            ? [a.transitionProperty]
            : e.getKeyframes().flatMap((k) => Object.keys(k)),
        )
      );
    }),
  );

/* 跟着走的行（整页里的、卡片的副本里的）各跟着哪条飞着的走。飞着的两头要先量好 */
function board(here: Frame) {
  const flying = S.flies.filter((f) => f.as !== 'from');
  const leads = flying
    .filter((f) => f.see)
    .map((f) => ({ a: f.a, b: f.b, clip: f.to.closest('[data-fly-clip]'), off: f.off }));
  const layer = { left: S.from.left - S.to.left, top: S.from.top - S.to.top + RISE };
  const names = S.veils.map(({ el }) => {
    const b = inView(el, inkOf(el));
    return { a: { ...b, left: b.left + layer.left, top: b.top + layer.top }, b };
  });
  const others = [...flying.filter((f) => !f.see), ...names];
  const page = S.layers.find((l) => !l.leaving)!.el;
  S.ride = rideOf(page, leads, inView, S.held, layer, others);

  const ghost = S.ghost!;
  const twin = ghost.getBoundingClientRect();
  const card = inCard(S.src!, here);
  const inTwin = (own: DOMRect) => {
    const r = sub(own, twin);
    return { ...r, left: r.left + card.left, top: r.top + card.top };
  };
  const twins = S.flies.flatMap((f) => {
    const clip = f.as !== 'to' && f.from.isConnected && f.twin?.closest('[data-fly-clip]');
    if (!clip) return [];
    const own = f.twin!.getBoundingClientRect();
    const b = inTwin(own);
    const slip = f.from.getBoundingClientRect().top - here.base.top - b.top;
    return { a: f.b, b, clip, off: f.near, slip };
  });
  S.rideCard = rideCard(ghost, twins, (el, own = el.getBoundingClientRect()) => inTwin(own));

  for (const a of S.asides) a.clear();
  const words = flying.map((f) =>
    f.up && f.from.isConnected && f.to.isConnected
      ? { a: inCard(f.from, here, inkBox(f.from)), b: inView(f.to, inkBox(f.to)) }
      : f,
  );
  const out = { left: S.to.left - S.from.left, top: S.to.top - S.from.top };
  S.asides = [
    asideOf(page, 1, (own) => inView(page, own), layer, words),
    asideOf(ghost, 0, inTwin, out, words),
  ].filter((a) => a !== null);
}

function veilsOf({ a, b, to }: Fly): Veil[] {
  const far = b.left - S.to.left - (a.left - S.from.left);
  return [...byId('view-head')!.querySelectorAll<HTMLElement>('[role="tab"]')]
    .filter((el) => el !== to)
    .map((el) => ({ el, far, lag: 0 }));
}

/* 量两头：外框、同名的元素各在哪。只读不写完了再放副本，一次排版 */
function anchor() {
  clean();
  const base = byId('app')!.getBoundingClientRect();
  measureTo(base);
  size();
  const src = S.id ? sourceOf(S.id) : null;
  S.src = src;
  const pane = src?.closest<HTMLElement>('[data-pane]');
  S.bare = !src || !!pane?.hasAttribute('data-off');
  if (!src || S.bare) {
    const { left, top, width: w, height: h } = S.to;
    S.from = { left: left + w * 0.015, top: top + h * 0.015, width: w * 0.97, height: h * 0.97 };
    S.r0 = S.r1;
    return;
  }
  const here = frame(src);
  const at = inCard(src, here);
  const { dpr } = S;
  S.from = snapRect(at, dpr);
  S.r0 = Math.min(parseFloat(getComputedStyle(src).borderTopLeftRadius) || 0, S.from.height / 2);
  const fx = byId('view-fx')!;
  const ghost = () => {
    const g = ghostOf(src, fx, at.width, at.height);
    shiftBy(g, { left: at.left - S.from.left, top: at.top - S.from.top });
    return g;
  };
  if (!src.matches('.card')) {
    S.ghost = ghost();
    return;
  }
  const cur = S.layers.find((l) => !l.leaving)!;
  const pairs: Pick<Fly, 'from' | 'to' | 'a' | 'b' | 'see'>[] = [];
  for (const root of [byId('view-head')!, cur.el])
    for (const to of root.querySelectorAll<HTMLElement>('[data-fly]')) {
      const from = src.querySelector<HTMLElement>(`[data-fly="${CSS.escape(to.dataset.fly!)}"]`);
      if (!from) continue;
      const a = inCard(from, here);
      const b = inView(to);
      const see = {
        a: seeOf(from, S.from, (clip) => inCard(clip, here)),
        b: seeOf(to, S.to, inView),
      };
      if (
        a.width > 0 &&
        a.top >= see.a.top - 1 &&
        a.top + a.height <= see.a.bottom + 1 &&
        b.top < see.b.bottom &&
        b.top + b.height > see.b.top
      )
        pairs.push({ from, to, a, b, see: root === cur.el ? see : null });
    }
  const home = cur.el.querySelector<HTMLElement>('[data-plot]');
  const small =
    home && src.querySelector<HTMLElement>(`[data-plot="${CSS.escape(home.dataset.plot!)}"]`);
  const plot = home && plots.get(home);
  const plotAt =
    home && small && plot
      ? {
          plot,
          home,
          a: snapRect(inCard(small, here), dpr),
          b: snapRect(inView(home), dpr),
        }
      : null;

  const copies: Fly[] = [];
  const words: ReturnType<typeof wordOf>[] = [];
  for (const { from, to, a, b, see } of pairs) {
    const ends: Fly['ends'] = [UNSET, UNSET]; // 副本挂上、量完字以后再定
    const off = { left: 0, top: 0 };
    const near = { left: 0, top: 0 };
    const rest = { now: null, tall: 0, cut: '', bend: 0, off, near, twin: null };
    const both = { from, to, a, b, see, ends, ...rest };
    if (isWord(from, to)) {
      const word = wordOf(from, to, dpr);
      words.push(word);
      copies.push({
        ...both,
        el: word.el,
        h: word.height,
        as: 'morph',
        morph: word,
        up: word.up,
      });
      continue;
    }
    if (from.matches('.ll-avatar') && to.matches('.ll-avatar')) {
      const morph = avatarOf(frozen(from), frozen(to), a.width, b.width);
      copies.push({ ...both, el: morph.el, h: b.height, as: 'morph', morph });
      continue;
    }
    if (isPlate(from, to)) {
      const morph = plateOf(to, a, b);
      copies.push({ ...both, el: morph.el, h: b.height, as: 'morph', morph });
      continue;
    }
    const same =
      from.textContent === to.textContent &&
      Math.abs(a.height - b.height) < 0.5 &&
      getComputedStyle(from).fontSize === getComputedStyle(to).fontSize &&
      (Math.abs(a.width - b.width) < 0.5 || (isPlain(from) && isPlain(to)));
    if (!same)
      copies.push({ ...both, el: flyOf(from, a.width, a.height), h: a.height, as: 'from' });
    copies.push({
      ...both,
      el: flyOf(to, b.width, b.height),
      h: b.height,
      as: same ? 'one' : 'to',
    });
  }
  S.ghost = ghost();
  for (const { from, to } of pairs) {
    const twin = S.ghost.querySelector<HTMLElement>(
      `[data-fly="${CSS.escape(from.dataset.fly!)}"]`,
    );
    if (twin) twin.style.visibility = 'hidden';
    for (const f of copies) if (f.from === from) f.twin = twin;
    /* 不用 visibility：标签条里的名字藏起来时要留得住焦点，Tab 也要走得到 */
    to.style.opacity = '0';
    S.held.push(to);
  }
  S.flies = copies;
  S.scrolled = false;
  /* 内容里的在头的下面飞，滚到头底下时和真身一样被盖住 */
  for (const f of copies) f.el.toggleAttribute('data-low', f.see !== null);
  for (const f of copies) {
    f.tall = f.morph ? Math.max(f.h, f.a.height) : f.h;
    f.el.style.width = px(Math.max(f.a.width, f.b.width) + 2);
    f.el.style.height = px(f.tall);
  }
  fx.append(...copies.map((f) => f.el));
  for (const w of words) w.read();
  for (const f of copies) {
    if (f.up) [f.a, f.b] = [endAt(f, 0, here), endAt(f, 1, here)];
    setEnds(f);
  }
  const title = copies.find((f) => f.up && !f.see);
  if (title) {
    S.veils = veilsOf(title);
    for (const el of cur.el.querySelectorAll<HTMLElement>('[data-dodge]')) {
      const team = copies.filter((f) => el.contains(f.to));
      const words = team.filter((f) => f.up);
      const bend = words.length ? bendOf(title, words) : 0;
      if (!bend) continue;
      for (const f of team) f.bend = bend;
      S.dodges.push({ el, bend });
    }
  }
  board(here);
  /* 没飞成的（被滚动区的边切掉一截、整页里露不出来）留在副本里，别的字会从它上面过：也早点淡掉。跟着走的不会 */
  if (copies.some((f) => f.see))
    S.late = [...S.ghost.querySelectorAll<HTMLElement>('[data-late], [data-fly]')].filter(
      (el) =>
        el.style.visibility !== 'hidden' &&
        !el.parentElement!.closest('[data-late], [data-fly]') &&
        !el.closest('[data-aside]') &&
        !S.rideCard?.has(el),
    );
  watch();
  if (plotAt) {
    S.plot = plotAt;
    fx.append(plotAt.plot.canvas);
  }
}

/* 取整余下的零头写进副本里面那一层的版面位置，和真身的字取整取得一样。
   浏览器的版面以 1/64 个设备像素为单位，多出来的直接舍掉：先凑到最近的一格，再多给一点点，换算时的小数误差才不会让它掉到下一格。
   125% 下基线常常正好在半个设备像素上，差一格就画高一行 */
const shiftBy = (el: HTMLElement, p: Point) => {
  const unit = 64 * S.dpr;
  const fit = (v: number) => {
    const n = Math.round(v * unit);
    return px((n + Math.sign(n) * 0.1) / unit);
  };
  el.style.left = fit(p.left);
  el.style.top = fit(p.top);
};

/* 换起点的差还剩几成：先按指数收，剩两成时换成匀减速（速度接得上），一共 GAP_MS 正好收完，不拖尾巴 */
const GAP_TAU = 60;
const GAP_BRAKE = 1.6;
const GAP_MS = GAP_TAU * (GAP_BRAKE + 2);
const gapNow = () => {
  if (!S.gap) return 0;
  const x = S.gap.t / GAP_TAU;
  if (x < GAP_BRAKE) return Math.exp(-x);
  return Math.exp(-GAP_BRAKE) * Math.max(0, 1 - (x - GAP_BRAKE) / 2) ** 2;
};
const rectNow = (): Rect => {
  const r = mixRect(S.from, S.to, S.p);
  const { left, top, width, height } = S.gap ?? ZERO;
  const k = gapNow();
  return {
    left: r.left + left * k,
    top: r.top + top * k,
    width: Math.max(20, r.width + width * k),
    height: Math.max(20, r.height + height * k),
  };
};

/* 整页后面的样子：盖住的整页让中间和右列退下去（淡到四分之一、缩小一点点），部件自己定了摆法的把整个面板压暗 */
const backNow = () => {
  const q = clamp(S.p, 0, 1);
  const { dim, sunk } = S.gap ?? { dim: 0, sunk: 0 };
  const k = gapNow();
  return {
    dim: clamp((S.place ? q : 0) + dim * k, 0, 1),
    sunk: clamp((S.place ? 0 : q) + sunk * k, 0, 1),
  };
};
const sizeOf = (sunk: number) => 1 - 0.025 * sunk;
/* 往哪缩，和 styles/shell.css 里 .desk 的 transform-origin 是一组数 */
const SINK_AT = [0.5, 0.4];
/** 中间、右列里的一块停下时在窗口的哪里。给途中不归形变画的地方用（shell/toast-place.ts）：它们量完这一帧不会再画，不能放平，只能换算 */
export function restRect(el: Element): DOMRect {
  const r = el.getBoundingClientRect();
  const k = S.moving ? sizeOf(backNow().sunk) : 1;
  if (k === 1) return r;
  const d = byId('desk')!.getBoundingClientRect();
  const x = d.left + d.width * SINK_AT[0];
  const y = d.top + d.height * SINK_AT[1];
  return new DOMRect(x + (r.left - x) / k, y + (r.top - y) / k, r.width / k, r.height / k);
}

/* 切换：旧的先淡出，新的晚一点才淡入，两层只在都很淡的时候碰一下，不叠着两层字。
   半路又换：旧的从此刻的深浅接着淡；它剩几成亮，新的就只等 FADE_WAIT 的几成，中间才不会空一下 */
const FADE_OUT = 100;
const FADE_WAIT = 80;
const FADE_IN = 200;
const FADE_EASE: Bezier = [0, 0, 0.58, 1]; // CSS 的 ease-out
const shown = (l: Layer) =>
  l.leaving
    ? l.from * (1 - clamp(l.t / FADE_OUT, 0, 1))
    : bezierAt(FADE_EASE, clamp((l.t - l.wait) / FADE_IN, 0, 1));
const faded = (l: Layer) => l.t >= (l.leaving ? FADE_OUT : l.wait + FADE_IN);
/* 内容露出来几成：从 40% 处淡入 */
const SEEN_FROM = 0.4;
const SEEN_TO = 0.88;
const seenNow = () => (S.bare ? 1 : clamp((S.p - SEEN_FROM) / (SEEN_TO - SEEN_FROM), 0, 1));
const veilNow = ({ far, lag }: Veil) => {
  const late = clamp((S.p - VEIL_FROM) / (1 - VEIL_FROM), 0, 1);
  const near = clamp(1 - ((1 - S.p) * far) / VEIL_NEAR, 0, 1);
  return clamp(Math.min(late, near) - lag * gapNow(), 0, 1);
};

/* 卡片里写着 data-late 的、没飞成的，飞的字离开（回来）这么一点点以内才看得见：副本整个淡完要到四分之一处，飞的早就从它们上面过了 */
const LATE_CARD = 0.06;

/* 画一帧。只写样式不读版面 */
function draw() {
  const view = byId('view')!;
  const q = clamp(S.p, 0, 1);
  const seen = seenNow();
  if (S.moving) {
    const { dpr } = S;
    const raw = rectNow();
    const r = snapRect(raw, dpr);
    const lift = (1 - S.p) * RISE;
    const rise = Math.round((raw.top + lift) * dpr) / dpr - r.top;
    /* 飞的离哪头近，就从那头的位置挪整数个像素，和底下那一层一起取整：起点那头跟着外框，终点那头跟着内容层 */
    const steps = [
      {
        left: stepsOf(dpr, raw.left - S.from.left, r.left - S.from.left),
        top: stepsOf(dpr, raw.top - S.from.top, r.top - S.from.top),
      },
      {
        left: stepsOf(dpr, raw.left - S.to.left, r.left - S.to.left),
        top: stepsOf(dpr, raw.top + lift - S.to.top, r.top + rise - S.to.top),
      },
    ];
    const half = S.p < 0.5 ? 0 : 1;
    const dodge = (bend: number) => Math.round(bend * q * (1 - q) * dpr) / dpr;
    for (const { el, bend } of S.dodges) el.style.setProperty('--dodge', px(dodge(bend)));
    const s = view.style;
    s.transform = `translate3d(${r.left}px,${r.top}px,0)`;
    s.width = px(r.width);
    s.height = px(r.height);
    s.borderRadius = px(mix(S.r0, S.r1, q));
    s.opacity = S.bare ? String(q) : '';
    const shift = `translate3d(0,${rise}px,0)`;
    const head = byId('view-head')!.style;
    head.opacity = String(seen);
    head.transform = shift;
    for (const v of S.veils) v.el.style.opacity = String(veilNow(v));
    for (const l of S.layers) l.el.style.transform = shift;
    byId('view-tint')!.style.opacity = String(S.bare ? 0 : 1 - clamp(q * 1.5, 0, 1));
    if (S.ghost) S.ghost.style.opacity = String(clamp(1 - q / CARD_GONE, 0, 1));
    for (const el of S.late) el.style.opacity = String(clamp(1 - q / LATE_CARD, 0, 1) ** 2);
    const cross = clamp((q - 0.05) / 0.3, 0, 1);
    for (const f of S.flies) {
      /* 淡出、淡入的两份各照自己那一头摆 */
      const i = f.as === 'from' ? 0 : f.as === 'to' ? 1 : half;
      const [a, b] = f.ends;
      const end = f.ends[i];
      const at = (k: 'left' | 'top') =>
        end.at[k] + steps[i][k]((S.p - i) * (b.at[k] + b.rest[k] - a.at[k] - a.rest[k]));
      const h = mix(heightAt(f, 0), heightAt(f, 1), S.p);
      const left = at('left') + dodge(f.bend);
      const top = at('top');
      f.el.style.transform = `translate3d(${left - r.left}px,${top - r.top}px,0)`;
      if (f.as !== 'from') {
        f.off.left = left - b.at.left;
        f.off.top = top - b.at.top + (h - heightAt(f, 1)) / 2;
      }
      if (f.as !== 'to') {
        f.near.left = left - a.at.left;
        f.near.top = top - a.at.top + (h - heightAt(f, 0)) / 2;
      }
      if (f.see) {
        const { a, b } = f.see;
        const over = cutOf(top, h, {
          top: mix(a.top, b.top, S.p),
          bottom: mix(a.bottom, b.bottom, S.p),
        });
        const cut =
          over.top || over.bottom ? `inset(${over.top}px -2px ${over.bottom + f.tall - h}px)` : '';
        if (cut !== f.cut) f.el.style.clipPath = f.cut = cut;
      }
      f.morph?.paint(S.p, q);
      if (f.now !== end) shiftBy(f.el.firstElementChild as HTMLElement, (f.now = end).rest);
      if (f.as === 'to') f.el.style.opacity = String(cross);
      if (f.as === 'from') f.el.style.opacity = String(1 - cross);
    }
    S.ride?.draw(S.p, { left: r.left - S.to.left, top: r.top + rise - S.to.top }, dpr);
    S.rideCard?.draw(q, { left: r.left - S.from.left, top: r.top - S.from.top }, dpr);
    for (const a of S.asides) a.draw(S.p);
    if (S.plot) {
      const { plot, a, b } = S.plot;
      const at = (k: 'left' | 'top') =>
        (half ? b : a)[k] + steps[half][k]((S.p - half) * (b[k] - a[k]));
      const long = (k: 'width' | 'height') =>
        Math.max(1, Math.round(mix(a[k], b[k], S.p) * dpr)) / dpr;
      plot.canvas.style.transform = `translate3d(${at('left') - r.left}px,${at('top') - r.top}px,0)`;
      plot.draw(long('width'), long('height'), q);
    }
    /* 放在最后：上面画图的那一下，页面会量卡片里的东西在哪 */
    const { dim, sunk } = backNow();
    const desk = byId('desk')!.style;
    desk.opacity = String(1 - 0.75 * sunk);
    desk.transform = sunk ? `scale(${sizeOf(sunk)})` : '';
    byId('view-dim')!.style.opacity = String(dim);
  }
  for (const l of S.layers) l.el.style.opacity = String(seen * shown(l));
}

function tick(now: number) {
  for (const f of S.flies) if (f.see && adopt(f)) S.scrolled = true;
  if (S.scrolled || pushing()) follow();
  const ms = clock.step(now) / SLOW;
  const fz = freezeAt();
  if (fz >= 0 && S.moving) S.p = fz;
  else springStep(S, S.goal, ms / 1000);
  for (const l of S.layers) l.t += ms;
  if (S.gap && (S.gap.t += ms) >= GAP_MS) S.gap = null;
  /* 先正好画在终点一帧再停：直接换回真身会看出来挪了一下 */
  const end = settled(S, S.goal) && !S.gap && S.layers.every(faded) && !(fz >= 0 && S.moving);
  if (end && S.ended) return rest();
  S.ended = end;
  draw();
  S.raf = requestAnimationFrame(tick);
}

function kick() {
  if (!motionOn() || document.hidden) return rest();
  if (S.raf) return;
  clock.start();
  S.raf = requestAnimationFrame(tick);
  morphStore.set((s) => ({ busy: true, rev: s.rev }));
}

/* 停下：直接到终点，撤掉形变用的一切 */
function rest() {
  cancelAnimationFrame(S.raf);
  S.raf = 0;
  S.p = S.goal;
  S.v = 0;
  S.land = null;
  S.ended = false;
  S.gap = null;
  clean();
  const open = S.goal === 1;
  const view = byId('view');
  const desk = byId('desk');
  if (view && open) place(view);
  /* 内容晚一帧才拿掉。不用 display: none：这一帧里还在量高度的（终端的行）会量到 auto */
  if (view && !open) view.style.visibility = 'hidden';
  const dim = byId('view-dim');
  if (dim) dim.style.opacity = open && S.place ? '1' : '0';
  if (desk) {
    desk.style.opacity = desk.style.transform = '';
    desk.removeAttribute('data-moving');
    desk.toggleAttribute('data-away', open && !S.place);
  }
  S.moving = false;
  for (const l of S.layers) if (l.leaving) l.el.style.visibility = 'hidden';
  S.layers = open ? S.layers.filter((l) => !l.leaving) : [];
  if (!open) {
    S.src?.removeAttribute('data-away');
    S.src = null;
    S.id = null;
  }
  morphStore.set((s) => ({ busy: false, rev: s.rev + 1 }));
  onRest(open);
}
/* 整页停稳的样子：版面摆出来的，没有任何合成层的东西 */
function place(view: HTMLElement) {
  view.removeAttribute('data-moving');
  const { left, top, width, height } = S.to;
  Object.assign(view.style, {
    transform: '',
    opacity: '',
    borderRadius: S.r1 === VIEW_RADIUS ? '' : px(S.r1),
    left: px(left),
    top: px(top),
    width: px(width),
    height: px(height),
  });
  byId('view-tint')!.style.opacity = '0';
  for (const el of [byId('view-head')!, ...S.layers.map((l) => l.el)]) {
    el.style.opacity = '';
    el.style.transform = '';
  }
}
/* 外框开始动：从版面的位置换成 transform */
function lift() {
  S.moving = true;
  const view = byId('view')!;
  view.setAttribute('data-moving', '');
  byId('desk')!.setAttribute('data-moving', '');
  view.style.left = view.style.top = '';
  if (S.src?.matches('.card') && !S.bare) S.src.setAttribute('data-away', '');
}

/* t 是淡入从哪开始算：不用淡入的给 Infinity */
function addLayer(key: number, t: number, wait = 0) {
  const el = document.querySelector<HTMLElement>(`.view-in[data-key="${key}"]`)!;
  S.layers.push({ el, box: S.to, t, wait, from: 1, leaving: false });
}

/** 从卡片（或「设置」的钮）长开。内容已经挂在页面上了 */
export function morphOpen(id: string, key: number, place?: PlaceView) {
  Object.assign(S, { id, place, p: 0, v: 0, land: null, goal: 1, gap: null, layers: [] });
  addLayer(key, Infinity);
  anchor();
  lift();
  draw();
  kick();
}
/** 收回去的半路上掉头 */
export function morphReopen() {
  S.goal = 1;
  kick();
}
/** 收回去 */
export function morphClose() {
  S.goal = 0;
  byId('desk')?.removeAttribute('data-away');
  /* 停着（或快到了）才收：卡片可能已经变了，重新量两头 */
  if (!S.raf || !S.moving || S.p > 0.97) {
    if (!S.raf) S.p = 1;
    anchor();
    lift();
    draw();
  }
  kick();
}
/** 换成另一个整页：外框接着走，旧内容先淡出、新内容再淡入，以后收回到新的那张卡片里 */
export function morphSwap(id: string, key: number, place?: PlaceView) {
  const next = place !== S.place;
  /* 停着换、两边摆的地方也一样：外框不动，只换内容 */
  const was = S.moving || next ? rectNow() : null;
  const back = backNow();
  const veiled = new Map(S.veils.map((v) => [v.el, veilNow(v)]));
  /* 没亮起来的先别露出来：这一层正要淡掉 */
  S.ride?.clear(true);
  S.ride = null;
  S.asides = [];
  clean();
  S.src?.removeAttribute('data-away');
  const lit = seenNow() * Math.max(0, ...S.layers.map(shown));
  for (const l of S.layers)
    if (!l.leaving) Object.assign(l, { from: shown(l), t: 0, leaving: true });
  S.place = place;
  S.gap = null;
  addLayer(key, 0, FADE_WAIT * lit);
  S.id = id;
  S.goal = 1;
  if (next) byId('desk')?.removeAttribute('data-away');
  if (was) {
    anchor();
    const at = rectNow();
    const now = backNow();
    S.gap = {
      left: was.left - at.left,
      top: was.top - at.top,
      width: was.width - at.width,
      height: was.height - at.height,
      dim: back.dim - now.dim,
      sunk: back.sunk - now.sunk,
      t: 0,
    };
    /* 要变亮的慢慢亮起来；要让开的当场让开，飞的标题这一帧就在它上面了 */
    for (const v of S.veils) v.lag = Math.max(0, veilNow(v) - (veiled.get(v.el) ?? 1));
    lift();
  } else {
    S.src = sourceOf(id);
    if (S.src?.matches('.card')) S.src.setAttribute('data-away', '');
    size();
  }
  draw();
  kick();
}
/** 开着的整页停下来在窗口的哪里 */
export function viewTarget() {
  const base = byId('app')?.getBoundingClientRect();
  if (!base || !S.id || !S.goal) return null;
  const left = base.left + S.to.left;
  const top = base.top + S.to.top;
  return { left, top, right: left + S.to.width, bottom: top + S.to.height };
}
/** 出错时用：不管走到哪，立刻回到没有整页的样子 */
export function morphReset() {
  S.goal = 0;
  if (S.id) rest();
}

/** 开机时装一次：帧间隔的样本、窗口大小变了重摆、页面藏起来太久直接收尾 */
export function installMorph() {
  warmMeter(meter, (cb) => requestAnimationFrame(cb));
  new ResizeObserver(() => {
    const app = byId('app');
    const view = byId('view');
    if (!S.id || !app || !view || !byId('desk')) return;
    /* 途中：两头都变了，重新量，当场画上，不然新的副本有一格堆在角上 */
    if (S.moving) {
      anchor();
      return draw();
    }
    measureTo(app.getBoundingClientRect());
    size();
    place(view);
  }).observe(document.documentElement);
  document.addEventListener(
    'scroll',
    ({ target }) => {
      const at = target as Node;
      if (S.flies.some((f) => f.see && (at.contains(f.from) || at.contains(f.to))))
        S.scrolled = true;
    },
    { capture: true, passive: true },
  );
  /* 藏着的页面不画帧，形变停在半路；超过 1 秒就直接到终点 */
  let timer: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer);
    if (document.hidden && S.raf) timer = setTimeout(() => S.raf && rest(), 1000);
  });
}
