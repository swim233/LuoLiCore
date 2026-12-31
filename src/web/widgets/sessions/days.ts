import { dayKey } from '../now/term-days';

/* 时间线里换日的一行放在哪 */

/** 这一条前面要不要放：比前面的晚了一天，或者是全部消息里的第一条。更早的还没取到时第一条不放，不知道它是不是那天的头一条；
    时间无效的、比前面的还早的（段的开始时间会差几毫秒）跟着前面的 */
export function startsDay(at: number, prev: number | undefined, hasMore: boolean): boolean {
  if (Number.isNaN(at)) return false;
  return prev === undefined ? !hasMore : dayKey(at) > dayKey(prev);
}
/** 换日那一行的键：同一天只有一行，取回更早的以后还是它 */
export const dayId = (at: number) => `day-${dayKey(at)}`;
