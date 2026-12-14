import { cssRGB } from '@luoli/ui/util';
import { faces } from './faces';
import type { FrameSpec, Halo, Rect } from './morph';
import { CLONE_ID, refsOf, renameRefs } from './clone-ids';

/* 部件在桌面上的卡片：.w 是外层（位置），.w-card 是里面的光面。没有卡片的部件（此刻、设置）是 null */
export interface Face {
  id: string;
  el: HTMLElement;
  inner: HTMLElement;
}
export function deskFace(id: string): Face | null {
  const f = faces(id);
  return f.wrap?.isConnected && f.card ? { id, el: f.wrap, inner: f.card } : null;
}
export const rectOf = (r: DOMRect | Rect): Rect => ({
  left: r.left,
  top: r.top,
  width: r.width,
  height: r.height,
});

function rgbaOf(str: string): number[] | null {
  let m = /^rgba?\(([^)]+)\)/.exec(str);
  if (m) {
    const p = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  }
  m = /^color\(srgb\s+([^)]+)\)/.exec(str);
  if (m) {
    const p = m[1]
      .split(/[\s/]+/)
      .filter(Boolean)
      .map(Number);
    return [p[0] * 255, p[1] * 255, p[2] * 255, p.length > 3 ? p[3] : 1];
  }
  return null;
}
/* 半透明的颜色压在底色上，得到同样观感的不透明颜色：外框不透明，形变时后面的卡片不会透出来 */
function over(str: string, base: number[]) {
  const c = rgbaOf(str);
  if (!c || c[3] >= 1)
    return c ? `rgb(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])})` : str;
  const a = c[3];
  return `rgb(${[0, 1, 2].map((i) => Math.round(c[i] * a + base[i] * (1 - a))).join(', ')})`;
}
const rgbNums = (s: string) =>
  s
    .match(/[\d.]+/g)!
    .slice(0, 3)
    .map(Number);

/* 光面里面四周那一圈亮边的颜色：窗口此刻的光的颜色（--ll-lit-hue）占 --ll-lit-line-ring-hue 那么多、其余透明（库的 lit.css 里同样的算法） */
function litRing(cs: CSSStyleDeclaration): string {
  const hue = rgbaOf(cs.getPropertyValue('--ll-lit-hue').trim());
  const share = parseFloat(cs.getPropertyValue('--ll-lit-line-ring-hue')) / 100;
  if (!hue || !(share >= 0)) return '';
  return `rgba(${hue[0]}, ${hue[1]}, ${hue[2]}, ${hue[3] * share})`;
}

/* 光面的亮边：外面一圈 1 像素的线（ring）加一团光晕（glow），里面上沿的一道高光（top），颜色都是窗口此刻的光的颜色（--ll-lit-hue）占几成（库的 lit.css 里同样的算法）。
   入场着的（鼠标在卡片里，data-lit-in）取 -in 的那一档。形变的外框带着它们，两头的亮边才接得上 */
function litHalo(inner: HTMLElement, cs: CSSStyleDeclaration): Halo | undefined {
  const hue = rgbaOf(cs.getPropertyValue('--ll-lit-hue').trim());
  if (!hue) return undefined;
  const lit = inner.hasAttribute('data-lit-in') ? '-in' : '';
  const share = (name: string) => Math.max(0, parseFloat(cs.getPropertyValue(name)) / 100 || 0);
  const at = (a: number): [number, number, number, number] => [hue[0], hue[1], hue[2], hue[3] * a];
  return {
    ring: at(share('--ll-lit-halo-ring' + lit)),
    glow: at(share('--ll-lit-halo-glow' + lit)),
    top: at(share('--ll-lit-line-top-hue' + lit)),
  };
}

/* 外框在某个位置上的样子：照抄那张卡片（或全屏窗口）算好的底色、边框、圆角、外面的亮边。
   光面没有边框：边线取里面四周那圈亮边的颜色（卡片、全屏窗口都一样），压在底色上 */
export function frameAt(inner: HTMLElement, r: Rect, opacity = 1): FrameSpec {
  const cs = getComputedStyle(inner);
  const page = cssRGB('--ll-bg').split(',').map(Number);
  const bg = over(cs.backgroundColor, page);
  const line = parseFloat(cs.borderTopWidth) > 0 ? cs.borderTopColor : litRing(cs);
  const bd = over(line || cs.borderTopColor, rgbNums(bg));
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    radius: parseFloat(cs.borderTopLeftRadius) || 16,
    bg,
    bd,
    halo: litHalo(inner, cs),
    opacity,
  };
}
/* 入场着的卡片真正画在哪一行像素上（外框起点用它）：浏览器先把平时的位置吸附到设备像素（没有变换的元素这样画），入场的上移是 transform、不吸附，
   画出来是「吸附后的平时位置 + 上移」。getBoundingClientRect 给的是「没吸附的平时位置 + 上移」，在小数缩放（125%）下差最多半个设备像素，
   外框的上沿高光和亮边就和真卡片差半行像素。大小不动：复制层和外框起点一样大，内容不被缩放 */
