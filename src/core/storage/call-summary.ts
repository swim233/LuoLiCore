import type { CallTotals, ModelCall, ReplyTimingTotals, TokenTotals } from './types.js';

/** 模型调用汇总里两份存储（SQLite、内存）共用的算法，放在一处，两边的结果才一样 */

/** 比任何 ISO 时刻都大（时刻按字面比）：没有截止的一段拿它当 until */
export const noEnd = '9999';

export const zeroTokens = (): TokenTotals => ({
  inputTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
});

/** 把 tokens 加进 totals（改的是 totals）；没有的项当 0 */
export function addTokens(totals: TokenTotals, tokens: Partial<TokenTotals>): void {
  totals.inputTokens += tokens.inputTokens ?? 0;
  totals.cacheReadTokens += tokens.cacheReadTokens ?? 0;
  totals.outputTokens += tokens.outputTokens ?? 0;
}

export function sumTokens(list: Iterable<TokenTotals>): TokenTotals {
  const totals = zeroTokens();
  for (const tokens of list) addTokens(totals, tokens);
  return totals;
}

/** 一个会话里同一种用途的一组调用合起来的数。SQLite 的一行是一组，内存里一次调用就是一组 */
export type CallGroup = {
  conversationId: string;
  purpose: ModelCall['purpose'];
  calls: number;
  /** 结果为 failed 的次数 */
  failed: number;
  tokens: Partial<TokenTotals>;
  /** 结果为 completed 的那些的次数和耗时 */
  completed: ReplyTimingTotals;
};

/**
 * 一段时间里的各组合成汇总。七种用途从 0 起算，没有调用的也有；回复数、失败数、耗时只看用途为回复的。
 * titles 是库里的全部会话：id 和标题，按建立先后；不在里面的会话不列
 */
export function callTotalsOf(
  groups: Iterable<CallGroup>,
  titles: ReadonlyMap<string, string | undefined>,
): CallTotals {
  let calls = 0;
  let failedReplies = 0;
  // 标上类型：以后加了用途、这里漏写时编译不过（漏了不会报错，只会当成不认得的用途跳过）
  const tokensByPurpose: Record<ModelCall['purpose'], TokenTotals> = {
    reply: zeroTokens(),
    summary: zeroTokens(),
    curate: zeroTokens(),
    caption: zeroTokens(),
    merge: zeroTokens(),
    worker: zeroTokens(),
    title: zeroTokens(),
  };
  const timing = {
    replies: 0,
    totalMs: 0,
    maxMs: 0,
    firstOutputReplies: 0,
    firstOutputTotalMs: 0,
  };
  const conversations = new Map<string, { replies: number } & TokenTotals>();
  for (const { conversationId, purpose, calls: count, failed, tokens, completed } of groups) {
    calls += count;
    // 退回旧版本时，库里可能有新版本才有的用途：只算次数（要和 callsBefore 对得上），别的跳过，不让整个汇总出错
    if (!Object.hasOwn(tokensByPurpose, purpose)) continue;
    addTokens(tokensByPurpose[purpose], tokens);
    const own = conversations.get(conversationId) ?? { replies: 0, ...zeroTokens() };
    conversations.set(conversationId, own);
    addTokens(own, tokens);
    if (purpose !== 'reply') continue;
    own.replies += completed.replies;
    failedReplies += failed;
    timing.replies += completed.replies;
    timing.totalMs += completed.totalMs;
    timing.maxMs = Math.max(timing.maxMs, completed.maxMs);
    timing.firstOutputReplies += completed.firstOutputReplies;
    timing.firstOutputTotalMs += completed.firstOutputTotalMs;
  }
  const byConversation: CallTotals['byConversation'] = [];
  for (const [conversationId, title] of titles) {
    const own = conversations.get(conversationId);
    if (own && (own.replies || own.inputTokens || own.cacheReadTokens || own.outputTokens)) {
      byConversation.push({ conversationId, title, ...own });
    }
  }
  // 稳定排序：同样多时保持建立先后
  byConversation.sort((a, b) => b.replies - a.replies);
  return {
    calls,
    replies: timing.replies,
    failedReplies,
    tokensByPurpose,
    ...(timing.replies > 0 && { replyTiming: timing }),
    byConversation,
  };
}
