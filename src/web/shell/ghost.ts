import { freezePicMotion } from '@luoli/ui/chat';
import { CLONE_ID, refsOf, renameRefs } from './clone-ids';

/* 形变用的副本：卡片整张的（淡出去的那一层），和单独飞过去的一个元素。副本不进读屏、不接键盘鼠标，动画停在复制那一刻（.is-frozen，styles/view.css） */

/* 副本里的 id：被 url(#…)、href="#…" 引用的（SVG 的渐变、蒙版）改成副本自己的，引用跟着改；其余摘掉，不和真身重复。
   不改的话副本引用的是真卡片里的那一份，真卡片在形变时是藏着的，蒙版会是空的 */
function ownIds(c: HTMLElement) {
  const withId = [c, ...c.querySelectorAll<Element>('[id]')].filter((n) => n.id);
  if (!withId.length) return;
  const ids = new Set(withId.map((n) => n.id));
  const svg = [...c.querySelectorAll<Element>('svg, svg *')];
  const refs = new Set<string>();
  for (const n of svg)
    for (const a of n.attributes) for (const id of refsOf(a.name, a.value)) refs.add(id);
  for (const n of withId) {
    if (refs.has(n.id)) n.id += CLONE_ID;
    else n.removeAttribute('id');
  }
  for (const n of svg)
    for (const a of [...n.attributes]) {
      if (a.name === 'id') continue;
      const v = renameRefs(a.name, a.value, ids);
      if (v !== a.value) n.setAttribute(a.name, v);
    }
}

/* 复制出来的画布是空的，画上此刻的样子。要趁两边一模一样时按次序配：freezePicMotion 会把副本里的视频换成画布，换完就对不上了。
   动态贴纸的归它画（半透明的边画两遍会变重）；图（data-plot）由整页那边的画布接着画，不用画 */
function fillCanvases(src: HTMLElement, c: HTMLElement) {
  const from = src.querySelectorAll('canvas');
  c.querySelectorAll('canvas').forEach((to, i) => {
    if (to.closest('.ll-pic-motion, [data-plot]')) return;
    if (from[i].width && from[i].height) to.getContext('2d')?.drawImage(from[i], 0, 0);
  });
  freezePicMotion(src, c);
}

export function frozen(src: HTMLElement): HTMLElement {
  const c = src.cloneNode(true) as HTMLElement;
  fillCanvases(src, c);
  ownIds(c);
  c.classList.add('is-frozen');
  c.setAttribute('aria-hidden', 'true');
  c.inert = true;
  return c;
}

/* 卡片里正在走、会走完的动画（终端往上推新行、行淡进来）：副本从同一刻接着走。停在半路的话，收回来换回真身时会跳。
   一直转的不管（副本里停着），跟着滚动走的也不管（上下的渐变另外写死）。卡片自己的不带：副本的深浅由 morph.ts 写 */
function carryMotion(card: HTMLElement, twinOf: (el: Element) => Element | undefined) {
  for (const a of card.getAnimations({ subtree: true })) {
    const e = a.effect;
    if (!(e instanceof KeyframeEffect) || !e.target || e.target === card || e.pseudoElement)
      continue;
    if (a.playState !== 'running' || a.timeline !== document.timeline) continue;
    const { endTime } = e.getComputedTiming();
    if (endTime === Infinity) continue;
    const twin = twinOf(e.target);
    if (a instanceof CSSTransition) {
      /* 过渡的关键帧不能照抄：缩放不是 100% 时，Chrome 读出来的 transform 像素多乘了一遍缩放（159 版）。从此刻的样子走到停下的样子 */
      const name = a.transitionProperty.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
      const cs = (el: Element) => getComputedStyle(el).getPropertyValue(a.transitionProperty);
      const go = twin?.animate([{ [name]: cs(e.target) }, { [name]: cs(twin) }], {
        duration: Number(endTime) - Number(a.currentTime),
        easing: 'ease-out',
      });
      if (go) go.startTime = document.timeline.currentTime;
      continue;
    }
    const go = twin?.animate(e.getKeyframes() as Keyframe[], e.getTiming());
    /* 用同一个起始时刻：只写走到哪的话要等下一帧才接着走，建整页花的那几十毫秒就落下了。真的也还没起步的，两个一起从头走 */
    if (go && a.startTime !== null) go.startTime = a.startTime;
  }
}