export function drawnRect(face: Face, r: Rect): Rect {
  const R0 = face.el.getBoundingClientRect();
  const d = window.devicePixelRatio || 1;
  const q = (v: number) => Math.round(v * d) / d;
  return { ...r, left: q(R0.left) + (r.left - R0.left), top: q(R0.top) + (r.top - R0.top) };
}
/* 至少一半在视口里，才从它那里长出来、落回它那里；否则从窗口中间淡入淡出 */
export function onScreen(r: Rect | null) {
  if (!r || r.width < 4 || r.height < 4) return false;
  const w = Math.max(0, Math.min(r.left + r.width, window.innerWidth) - Math.max(r.left, 0));
  const hh = Math.max(0, Math.min(r.top + r.height, window.innerHeight) - Math.max(r.top, 0));
  return w * hh >= r.width * r.height * 0.5;
}
/* 部件被别的东西盖住了一块（顶栏、「此刻」的小窗、开发模式的演示控制……）：从它那里长出来会在第一帧把盖住的部分翻到上面，
   落回去时最后一帧又会突然被盖住。这种情况改成从窗口中间淡入淡出。在部件上取 5×3 个点，看最上面的是不是它自己 */
export function occluded(face: Face, r: Rect) {
  for (let i = 0; i < 5; i++)
    for (let j = 0; j < 3; j++) {
      const x = r.left + 6 + ((r.width - 12) * i) / 4,
        y = r.top + 6 + ((r.height - 12) * j) / 2;
      if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
      const hit = document.elementsFromPoint(x, y).find((n) => !n.closest('#fs'));
      if (!hit || face.el.contains(hit)) continue;
      const o = hit.closest('.w, .top, [data-dev]');
      if (o && !face.el.contains(o) && !o.contains(face.el)) return true;
    }
  return false;
}
export const shrinkRect = (r: Rect, k: number): Rect => ({
  left: r.left + (r.width * (1 - k)) / 2,
  top: r.top + (r.height * (1 - k)) / 2,
  width: r.width * k,
  height: r.height * k,
});

/* 滚动驱动的动画（窗格上下的渐变和模糊，见 @luoli/ui 的 scroll/pane.css）此刻该有的透明度。
   刚挂上的窗口里这些动画还没有开始（pending）：时间线要到下一帧才有当前时间，这时读到的是基准值（透明度 0）；
   全屏退回桌面时，复制层是在挂上的那一刻复制的，把这个 0 写死进去，副本里上下的渐变就一直是没有的，
   滚进头部、输入框下面的内容露出来压在它们上面。这里按动画自己的关键帧、范围和滚动区此刻的位置直接算出该有的值。
   算不了（时间线已经有当前时间、不是纵向、没有滚动范围、不是线性缓动、关键帧里不只是透明度、范围的写法认不得）就返回 null，
   调用的地方照旧用读到的值 */
type Numeric = { value?: number; unit?: string; operator?: string; values?: Iterable<Numeric> };
function rangePx(v: unknown, max: number): number | null {
  const n = v as Numeric | null;
  if (!n) return null;
  if (n.unit === 'px') return n.value ?? null;
  if (n.unit === 'percent') return n.value === undefined ? null : (n.value / 100) * max;
  if (n.operator === 'negate') {
    const x = rangePx((n as { value?: unknown }).value, max);
    return x === null ? null : -x;
  }
  if (n.operator === 'sum' && n.values) {
    let sum = 0;
    for (const x of n.values) {
      const px = rangePx(x, max);
      if (px === null) return null;
      sum += px;
    }
    return sum;
  }
  return null;
}
function scrollDrivenOpacity(a: Animation): number | null {
  if (typeof ScrollTimeline === 'undefined' || !(a.timeline instanceof ScrollTimeline)) return null;
  const eff = a.effect as KeyframeEffect | null;
  const src = a.timeline.source as HTMLElement | null;
  if (a.timeline.currentTime !== null || !eff || !src || a.timeline.axis === 'x') return null;
  const max = src.scrollHeight - src.clientHeight;
  if (max <= 0) return null;
  const range = a as unknown as {
    rangeStart?: { offset: unknown };
    rangeEnd?: { offset: unknown };
  };
  const start = rangePx(range.rangeStart?.offset, max);
  const end = rangePx(range.rangeEnd?.offset, max);
  if (start === null || end === null || end <= start) return null;
  const tm = eff.getTiming();
  if (tm.easing !== 'linear' || tm.direction !== 'normal' || tm.iterations !== 1) return null;
  const kf = eff.getKeyframes();
  if (kf.length < 2 || kf.some((k) => k.easing !== 'linear' || k.opacity === undefined))
    return null;
  const p = Math.min(1, Math.max(0, (src.scrollTop - start) / (end - start)));
  for (let i = 1; i < kf.length; i++) {
    const o0 = kf[i - 1].computedOffset;
    const o1 = kf[i].computedOffset;
    if (p <= o1 || i === kf.length - 1) {
      const v0 = parseFloat(String(kf[i - 1].opacity));
      const v1 = parseFloat(String(kf[i].opacity));
      if (Number.isNaN(v0) || Number.isNaN(v1)) return null;
      return o1 > o0 ? v0 + (v1 - v0) * Math.min(1, Math.max(0, (p - o0) / (o1 - o0))) : v1;
    }
  }
  return null;
}

