/* 飞的一行字、飞的头像、飞的一块底：一路从一头的样子变成另一头的，中间不出双边、不变暗。
   两头各做一份，大小就是那一头的大小，叠在一起；路上都缩放到此刻该有的大小，对得严丝合缝。
   - 只有字号、颜色、字距不同的，路上只画终点那一份，颜色逐帧混；叠着两份的话字的边会变厚，到终点收掉一份时看着忽然变细；
   - 粗细不同的，下面那份一直不透明，上面那份淡入或淡出；
   - 细的放在下面：粗的盖得住细的，反过来盖不住。两份各是各的颜色，叠出来正好是中间的颜色；
   - 汉字两种粗细一样宽，英文和数字不一样。每一帧用字距把两份调成一样宽，按「一串汉字、一串别的」分开调，一起调的话汉字会被带歪；
   - 一头截断、一头没截断的，宽度也从一头变到另一头；
   - 不逐帧改字号：每个新字号浏览器都要现造一份字体，几行字一帧就要几毫秒。缩放写在副本里面，不在合成层自己身上，字是按缩放后的大小重新画的，不糊；
   - 停在一头时那一头的缩放正好是 1，和真身逐像素一样。
   两头的宽度、字的高低只在开头量一次，路上按走到哪算，不读版面。
   空的一块底（选中的底、排行的条）也走这里：只改宽高，不缩放，圆角和细边一路都是原来的粗细。 */

import type { Rect } from './snap';

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const LOOK = [
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'fontVariantNumeric',
  'fontFeatureSettings',
  'letterSpacing',
  'color',
] as const;
const EASY = new Set<string>(['fontSize', 'letterSpacing', 'color']);
const RUNS = /[\u2e80-\u9fff\uff00-\uffef]+|[^\u2e80-\u9fff\uff00-\uffef]+/g;

const range = document.createRange();
/** 字自己占的一块，截断、内边距都不算 */
export const inkOf = (el: Node) => {
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
};
const oneLine = (el: HTMLElement) => {
  range.selectNodeContents(el);
  const tops = [...range.getClientRects()].map((r) => Math.round(r.top));
  return tops.length > 0 && tops.every((y) => y === tops[0]);
};

/** 两头是同样的一行字，里面没有别的元素 */
export const isWord = (from: HTMLElement, to: HTMLElement) =>
  !from.childElementCount &&
  !to.childElementCount &&
  from.textContent === to.textContent &&
  getComputedStyle(from).fontFamily === getComputedStyle(to).fontFamily &&
  oneLine(from) &&
  oneLine(to);

/** 一份逐帧变样子的副本。el 里只有一个孩子，取整余下的零头写在它身上 */
export interface Morphing {
  el: HTMLElement;
  /** k 是走到哪了，q 是它夹在 0 到 1 里 */
  paint(k: number, q: number): void;
}
export interface Word extends Morphing {
  /** 副本多高；两头的字的上边离副本的上边多远 */
  height: number;
  up: [number, number];
  /** 量一次。挂到页面上以后、画第一帧之前叫 */
  read(): void;
}

function shell(copies: HTMLElement[]) {
  const el = document.createElement('div');
  el.className = 'view-fly';
  const seat = document.createElement('div');
  seat.className = 'view-words';
  seat.append(...copies);
  el.append(seat);
  return { el, seat };
}
const zoom = (s: number) => (Math.abs(s - 1) < 1e-4 ? '' : `scale(${s.toFixed(5)})`);
/* 叠着的两份谁露出来多少。上面那份快全露出来时，下面的跟着淡掉：它的边还看得见，留到最后再收会忽然细一下 */
function cover(low: HTMLElement, top: HTMLElement, over: number) {
  top.style.opacity = String(over);
  const under = over > 0.9 ? ((1 - over) * 10).toFixed(3) : '';
  if (low.style.opacity !== under) low.style.opacity = under;
}

/* 一头的样子 */
function endOf(el: HTMLElement) {
  /* 颜色可能正在过渡（刚点成选中的标签）：停掉过渡，读到的才是停下以后的颜色。
     没在过渡的不写：写一个读一个，几十个字要重算上百遍样式 */
  const fading = el.getAnimations().length > 0;
  const { transition } = el.style;
  if (fading) el.style.transition = 'none';
  const cs = getComputedStyle(el);
  const look = Object.fromEntries(LOOK.map((k) => [k, cs[k]]));
  const pre = cs.whiteSpace.startsWith('pre');
  if (fading) el.style.transition = transition;
  const ink = inkOf(el);
  const clip = [el, el.parentElement!].find((e) => getComputedStyle(e).overflowX !== 'visible');
  const edge = clip
    ? clip.getBoundingClientRect().right - parseFloat(getComputedStyle(clip).paddingRight)
    : Infinity;
  const cut = ink.right > edge + 0.6;
  return {
    look,
    size: parseFloat(cs.fontSize),
    weight: Number(cs.fontWeight),
    gap: parseFloat(cs.letterSpacing) || 0,
    pre,
    cut,
    /** 字的左边到裁它的边有多宽；没有东西裁它是 null */
    room: clip ? edge - ink.left : null,
    /* 没截断的多给 1，免得刚好一样宽时被当成截断 */
    width: cut ? edge - ink.left : ink.width + 1,
  };
}

/* 一头的那一份。split：分成几段，各调各的字距；只有一段的就是 el 自己，不多包一层 */
function copyOf(text: string, end: ReturnType<typeof endOf>, split: boolean) {
  const el = document.createElement('span');
  el.className = 'view-word';
  Object.assign(el.style, end.look);
  if (end.pre) el.style.whiteSpace = 'pre';
  const parts = (split && text.match(RUNS)) || [text];
  const runs = parts.map((s) => {
    const run = parts.length > 1 ? document.createElement('i') : el;
    run.append(s);
    return { el: run, n: [...s].length, wide: 0, gap: '' };
  });
  if (parts.length > 1) el.append(...runs.map((r) => r.el));
  return { el, end, runs };
}