/** 整张卡片的副本，放进 into：大小照原来的，里面滚到哪也照原来的 */
export function ghostOf(card: HTMLElement, into: HTMLElement, width: number, height: number) {
  const g = frozen(card);
  for (const a of ['data-away', 'data-src']) g.removeAttribute(a);
  g.classList.add('view-ghost');
  g.style.width = `${width}px`;
  g.style.height = `${height}px`;
  into.append(g);
  /* 滚动的位置要挂上以后才设得进去 */
  const all = card.getElementsByTagName('*');
  const mine = g.getElementsByTagName('*');
  if (all.length === mine.length) {
    /* 在滚动前面：正往上推着的内容长出一截，不带上就滚不到那么下面 */
    carryMotion(card, (el) => mine[[...all].indexOf(el)]);
    for (let i = 0; i < all.length; i++) {
      const { scrollTop, scrollLeft } = all[i];
      if (scrollTop) mine[i].scrollTop = scrollTop;
      if (scrollLeft) mine[i].scrollLeft = scrollLeft;
    }
  }
  /* 窗格上下的渐变跟着滚动淡入淡出，副本的动画停了，照此刻的样子写死 */
  const fades = card.querySelectorAll('.ll-pane-ov');
  g.querySelectorAll<HTMLElement>('.ll-pane-ov').forEach((e, i) => {
    e.style.opacity = getComputedStyle(fades[i]).opacity;
  });
  /* 会飞过去的图由整页那边的画布接着画 */
  for (const c of g.querySelectorAll('[data-plot] canvas')) c.remove();
  return g;
}

/* 飞过去的元素离开了原来的位置，靠祖先定的样式就没了：把要紧的几项照算出来的值写在自己身上。
   字体一项一项抄，不用 font 简写：元素上有 font-variant-numeric 时，算出来的简写是空的，字号就丢了 */
const KEEP = [
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariantNumeric',
  'fontFeatureSettings',
  'lineHeight',
  'letterSpacing',
  'color',
  'textAlign',
  'whiteSpace',
  'textOverflow',
  'overflowWrap',
  'wordBreak',
  'boxSizing',
  'padding',
  'borderRadius',
  'background',
  'alignItems',
  'justifyContent',
  'gap',
] as const;

/** 一行写得下、没有截断的：换个宽度字的样子也不变。截断的、折行的不是，两边宽度不同时字就不一样 */
export function isPlain(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const line = Math.max(...[...range.getClientRects()].map((r) => r.height));
  return range.getBoundingClientRect().height < line * 1.5 && el.scrollWidth <= el.clientWidth + 1;
}

/** 一个元素的副本，大小照原来的，文字只会被平移，不缩放。返回外面的一层，transform 写在它上面；取整余下的零头写在里面那一层的 left、top 上
    （写在同一层不行：will-change: transform 的那一层自己的位置会被取整，零头就没了） */
export function flyOf(el: HTMLElement, width: number, height: number) {
  const c = frozen(el);
  /* 颜色可能正在过渡（刚点成选中的标签）：停掉过渡，读到的才是停下以后的颜色 */
  const { transition } = el.style;
  el.style.transition = 'none';
  const cs = getComputedStyle(el);
  for (const k of KEEP) c.style[k] = cs[k];
  /* 行内元素量到的是字自己的大小，不含行距和对齐：变成块以后行高也用这个高、靠左，字才在原来的位置 */
  if (cs.display === 'inline') {
    c.style.display = 'block';
    c.style.textAlign = 'left';
    c.style.lineHeight = `${height}px`;
    c.style.whiteSpace = 'nowrap';
  } else if (cs.webkitLineClamp !== 'none') {
    /* 最多几行的：算出来的 display 不是写的那个，照抄就不截断了 */
    c.style.display = '-webkit-box';
    c.style.webkitBoxOrient = 'vertical';
    c.style.webkitLineClamp = cs.webkitLineClamp;
  } else c.style.display = cs.display;
  c.style.width = `${width}px`;
  c.style.height = `${height}px`;
  el.style.transition = transition;
  c.removeAttribute('data-fly');
  c.classList.add('view-fly-in');
  const box = document.createElement('div');
  box.className = 'view-fly';
  box.append(c);
  return box;
}
