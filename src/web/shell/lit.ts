import type { FocusEvent, PointerEvent as ReactPointerEvent } from 'react';
import { env } from '@luoli/ui/env';
import { desk } from '../state/desk';
import { morphStore, motionBusy } from './morph';

/* 桌面卡片的入场、退场（光涨开、细线换色，上移、外阴影、次要的变亮、多出几样；样式见 app.css 的「卡片的入场」和库的 surfaces/lit.css）：
   入场的状态是卡片（.w-card）上的 data-lit-in 属性，由这里加、去掉。什么时候入场：
   - 鼠标（触屏、笔不算，也要是能悬停的设备）在卡片里，或者键盘焦点（:focus-visible，含输入框）在卡片里；
   - 整理模式（含退出时卡片落回去的那一段）、全屏开着（含进出的过渡）、形变进行中时不入场；这些开始时已经入场的马上退场（installLit 盯着）。
   两个条件（鼠标在里面、焦点在里面）各记在卡片自己身上：挡着的事结束以后，鼠标在卡片里再动一下（onPointerMove）就补上入场，不会留着没有入场的状态。 */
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

function apply(card: HTMLElement) {
  const s = of(card);
  const on = (s.ptr || s.focus) && !litBlocked();
  if (on !== card.hasAttribute(ATTR)) {
    if (on) card.setAttribute(ATTR, '');
    else card.removeAttribute(ATTR);
  }
}

type Ptr = ReactPointerEvent<HTMLElement>;
/* 处理函数挂在 .w（部件外层，位置不动）上，入场的状态加在它里面的 .w-card 上。
   不挂在 .w-card 上：入场时卡片上移 2 像素，鼠标停在卡片最下面那 1～2 像素时，卡片一上移鼠标就出去了，退场落回来又进来，来回抖；
   .w 不跟着卡片挪，上移留下的那 2 像素仍算「在里面」。「此刻」浮起、灵动岛的 .w 同样是不动的外层 */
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

/** 启动时调一次：有什么开始挡着入场（整理、全屏、形变）时，已经入场的卡片全部退场 */
export function installLit() {
  const sync = () => {
    if (!litBlocked()) return;
    for (const el of document.querySelectorAll<HTMLElement>(`.w-card[${ATTR}]`))
      el.removeAttribute(ATTR);
  };
  desk.subscribe(sync);
  morphStore.subscribe(sync);
}
