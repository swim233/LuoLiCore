import { weekdayNames } from '../core/index.js';

// 认她写的星期：记忆的日期核对（memories/dates.ts）、一次性任务的 at（tasks/schedule.ts）共用这一份。
// 星期的写法（周日……周六）在核心里只有一份（weekdayNames）

/** 写法里的一个星期：周、星期、礼拜，加一二三四五六日天（天也是周日） */
export const weekdayPattern = String.raw`(?:周|星期|礼拜)[一二三四五六日天]`;

/** 写的星期（照 weekdayPattern 认出来的）是一周里的第几天：0 是周日，同 Date 的 getDay */
export function weekdayIndex(weekday: string): number {
  const char = weekday.at(-1)!;
  return char === '天' ? 0 : weekdayNames.findIndex((name) => name.at(-1) === char);
}
