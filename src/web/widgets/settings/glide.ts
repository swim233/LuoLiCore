import { SOFT, bezierSteps, cssBezier, softSteps } from '@luoli/ui/easing';
import type { Bezier } from '@luoli/ui/easing';
import { SLOW } from '../../lib/debug';

/* 设置里一块东西挪一段、同时变深浅：换页、返回钮、分页都用这一份。
   两条动画分开走：位移带着字，一格一格走整的设备像素；深浅照曲线匀着变，跟着位移一格一格跳的话看得出来 */

/** 退场的曲线，就是 CSS 的 ease-out */
const LEAVE: Bezier = [0, 0, 0.58, 1];

export interface Spot {
  left: number;
  top: number;
  opacity: number;
}

/** 眼下画在哪、多亮：半路上又点了，从这里接着走。要在停掉原来的动画以前量 */
export function spotOf(el: Element): Spot {
  const css = getComputedStyle(el);
  const m = new DOMMatrixReadOnly(css.transform);
  return { left: m.m41, top: m.m42, opacity: Number(css.opacity) };
}

export interface Glide {
  cancel(): void;
}

/**
 * 从 from 走到 to，两头是离自己的位置多远。进来的用弹簧；leaveMs 是退场的，用 ease-out，走完停在 to 上，等用的地方拿走。
 * then 在走完时调用，中途 cancel 的不调用
 */
export function glide(
  el: HTMLElement,
  from: Spot,
  to: Spot,
  { leaveMs, then }: { leaveMs?: number; then?: () => void } = {},
): Glide {
  const far = Math.max(Math.abs(to.left - from.left), Math.abs(to.top - from.top));
  const leaving = leaveMs !== undefined;
  const run = (frames: Keyframe[], easing: string) =>
    el.animate(frames, {
      duration: (leaveMs ?? SOFT.ms) * SLOW,
      easing,
      fill: leaving ? 'forwards' : 'none',
    });
  const fade = run(
    [{ opacity: from.opacity }, { opacity: to.opacity }],
    leaving ? cssBezier(LEAVE) : SOFT.css,
  );
  const at = ({ left, top }: Spot) => ({ transform: `translate(${left}px, ${top}px)` });
  const shift =
    far > 0 && run([at(from), at(to)], leaving ? bezierSteps(LEAVE, far, leaveMs) : softSteps(far));
  if (then) fade.onfinish = then;
  return {
    cancel() {
      fade.cancel();
      if (shift) shift.cancel();
    },
  };
}
