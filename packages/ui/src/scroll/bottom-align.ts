/* 长列表的贴底排（VirtualLog 的 bottomAlign）里的几个算式，纯函数，不碰 DOM（测试在 bottom-align.test.ts）。
   内容框的高度 view（滚动区的高度减去上下的内边距）比内容高 total 多出来的那一段叫 lead，放在内容上面；
   新条目来了的那两帧里，lead 的变化（新条目把内容往上顶，输入框同时变矮变高）记成位移 res（画面先停在原处，再逐帧缩到 0）：
   往上推时是正的，输入框变矮得比新条目长出的还多时是负的（内容往下沉一小段）。 */
import { expLeft, SLIDE_PUSH_TAU } from '../slide';

/** 内容上面空出的 px：不满一屏时是内容框比内容多出的高度，排满是 0。向下取整，加起来不会比滚动区多出 1px 而冒出滚动范围 */
export const leadOf = (view: number, total: number) => Math.max(0, Math.floor(view - total));

/** 位移 res（正负都可以）过了 dt 毫秒还剩多少：按 SLIDE_PUSH_TAU 指数缩小（和上推一样，一帧最多走一小步），绝对值不到 0.5px 就是 0；
    两帧之间隔得太久（超过 250 毫秒，标签页在后台）不插值，直接 0 */
export function decayPush(res: number, dt: number) {
  if (dt > 250) return 0;
  const left = res * expLeft(dt, SLIDE_PUSH_TAU);
  return Math.abs(left) < 0.5 ? 0 : left;
}
