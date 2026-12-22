import { addTokens, sumTokens, zeroTokens, type Storage } from '../core/index.js';
import { daysBefore, hoursOf, startOfDay } from './today.js';
import type { StatsDay, StatsHistory } from './types.js';

/** 最近这么多天另给每个钟点的数：面板 7 天的图按 3 小时、6 小时一根，有记录的日子不到 11 天时也这样画 */
const hourlyDays = 10;

/**
 * 今天以前每一天的汇总（见 StatsHistory）。先求出每一天、最近几天每个钟点的起止时刻，再让存储按这些时刻汇总：
 * 不用逐次调用去算钟面时间，一年十来万次调用算一遍要好几百毫秒
 */
export async function statsHistory({
  storage,
  titleOf,
  timeZone,
  now,
}: {
  storage: Pick<Storage, 'firstCallAt' | 'callTotals'>;
  /** 核心没有标题的会话（网页、CLI 会话）的标题 */
  titleOf: (conversationId: string) => string | undefined;
  timeZone: string;
  now: Date;
}): Promise<StatsHistory> {
  const today = startOfDay(now, timeZone);
  const first = await storage.firstCallAt();
  const days = first === undefined ? [] : daysBefore(today, new Date(first), timeZone);
  const hours = days
    .slice(-hourlyDays)
    .flatMap((day) => hoursOf(day, timeZone).map((range) => ({ ...range, date: day.date })));
  // 天的和钟点的一次取完，中间不会插进新写入的调用，各钟点加起来才等于那一天
  const totals = await storage.callTotals(
    [...days, ...hours].map(({ since, until }) => ({
      since: since.toISOString(),
      until: until.toISOString(),
    })),
  );

  const hoursByDate = new Map<string, NonNullable<StatsDay['hours']>>();
  hours.forEach(({ date, hour }, i) => {
    const { replies, tokensByPurpose } = totals[days.length + i]!;
    const day = hoursByDate.get(date) ?? {
      replies: Array.from({ length: 24 }, () => 0),
      tokens: Array.from({ length: 24 }, zeroTokens),
    };
    hoursByDate.set(date, day);
    day.replies[hour]! += replies;
    addTokens(day.tokens[hour]!, sumTokens(Object.values(tokensByPurpose)));
  });

  const conversations: StatsHistory['conversations'] = [];
  const indexes = new Map<string, number>();
  const indexOf = (id: string, title: string | undefined): number => {
    const known = indexes.get(id);
    if (known !== undefined) return known;
    indexes.set(id, conversations.length);
    return conversations.push({ id, title: title ?? titleOf(id) }) - 1;
  };

  let callsBeforeToday = 0;
  const result: StatsDay[] = [];
  days.forEach(({ date }, i) => {
    const { calls, replies, failedReplies, tokensByPurpose, replyTiming, byConversation } =
      totals[i]!;
    if (calls === 0) return;
    callsBeforeToday += calls;
    result.push({
      date,
      replies,
      failedReplies,
      tokensByPurpose,
      ...(replyTiming && { replyTiming }),
      conversations: byConversation.map((c) => [
        indexOf(c.conversationId, c.title),
        c.replies,
        c.inputTokens,
        c.cacheReadTokens,
        c.outputTokens,
      ]),
      ...(hoursByDate.has(date) && { hours: hoursByDate.get(date)! }),
    });
  });

  return {
    date: today.date,
    timeZone,
    callsBeforeToday,
    ...(result[0] && { firstDate: result[0].date }),
    conversations,
    days: result,
  };
}
