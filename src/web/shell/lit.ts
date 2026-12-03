import type { FocusEvent, PointerEvent as ReactPointerEvent } from 'react';
import { env } from '@luoli/ui/env';
import { link } from '../model/link';
import { desk } from '../state/desk';
import { dimmed } from './dim';
import { busyLeft, morphStore, motionBusy } from './morph';

/* 桌面卡片的入场、退场（光涨开、细线换色，上移、外阴影、次要的变亮、多出几样；样式见 app.css 的「卡片的入场」和库的 surfaces/lit.css）：
   入场的状态是卡片（.w-card，胶囊是 .cap）上的 data-lit-in 属性，由这里加、去掉。什么时候入场：
   - 鼠标（触屏、笔不算，也要是能悬停的设备）在卡片里，或者键盘焦点（:focus-visible，含输入框）在卡片里；
   - 整理模式（含退出时卡片落回去的那一段）、全屏开着（含进出的过渡）、形变进行中时不入场；这些开始时已经入场的马上退场（installLit 盯着）。
   两个条件（鼠标在里面、焦点在里面）各记在卡片自己身上：挡着的事结束以后，鼠标在卡片里再动一下（onPointerMove）就补上入场，不会留着没有入场的状态。 */
const ATTR = 'data-lit-in';
/* 和核心服务的连接断了、整页压暗时（shell/dim.ts）不入场：光不涨开、卡片不上移；但按钮照旧出现（「缩小」「全屏」还能用）。
   所以这时鼠标、键盘焦点在卡片里加的是 data-lit-peek，只有标题栏的按钮看它（app.css） */
const PEEK = 'data-lit-peek';
interface Inside {
  ptr: boolean;
  focus: boolean;
}
const inside = new WeakMap<HTMLElement, Inside>();
const of = (el: HTMLElement) => {
  let s = inside.get(el);
  if (!s) inside.set(el, (s = { ptr: false, focus: false }));
  return s;
};

/** 现在有没有什么挡着入场：整理模式、全屏、形变（含让位的动画） */
export function litBlocked() {
  const s = desk.get();
  return (
    s.arranging ||
    s.arrLeaving ||
    !!s.full ||
    document.body.classList.contains('fs-open') ||
    motionBusy()
  );
}

function flip(card: HTMLElement, attr: string, on: boolean) {
  if (on !== card.hasAttribute(attr)) {
    if (on) card.setAttribute(attr, '');
    else card.removeAttribute(attr);
  }
}
function apply(card: HTMLElement) {
  const s = of(card);
  const on = (s.ptr || s.focus) && !litBlocked();
  const dim = dimmed();
  flip(card, ATTR, on && !dim);
  flip(card, PEEK, on && dim);
}

type Ptr = ReactPointerEvent<HTMLElement>;
/* 处理函数挂在 .w（部件外层，位置不动）上，入场的状态加在它里面的 .w-card 上。
   不挂在 .w-card 上：入场时卡片上移 2 像素，鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖；
   .w 不跟着卡片挪，上移留下的那 2 像素仍算「在里面」。「此刻」浮起、灵动岛的 .w 同样是不动的外层 */
const cardOf = (w: HTMLElement) => w.querySelector<HTMLElement>(':scope > .w-card, :scope > .cap');
/** 部件外层（.w，胶囊是 .cap-wrap）上的处理函数：鼠标进出、移动，键盘焦点进出 */
export function litHandlers() {
  return {
    onPointerEnter(e: Ptr) {
      if (e.pointerType !== 'mouse' || !env.hover) return;
      const card = cardOf(e.currentTarget);
      if (!card) return;
      of(card).ptr = true;
      apply(card);
    },
    /* 鼠标在卡片里动：进入时没赶上的（全屏盖着的时候卡片先后收到离开、进入，浏览器以为指针一直在里面，之后不再发进入）、
       挡着入场的事结束了的，都在这里补上 */
    onPointerMove(e: Ptr) {
      if (e.pointerType !== 'mouse' || !env.hover) return;
      const card = cardOf(e.currentTarget);
      if (!card) return;
      of(card).ptr = true;
      if (!card.hasAttribute(ATTR) && !card.hasAttribute(PEEK)) apply(card);
    },
    onPointerLeave(e: Ptr) {
      const card = cardOf(e.currentTarget);
      if (!card) return;
      of(card).ptr = false;
      apply(card);
    },
    onFocus(e: FocusEvent<HTMLElement>) {
      if (!(e.target as Element).matches(':focus-visible')) return;
      const card = cardOf(e.currentTarget);
      if (!card) return;
      of(card).focus = true;
      apply(card);
    },
    onBlur(e: FocusEvent<HTMLElement>) {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      const card = cardOf(e.currentTarget);
      if (!card) return;
      of(card).focus = false;
      apply(card);
    },
  };
}

