import type { ModelCall, ReplyTiming, TokenTotals } from './types.js';

/** 模型调用汇总里两份存储（SQLite、内存）共用的算法，放在一处，两边的结果才一样 */

/** 六种用途各一份、全是 0 的 token 之和：从它起算，没有调用的用途也有 */
export function emptyTokensByPurpose(): Record<ModelCall['purpose'], TokenTotals> {
  const zero = (): TokenTotals => ({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
  return {
    reply: zero(),
    summary: zero(),
    curate: zero(),
    caption: zero(),
    merge: zero(),
    worker: zero(),
  };
}

/** 一组回复的耗时的原始数：回复数、耗时之和、最长，记了首段输出时间的回复数与它们的和 */
export type ReplyTimingTotals = {
  replies: number;
  totalMs: number;
  maxMs: number;
  firstOutputReplies: number;
  firstOutputTotalMs: number;
};

/** 由原始数算出平均（四舍五入到整数毫秒）；没有回复时为 undefined */
export function replyTimingOf(totals: ReplyTimingTotals): ReplyTiming | undefined {
  if (totals.replies === 0) return undefined;
  return {
    averageMs: Math.round(totals.totalMs / totals.replies),
    maxMs: totals.maxMs,
    ...(totals.firstOutputReplies > 0 && {
      firstOutputAverageMs: Math.round(totals.firstOutputTotalMs / totals.firstOutputReplies),
    }),
  };
}
