/** 多久没有再查就忘掉：比一次回复加上它派出的 worker 最长能做的还久 */
const keepMs = 2 * 60 * 60 * 1000;

/** 数一次回复里查了几次 */
export type ReplyCalls = {
  /** 记一次；超过了上限时返回 false。worker 拿到的是派它的那次回复的 id，所以和她的合在一起算 */
  take(replyId: string): boolean;
};

export function createReplyCalls(max: number, now: () => number = Date.now): ReplyCalls {
  const replies = new Map<string, { calls: number; at: number }>();
  return {
    take(replyId) {
      const at = now();
      for (const [id, record] of replies) if (at - record.at > keepMs) replies.delete(id);
      const calls = (replies.get(replyId)?.calls ?? 0) + 1;
      replies.set(replyId, { calls, at });
      return calls <= max;
    },
  };
}
