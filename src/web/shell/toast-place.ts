import { motionOn } from '@luoli/ui/motion';
import { frontDialog } from '@luoli/ui/overlay';
import { desk, hooks } from '../state/desk';
import { morphStore, restRect, viewTarget } from './morph';
import { moveOf, spotOf } from './toast-spot';
import type { Move, Spot } from './toast-spot';

/* 提示条摆在哪：对着眼前那一层居中。平时是对话，在输入框上面 14，「回到最新」的钮在的时候在它上面 8；整页、窗开着时对着它，离底 28，整页底边有常驻的条（设置的保存条）时在条上面 14（toast-spot.ts）。
   停住以后不压东西，动的途中也不压：
   - 整页、窗要停稳了才算眼前那一层，开始收就不算了：来去的路上输入框还看得见，提示条留在（或者马上回到）它上面；
   - 太矮的窗（确认框）放不下提示条，按它下面那一层算；
   - 输入框变高、「回到最新」冒出来，要在画出这一帧之前让开，所以量完直接写样式，不经过 React。
   只在这几样变的时候量，不逐帧量。提示条的样子是库的（overlay/toast.css），这里只写它的变量 */

const LOW_DIALOG = 360;

let toaster: HTMLElement | null = null;
let chat: HTMLElement | null = null;
let foot: HTMLElement | null = null;
const viewFoot = { id: '', height: 0 };

/** 停稳了的整页 */
let view: string | null = null;
let at: Spot | null = null;
let layer: unknown = null;

let raf = 0;
const later = () => {
  raf ||= requestAnimationFrame(place);
};
function place() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (!toaster) return;
  if (!desk.get().full) view = null;
  const dialog = frontDialog.get().el;
  const box = dialog && dialog.offsetHeight >= LOW_DIALOG ? dialog.getBoundingClientRect() : null;
  const page = view ? viewTarget() : null;
  const front = box
    ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom, foot: 0 }
    : page && { ...page, foot: view === viewFoot.id ? viewFoot.height : 0 };
  const jump = foot?.querySelector<HTMLElement>(':scope > .jump-down[data-shown]');
  const top = foot ? restRect(foot).top : 0;
  const next = spotOf({
    win: { width: window.innerWidth, height: window.innerHeight },
    front,
    chat: chat && restRect(chat),
    inputTop: foot?.hasAttribute('data-input') ? top : null,
    /* 钮出现的路上在挪，用 offsetTop 量它停下来的位置 */
    jumpTop: jump ? top + jump.offsetTop : null,
  });
  const on = box ? dialog : (view ?? chat);
  const move = moveOf(at, next, on === layer);
  layer = on;
  at = next;
  if (move) write(toaster, next, move);
}

function write(el: HTMLElement, spot: Spot | null, move: Move) {
  el.toggleAttribute('data-glide', move === 'glide');
  el.toggleAttribute('data-tight', !!spot?.tight);
  for (const k of ['left', 'right', 'bottom'] as const)
    if (spot) el.style.setProperty(`--ll-toast-${k}`, `${spot[k]}px`);
    else el.style.removeProperty(`--ll-toast-${k}`);
  if (move !== 'cut') return;
  for (const t of el.querySelectorAll<HTMLElement>('.ll-toast'))
    if (t.hasAttribute('data-ending-style')) t.style.visibility = 'hidden';
    else if (motionOn()) t.animate([{ opacity: 0 }, {}], { duration: 200, easing: 'ease-out' });
}

desk.subscribe(place);
morphStore.subscribe(() => {
  /* 刚动起来时眼前那一层没有变（上面 desk 的那一下已经摆过），不用再量：这时样式刚写过，一量就多排一次版 */
  if (morphStore.get().busy) return;
  view = desk.get().full?.id ?? null;
  place();
});
frontDialog.subscribe(place);
hooks.setFoot = (id, height) => {
  viewFoot.id = id;
  viewFoot.height = height;
  place();
};

const watch = (el: HTMLElement) => {
  const ro = new ResizeObserver(place);
  ro.observe(el);
  return ro;
};
/** <Toaster ref>；对话、整页都没有时（登录页）用库的默认位置 */
export function toasterRef(el: HTMLElement | null) {
  if (!el) return;
  toaster = el;
  at = null;
  window.addEventListener('resize', later);
  place();
  return () => {
    window.removeEventListener('resize', later);
    toaster = null;
  };
}
/** 对话那一块的 ref */
export function chatRef(el: HTMLElement | null) {
  if (!el) return;
  chat = el;
  const ro = watch(el);
  return () => {
    ro.disconnect();
    if (chat === el) chat = null;
    later();
  };
}
/** 对话下面浮着的那一层（输入区和「回到最新」的钮）的 ref */
export function chatFootRef(el: HTMLElement | null) {
  if (!el) return;
  foot = el;
  const ro = watch(el);
  const mo = new MutationObserver(place);
  mo.observe(el, { subtree: true, attributeFilter: ['data-shown', 'data-input'] });
  return () => {
    ro.disconnect();
    mo.disconnect();
    if (foot === el) foot = null;
    later();
  };
}