/* 复制一份桌面上的部件当形变用的内容层：滚动位置、正在跑的动画此刻的样子都照搬，第一帧和原来的一模一样。
   r 是复制层要放的位置：打开时是卡片（.w-card）此刻的矩形（入场上移的 2 像素已经算在里面，里面的卡片不再自己上移），
   还原时是卡片平时的位置。外层 .w 的行内样式（光的颜色、圆心、周期，见 litVars.ts）原样留着，只改定位的几项 */
/* 复制出来的内容层，带着形变要用的几个临时属性：起点的矩形、各处的滚动位置、挂上页面后补滚动位置的函数 */
type CloneEl = HTMLElement & {
  _rect: Rect;
  _scrolls: [number, number, number][];
  _restore?: () => void;
};
/* 副本里的 id：被 url(#…)、href="#…" 引用的（SVG 的渐变、蒙版、图案）改成副本自己的，引用跟着改；其余摘掉，不和真身重复。
   不改的话副本的引用指向真卡片里的那一份：形变时真卡片带着 data-lifted，里面每个元素都是 visibility: hidden !important，蒙版里的内容也看不见，整个蒙版是空的，被蒙住的面（今日概况曲线下面的点阵）就画不出来。
   引用只出现在 SVG 里，只查 SVG 里的元素；点击那一刻在同步的路径上，卡片里没有 id 时什么都不查 */
