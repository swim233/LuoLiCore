/* 一条消息变高变矮时，外框每帧向内容的高度靠拢（纯函数；DOM 的部分在 bubble-frame.ts）：
   当前值 += (目标 − 当前值) × (1 − e^(−dt/τ))，约 0.15 秒到位。多出一行（26）时头一帧只动 3 像素左右。
   隔了很久才算下一次（标签页切到后台再回来、被卡住了）直接到位 */
export const FOLLOW = {
  /** 时间常数（毫秒） */
  tau: 50,
  /** 差距小于它（像素）就算到了 */
  eps: 0.5,
  /** 隔了这么久（毫秒）不再插值 */
  snapDt: 250,
} as const;

/** 从 h 向 goal 走 dt 毫秒，走到哪 */
export const followStep = (h: number, goal: number, dt: number): number =>
  dt > FOLLOW.snapDt ? goal : dt > 0 ? h + (goal - h) * (1 - Math.exp(-dt / FOLLOW.tau)) : h;
