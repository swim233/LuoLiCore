import { weekdayNames } from '../../core/index.js';
import { weekdayIndex, weekdayPattern } from '../weekdays.js';

// 记忆内容里成对的日期和星期对不对得上（ADR-0019）：洛璃新增、更新记忆时核对，面板写的不查。
// 纯函数，不看时区：星期只照公历由日期本身算。认星期的那一段和任务的 at 共用（../weekdays.ts）

/** 一对对不上的日期和星期：date、weekday 是内容里原样的写法，actual 是那天实际是周几（一到日） */
export type DateMismatch = { date: string; weekday: string; actual: string };

/** 带四位年份的完整日期：2026-12-05、2026/12/5、2026年12月5日（月、日一位两位都认） */
const datePattern = String.raw`(?<!\d)(\d{4})(?:-(\d{1,2})-(\d{1,2})(?!\d)|\/(\d{1,2})\/(\d{1,2})(?!\d)|年(\d{1,2})月(\d{1,2})日)`;

/** 把两个星期连成范围、并列的字：周六、周日，周一至周五，周一~周五，周六或者周日 */
const rangeMark = String.raw`(?:或者|[、至到和及与或~～\-—–])`;

/**
 * 日期后面的星期是范围、并列的前一个：后面是连接的字加另一个星期，另一个星期可以只写一个字
 * （周一至五、周六、日）；或者后面紧跟「日」「天」（周六日）
 */
const weekdayRangeAfter = String.raw`\s*${rangeMark}\s*(?:周|星期|礼拜)?[一二三四五六日天]|[日天]`;

/**
 * 成对的三种写法（中间允许空白）。拿不准是不是一对的不算：宁可漏查，不把对的拦下来。
 * - 日期后面的括号里只有一个星期：2026-12-05（周六）。括号里有别的字的不算：
 *   2026-12-06（周六、周日）、2026-12-06（周五至周日）、2026-12-05（周六下午）；
 * - 日期后面直接跟星期，这个星期不是范围、并列的前一个：2026-12-05 周六、
 *   2026年12月5日星期六、2026-12-06 周六到公司加班。2026-12-06 周六、周日两天，
 *   2026-12-05 周一到周五的值班表，2026-12-07 至 2026-12-11 周一至五，周六、日，周六日不算
 *   （周六到一个朋友家、周六和日本朋友、周六天气好也因此不查）；
 * - 星期后面紧跟括号，括号里只有一个日期，这个星期不是两个星期连成的范围、并列的后一个：
 *   周六（2026-12-05）、这周六(2026/12/5)、读书会-周六（2026-12-06）。
 *   周五至周日（2026-12-04）、周六、周日（2026-12-05）不算。
 * 三种写在一个正则里，按出现的先后找、不重叠
 */
const pairPattern = new RegExp(
  String.raw`(?<dateA>${datePattern})\s*[（(]\s*(?<weekdayA>${weekdayPattern})\s*[）)]` +
    String.raw`|(?<dateC>${datePattern})\s*(?<weekdayC>${weekdayPattern})(?!${weekdayRangeAfter})` +
    String.raw`|(?<!${weekdayPattern}\s*${rangeMark}\s*)(?<weekdayB>${weekdayPattern})\s*[（(]\s*(?<dateB>${datePattern})\s*[）)]`,
  'g',
);

const dateOnly = new RegExp(`^${datePattern}$`);

/** 日期那天是一周里的第几天；不存在的日期（2026-02-30）为 undefined */
function dayOfWeek(date: string): number | undefined {
  const match = dateOnly.exec(date);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2] ?? match[4] ?? match[6]);
  const day = Number(match[3] ?? match[5] ?? match[7]);
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  if (
    value.getUTCFullYear() !== year ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    return undefined;
  }
  return value.getUTCDay();
}

/** 对不上的那几对写成给模型看的一句（记忆的三个工具、合并的工具共用） */
export function dateMismatchText(mismatches: DateMismatch[]): string {
  const pairs = mismatches
    .map(({ date, weekday, actual }) => `${date} 是周${actual}，不是${weekday}`)
    .join('；');
  return `内容中的日期与星期不一致：${pairs}，请核对后重新填写`;
}

/**
 * 内容里成对的日期和星期中对不上的那几对，按出现的先后；都对得上、没有成对的时为空。
 * 只有日期或只有星期的、没有年份的日期、不存在的日期都不看
 */
export function dateMismatches(content: string): DateMismatch[] {
  const mismatches: DateMismatch[] = [];
  for (const match of content.matchAll(pairPattern)) {
    const groups = match.groups!;
    const date = groups.dateA ?? groups.dateC ?? groups.dateB!;
    const weekday = groups.weekdayA ?? groups.weekdayC ?? groups.weekdayB!;
    const actual = dayOfWeek(date);
    if (actual === undefined || actual === weekdayIndex(weekday)) continue;
    // 实际的那天只要「周」后面的那个字（一到日）
    mismatches.push({ date, weekday, actual: weekdayNames[actual]!.slice(1) });
  }
  return mismatches;
}