export function wordOf(from: HTMLElement, to: HTMLElement, dpr: number): Word {
  const a = endOf(from);
  const b = endOf(to);
  const text = to.textContent;
  const cut = a.cut || b.cut;
  const same = LOOK.every((k) => a.look[k] === b.look[k]);
  const split = a.weight !== b.weight;
  /* 除了字号、颜色、字距都一样：路上只画终点那一份，起点那一份停在起点时才露出来 */
  const alone = !same && LOOK.every((k) => EASY.has(k) || a.look[k] === b.look[k]);
  const tune = split || a.gap / a.size !== b.gap / b.size;
  const start = copyOf(text, a, split);
  const stop = same ? start : copyOf(text, b, split);
  const [low, top] = a.weight <= b.weight ? [start, stop] : [stop, start];
  const copies = same ? [start] : [low, top];
  const { el, seat } = shell(copies.map((c) => c.el));
  /* 基线离副本上边的距离定死，是整数个设备像素 */
  const big = Math.max(a.size, b.size);
  const base = Math.ceil(big * 1.3 * dpr) / dpr;
  seat.style.setProperty('--base', `${base}px`);

  /* 停在哪一头；路上是 null，还没画过是 undefined */
  let at: typeof a | null | undefined;
  function paint(k: number, q: number) {
    const end = k === 0 ? a : k === 1 ? b : null;
    if (at !== end) {
      at = end;
      for (const c of copies) {
        /* 停在一头时并回一整串：分了段，每段的起点会各自取整，和真身差一丝 */
        if (c.runs.length > 1) c.el.replaceChildren(...(end ? [text] : c.runs.map((r) => r.el)));
        /* 也照那一头的框裁：有的字母（r、f）右边会伸出字宽一点，真身裁掉了，这里也要裁掉 */
        c.el.dataset.cut = (end ? end.cut : cut) ? 'dots' : end && end.room !== null ? 'edge' : '';
        if (end) c.el.style.width = end.room === null ? '' : `${end.room}px`;
        else if (!cut) c.el.style.width = '';
      }
      if (alone) {
        start.el.style.opacity = end === a ? '' : '0';
        stop.el.style.opacity = end === a ? '0' : '';
        stop.el.style.color = b.look.color;
      }
    }
    if (alone && !end && a.look.color !== b.look.color)
      stop.el.style.color = `color-mix(in srgb, ${b.look.color} ${(q * 100).toFixed(1)}%, ${a.look.color})`;
    const size = mix(a.size, b.size, k);
    for (const c of copies) {
      if (alone && !end && c === start) continue;
      const s = size / c.end.size;
      c.el.style.transform = zoom(s);
      if (cut && !end) c.el.style.width = `${mix(a.width, b.width, k) / s}px`;
      if (!tune) continue;
      c.runs.forEach((r, i) => {
        /* 每个字五十分之一像素一档：一帧帧都改要重新排字。汉字差是 0，不调 */
        const more = mix(start.runs[i].wide, stop.runs[i].wide, k) / s - r.wide;
        const step = end ? 0 : Math.round((more / r.n) * 50) / 50;
        const gap = step ? String(step) : '';
        if (gap === r.gap) return;
        r.gap = gap;
        r.el.style.letterSpacing = gap || r.el === c.el ? `${c.end.gap + Number(gap)}px` : '';
        /* 字距只加在字的右边：往右让半个，字才在自己那一格的中间，和另一份对得上 */
        const half = gap && `${Number(gap) / 2}px`;
        if (r.el === c.el) r.el.style.textIndent = half;
        else r.el.style.left = half;
      });
    }
    if (!same && !alone) cover(low.el, top.el, top === stop ? q : 1 - q);
  }
  const up: [number, number] = [0, 0];
  return {
    el,
    height: base + Math.ceil(big * 0.5),
    up,
    paint,
    read() {
      const y = seat.getBoundingClientRect().top;
      const top = (c: typeof start) => inkOf(c.runs[0].el.firstChild!).top - y;
      up[0] = top(start);
      up[1] = top(stop);
      for (const c of copies) for (const r of c.runs) r.wide = inkOf(r.el.firstChild!).width;
    },
  };
}

/** 头像：直径从 a 变到 b */
export function avatarOf(start: HTMLElement, stop: HTMLElement, a: number, b: number): Morphing {
  const same = a === b;
  const copies = same ? [stop] : [start, stop];
  for (const c of copies) Object.assign(c.style, { position: 'absolute', inset: '0 auto auto 0' });
  return {
    el: shell(copies).el,
    paint(k, q) {
      const size = mix(a, b, k);
      stop.style.transform = zoom(size / b);
      if (same) return;
      start.style.transform = zoom(size / a);
      cover(start, stop, q);
    },
  };
}

/** 空的一块底：宽高从 a 的变到 b 的 */
export const isPlate = (from: HTMLElement, to: HTMLElement) =>
  from.matches('i:empty') && to.matches('i:empty');
export function plateOf(to: HTMLElement, a: Rect, b: Rect): Morphing {
  const plate = document.createElement('i');
  const { background, boxShadow, borderRadius } = getComputedStyle(to);
  Object.assign(plate.style, { background, boxShadow, borderRadius });
  return {
    el: shell([plate]).el,
    paint(k) {
      plate.style.width = `${mix(a.width, b.width, k)}px`;
      plate.style.height = `${mix(a.height, b.height, k)}px`;
    },
  };
}