/* 鼠标此刻在哪（只记真的鼠标）。浏览器的进出事件靠不住：全屏盖着时卡片先后收到离开、进入，形变里元素被藏起来又换回来，之后都不一定再发进入，
   所以挡着的事结束以后，不看事件，直接看指针的位置在不在卡片里 */
let pointer: { x: number; y: number } | null = null;

/* 挡着的事结束以后：每张卡片按指针的位置重新算「鼠标在不在里面」。指针在卡片里的入场（鼠标停着不动也一样），不在的退场；指针不在页面里时都不入场。
   要等一两帧再算：形变结束的那一刻真实的卡片还藏着（settle 在 store 通知之后才把它显示出来），那时 elementFromPoint 取到的是别的东西 */
let settleTimer = 0;
function reconcile() {
  settleTimer = 0;
  if (litBlocked()) return;
  const top = pointer ? document.elementFromPoint(pointer.x, pointer.y) : null;
  for (const card of document.querySelectorAll<HTMLElement>('.w-card, .cap')) {
    if (card.closest('[data-clone], #fs, #ghosts, .drag-clone')) continue;
    const wrap = card.parentElement;
    if (!wrap) continue;
    of(card).ptr = !!top && wrap.contains(top);
    apply(card);
  }
}
function scheduleReconcile() {
  if (settleTimer) cancelAnimationFrame(settleTimer);
  let n = 0;
  const step = () => {
    if (++n < 3) settleTimer = requestAnimationFrame(step);
    else reconcile();
  };
  settleTimer = requestAnimationFrame(step);
}

/** 启动时调一次：有什么开始挡着入场（整理、全屏、形变）时，已经入场的卡片全部退场；挡着的事都结束时，鼠标停着的那张卡片入场 */
export function installLit() {
  let wait = 0;
  let wasBlocked = false;
  const sync = () => {
    if (!litBlocked()) {
      /* 刚刚结束挡着：重新按指针的位置算一遍（平时的进出由事件处理，不用算） */
      if (wasBlocked) {
        wasBlocked = false;
        scheduleReconcile();
      }
      return;
    }
    wasBlocked = true;
    /* 形变的复制层（[data-clone]）不动：它带着复制那一刻的入场状态，要一直保持到淡出 */
    for (const el of document.querySelectorAll<HTMLElement>(
      `.w-card:is([${ATTR}], [${PEEK}]), .cap:is([${ATTR}], [${PEEK}])`,
    ))
      if (!el.closest('[data-clone]')) {
        el.removeAttribute(ATTR);
        el.removeAttribute(PEEK);
      }
    /* 只因为按时间算的「忙」挡着时，没有谁会通知它结束：到时再看一次 */
    clearTimeout(wait);
    const left = busyLeft();
    if (left > 0) wait = window.setTimeout(sync, left + 30);
  };
  desk.subscribe(sync);
  morphStore.subscribe(sync);
  /* 连接断开、恢复：已经入场的退场（换成只出按钮），鼠标还停在上面的，恢复以后照常入场 */
  link.subscribe(() => {
    for (const card of document.querySelectorAll<HTMLElement>('.w-card, .cap')) {
      if (card.closest('[data-clone], #fs, #ghosts, .drag-clone')) continue;
      apply(card);
    }
  });
  /* 全屏关闭的最后（去掉 body 的 fs-open）没有 store 通知 */
  new MutationObserver(sync).observe(document.body, {
    attributes: true,
    attributeFilter: ['class'],
  });
  window.addEventListener(
    'pointermove',
    (e) => {
      pointer = e.pointerType === 'mouse' && env.hover ? { x: e.clientX, y: e.clientY } : null;
    },
    { capture: true, passive: true },
  );
  document.documentElement.addEventListener('pointerleave', () => {
    pointer = null;
  });
  window.addEventListener('blur', () => {
    pointer = null;
  });
}