function ownIds(c: HTMLElement) {
  const withId = [c, ...Array.from(c.querySelectorAll<Element>('[id]'))].filter((n) => n.id);
  if (!withId.length) return;
  const ids = new Set(withId.map((n) => n.id));
  const svg = Array.from(c.querySelectorAll<Element>('svg, svg *'));
  const refs = new Set<string>();
  for (const n of svg)
    for (const a of Array.from(n.attributes))
      for (const id of refsOf(a.name, a.value)) refs.add(id);
  for (const n of withId) {
    if (refs.has(n.id)) n.id += CLONE_ID;
    else n.removeAttribute('id');
  }
  for (const n of svg)
    for (const a of Array.from(n.attributes)) {
      if (a.name === 'id') continue;
      const v = renameRefs(a.name, a.value, ids);
      if (v !== a.value) n.setAttribute(a.name, v);
    }
}
export function cloneFace(face: Face, r: Rect): CloneEl {
  const src = face.el;
  const c = src.cloneNode(true) as CloneEl;
  ownIds(c);
  c.removeAttribute('data-lifted');
  c.classList.add('is-frozen', 'is-morphing');
  /* 光面（卡片）：复制那一刻鼠标正停在上面的话，它是入场的样子（光涨开、细线换色、上移）。复制层留着 data-lit-in，
     复制层上的过渡都是关着的（is-frozen），所以停在入场的终点，和真身一模一样，交接的那一帧光、位置都不跳
     （上移的 2 像素不靠卡片自己的 transform，复制层本身就放在上移以后的位置，见上面的 r）；
     之后随内容层一起淡出，不再收回去，也不会再入场（复制层不响应鼠标，lit.ts 也不碰它）。亮一下是一段动画，复制层不带，停在平时的亮度 */
  c.querySelectorAll('[data-lit-flash]').forEach((n) => n.removeAttribute('data-lit-flash'));
  c.setAttribute('aria-hidden', 'true');
  c.inert = true;
  c.dataset.clone = '1';
  /* 光的颜色在桌面上过渡 0.9 秒：复制那一刻过渡到一半的话，复制层取此刻的值（复制层上的过渡都关着），不取过渡的终点 */
  const hue = getComputedStyle(src).getPropertyValue('--ll-lit-hue');
  if (hue) c.style.setProperty('--ll-lit-hue', hue);
  Object.assign(c.style, {
    position: 'fixed',
    left: `${r.left}px`,
    top: `${r.top}px`,
    width: `${r.width}px`,
    height: `${r.height}px`,
    zIndex: 'auto',
  });
  c._rect = { ...r };
  const pathOf = (n: Node | null) => {
    const p: number[] = [];
    while (n && n !== src) {
      p.push(Array.prototype.indexOf.call(n.parentNode!.children, n));
      n = n.parentNode;
    }
    return n === src ? p.reverse() : null;
  };
  for (const a of src.getAnimations({ subtree: true })) {
    const t = (a.effect as KeyframeEffect | null)?.target as HTMLElement | null;
    if (!t || t === src || (a.effect as KeyframeEffect).pseudoElement) continue;
    const p = pathOf(t);
    const ct =
      p && (p.reduce<Element | undefined>((n, i) => n?.children[i], c) as HTMLElement | undefined);
    if (!ct) continue;
    const cs = getComputedStyle(t);
    ct.style.transform = cs.transform;
    const sd = scrollDrivenOpacity(a);
    ct.style.opacity = sd === null ? cs.opacity : String(sd);
  }
  /* 库的浮层（菜单、弹出框）挂在窗口卡片里，复制时会连着它的副本一起走：副本里藏起来（不能删：按位置对滚动、动画用的下标不能错位）；
     长开的浮层开着时钮被藏起来（data-away），副本里的钮要显示出来（上面照搬动画时可能把它的 opacity 也抄成了 0，一起去掉） */
  c.querySelectorAll<HTMLElement>('.ll-menu-pos, .ll-popover-pos').forEach((n) => {
    n.style.display = 'none';
  });
  c.querySelectorAll<HTMLElement>('[data-away]').forEach((n) => {
    n.removeAttribute('data-away');
    n.style.removeProperty('opacity');
  });
  c._scrolls = scrollsOf(src);
  /* 滚动位置要等复制层挂到页面上之后才能设（MorphWrap 把它挂进内容层容器后调用）。
     所有用复制层的形变（全屏打开、全屏关闭）都靠它，所以放在 cloneFace 里，不让哪一处漏调 */
  c._restore = () => restoreScrolls(c, c._scrolls);
  return c;
}
/** 滚过的元素：里面哪些后代滚动过（按它们在 querySelectorAll('*') 里的位置记，复制出来的一份里位置一样）、滚到了哪里。
    复制整份窗口之前记下，复制出来的一份挂到页面上以后用 restoreScrolls 设回去：副本在挂上之前没有可滚的高度，设不进去 */
function scrollsOf(src: Element): [number, number, number][] {
  const all = src.querySelectorAll('*');
  const out: [number, number, number][] = [];
  for (let i = 0; i < all.length; i++)
    if (all[i].scrollTop || all[i].scrollLeft) out.push([i, all[i].scrollTop, all[i].scrollLeft]);
  return out;
}
/** 复制出来的一份已经挂在页面上：把滚动位置设回去（scrollsOf 记下的） */
function restoreScrolls(clone: Element, scrolls: readonly [number, number, number][]) {
  if (!scrolls.length) return;
  const all = clone.querySelectorAll('*');
  for (const [i, t, l] of scrolls)
    if (all[i]) {
      all[i].scrollTop = t;
      all[i].scrollLeft = l;
    }
}
/* 形变结束：去掉 is-morphing 时不要让卡片的边框、阴影再过渡一遍 */
export function unmorph(w: HTMLElement | null | undefined) {
  if (!w) return;
  w.classList.add('no-tr');
  w.classList.remove('is-morphing');
  if (w.firstElementChild) void getComputedStyle(w.firstElementChild).borderTopColor;
  w.classList.remove('no-tr');
}
/* 同 unmorph，但不强制读样式（强制读会在交接那一帧里单独把整个窗口的样式重算一遍）：no-tr 留到样式重算过一遍以后再去掉，
   这一帧的样式重算（带着 no-tr、没有 is-morphing）顺带做了，边框、阴影不会过渡。要等两个 rAF：从 rAF 里调，第一个 rAF 在下一帧的开头，
   已经在它之前重算过；从别处调（页面藏起来时的收尾在计时器里），第一个 rAF 可能就在重算之前，第二个才稳妥 */
export function unmorphSoft(w: HTMLElement | null | undefined) {
  if (!w) return;
  w.classList.add('no-tr');
  w.classList.remove('is-morphing');
  requestAnimationFrame(() => requestAnimationFrame(() => w.classList.remove('no-tr')));
}
