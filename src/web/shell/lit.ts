import type { FocusEvent, PointerEvent as ReactPointerEvent } from 'react';
import { env } from '@luoli/ui/env';
import { link } from '../model/link';
import { desk } from '../state/desk';
import { dimmed } from './dim';
import { morphStore, motionBusy } from './morph';

/* 桌面卡片的入场、退场（光涨开、亮边亮一档、卡片上移；样式见 styles/desk.css 和库的 surfaces/lit.css）：
   入场的状态是卡片（.w-card）上的 data-lit-in 属性，由这里加、去掉。什么时候入场：
   - 鼠标（触屏、笔不算，也要是能悬停的设备）在卡片里，或者键盘焦点（:focus-visible，含输入框）在卡片里；
   - 全屏开着（含进出的过渡）、形变进行中时不入场；这些开始时已经入场的马上退场（installLit 盯着）。
   两个条件（鼠标在里面、焦点在里面）各记在卡片自己身上：挡着的事结束以后，鼠标在卡片里再动一下（onPointerMove）就补上入场，不会留着没有入场的状态。
   入场只改光和位置，不改内容。 */
const ATTR = 'data-lit-in';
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

/** 全屏层现在在不在显示着（关闭走完以后它先藏起来，卸载和去 fs-open 推后几帧，那几帧里桌面已经是看得见、点得到的） */
function fsLayerShown() {
  const fs = document.getElementById('fs');
  return !!fs && !fs.inert;
}

/** 现在有没有什么挡着入场：全屏（含关动画时的淡出）、形变 */
function litBlocked() {
  return !!desk.get().full || motionBusy() || fsLayerShown();
}

function flip(card: HTMLElement, attr: string, on: boolean) {
  if (on !== card.hasAttribute(attr)) {
    if (on) card.setAttribute(attr, '');
    else card.removeAttribute(attr);
  }
}
/* 和核心服务的连接断了、整页压暗时（shell/dim.ts）不入场：光不涨开、卡片不上移 */
function apply(card: HTMLElement) {
  const s = of(card);
  flip(card, ATTR, (s.ptr || s.focus) && !litBlocked() && !dimmed());
}

/** 带着入场状态直接出现，这一帧不走过渡。形变退回起点、副本拿掉、真卡片露出来的那一帧用：副本停在入场的样子，
    真卡片也要一样（形变一开始入场就被拿掉了，不处理的话露出来的是平时的样子，当场下沉 2 像素、光和亮边暗一档，过一会儿又自己升起来）。
    之后照常：挡着入场的事结束以后 reconcile 按鼠标此刻的位置重算，鼠标还在上面就保持，移开了就走平常的退场（有过渡）。
    wrap 是外层 .w（它里面的东西这一帧都关过渡；它自己的 ::before 光晕不关：副本的最后一帧里没有入场时那一大团阴影，让它淡入，不当场冒出来），card 是里面的 .w-card。
    不强制读样式（那要在交接那一帧里单独重算一遍）：no-tr 等样式重算过一遍以后（两个 rAF，道理见 faceUtil 的 unmorphSoft）再去掉；
    reconcile 在三帧以后才重算入场（scheduleReconcile），那时 no-tr 已经去掉，退场的过渡开着 */
export function enterAtOnce(wrap: HTMLElement, card: HTMLElement) {
  wrap.classList.add('no-tr');
  card.setAttribute(ATTR, '');
  requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.remove('no-tr')));
}

type Ptr = ReactPointerEvent<HTMLElement>;
/* 处理函数挂在 .w（部件外层，位置不动）上，入场的状态加在它里面的 .w-card 上。
   不挂在 .w-card 上：入场时卡片上移 2 像素，鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖；
   .w 不跟着卡片挪，上移留下的那 2 像素仍算「在里面」 */
const cardOf = (w: HTMLElement) => w.querySelector<HTMLElement>(':scope > .w-card');
/** 部件外层（.w）上的处理函数：鼠标进出、移动，键盘焦点进出 */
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
      if (!card.hasAttribute(ATTR)) apply(card);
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
  for (const card of document.querySelectorAll<HTMLElement>('.desk .w-card')) {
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

/** 全屏层藏起来的那一刻没有 store 通知，由全屏的收尾调一下：挡着的事都结束了，就按指针的位置重新算入场 */
let resync = () => {};
export function litFreed() {
  resync();
}

/** 启动时调一次：有什么开始挡着入场（全屏、形变）时，已经入场的卡片全部退场；挡着的事都结束时，鼠标停着的那张卡片入场 */
export function installLit() {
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
    /* 形变的复制层不在桌面里，不受影响：它带着复制那一刻的入场状态，要一直保持到淡出 */
    for (const el of document.querySelectorAll<HTMLElement>(`.desk .w-card[${ATTR}]`))
      el.removeAttribute(ATTR);
  };
  resync = sync;
  desk.subscribe(sync);
  morphStore.subscribe(sync);
  /* 连接断开、恢复：已经入场的退场，鼠标还停在上面的，恢复以后照常入场 */
  link.subscribe(() => {
    for (const card of document.querySelectorAll<HTMLElement>('.desk .w-card')) {
      apply(card);
    }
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
