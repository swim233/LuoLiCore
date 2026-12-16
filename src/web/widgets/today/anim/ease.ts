/* 今日概况动画用的缓动：输入 0–1 的时间比例，返回 0–1 的进度（用的地方见 cues.ts）。
   库的 EASE_OUT（cubic-bezier(0.2, 0.8, 0.2, 1)）变化太靠前：前 0.2 秒就走完约三分之二，大数看着像跳出来，所以数字另用下面几条。 */
export type Ease = (t: number) => number;
export const easeLinear: Ease = (t) => t;
export const easeOutQuad: Ease = (t) => 1 - (1 - t) * (1 - t);
export const easeOutCubic: Ease = (t) => 1 - Math.pow(1 - t, 3);
export const easeInOutCubic: Ease = (t) =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
