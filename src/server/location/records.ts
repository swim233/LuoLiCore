import { formatLocal, parseLocalTime } from '../tasks/schedule.js';
import { dateOf, daysBetween, parseDay } from './days.js';
import { recordsLimits } from './records-texts.js';

// 查询原始位置记录的起止（ADR-0041）：两头各写日期，或写到几点几分，照本机时区。纯函数

export type RecordsRange = {
  /** 从 start（含）到 end（不含） */
  start: Date;
  end: Date;
  /** 两头各是哪一天，YYYY-MM-DD */
  dates: { from: string; to: string };
  /** 结果第一行里两头的写法：都只写了日期时是日期，有一头写了几点时都写到几点几分 */
  shown: { from: string; to: string };
  /** 含首尾有几天 */
  days: number;
  /** 超过了一次最多查的天数：两头都只写日期时数天数，否则数小时 */
  tooLong: boolean;
};

/** 写的一头；daily 是只写了日期，at 是那天的 0 点 */
function parseEdge(text: string): { at: Date; daily: boolean } | undefined {
  const day = parseDay(text);
  if (day) return { at: day, daily: true };
  const at = parseLocalTime(text);
  return at && { at, daily: false };
}

/** to 没写时到 from 那天结束。格式不对、没有这一天时 undefined */
export function recordsRange(query: { from: string; to?: string }): RecordsRange | undefined {
  const from = parseEdge(query.from);
  const to = from && parseEdge(query.to ?? dateOf(from.at));
  if (!to) return undefined;
  const { at } = to;
  const nextDay = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1);
  const days = daysBetween(from.at, at);
  const daily = from.daily && to.daily;
  // 写到几点几分的含那一分钟；算超没超过时不算上它，否则从 15:00 到七天后的 15:00 就超了
  const hours = ((to.daily ? nextDay : at).getTime() - from.at.getTime()) / 3_600_000;
  const dates = { from: dateOf(from.at), to: dateOf(at) };
  return {
    start: from.at,
    end: to.daily ? nextDay : new Date(at.getTime() + 60_000),
    dates,
    shown: daily
      ? dates
      : {
          from: formatLocal(from.at),
          to: to.daily ? `${dates.to} 23:59` : formatLocal(at),
        },
    days,
    tooLong: daily ? days > recordsLimits.days : hours > recordsLimits.days * 24,
  };
}
