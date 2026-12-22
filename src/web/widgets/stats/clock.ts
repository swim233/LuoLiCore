/* 「现在是几点几分」：按核心服务的时区（TodaySummary.timeZone）算钟面上的时和分，不按浏览器的。
   时区名认不出（空的、拼错的）时退回浏览器的本地时区。 */
import { dateInZone } from '../../lib/date-in-zone';

export interface WallTime {
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatter(timeZone: string): Intl.DateTimeFormat | null {
  if (!timeZone) return null;
  let f = formatters.get(timeZone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
    } catch {
      f = null;
    }
    formatters.set(timeZone, f);
  }
  return f;
}

/** ms 这一刻在 timeZone 里的钟面时间（时 0～23、分 0～59）。过了整点、过了 0 点都跟着钟面走 */
export function clockInZone(ms: number, timeZone: string): WallTime {
  const f = formatter(timeZone);
  if (f) {
    const parts = f.formatToParts(ms);
    const h = Number(parts.find((p) => p.type === 'hour')?.value);
    const m = Number(parts.find((p) => p.type === 'minute')?.value);
    if (Number.isFinite(h) && Number.isFinite(m)) return { hour: h === 24 ? 0 : h, minute: m };
  }
  const d = new Date(ms);
  return { hour: d.getHours(), minute: d.getMinutes() };
}

/** 图和读数里的「现在」。date 是手上那份汇总的日期（YYYY-MM-DD，还没取到时是空串）。
    钟面已经到了下一天、汇总还是这一天时（nextDay），按这一天的 23:59 算：按钟面的 0 点算的话，这一天的柱子都成了还没到。
    时区改了以后钟面的日期比汇总的早时照钟面 */
export function wallNow(
  ms: number,
  timeZone: string,
  date: string,
): WallTime & { nextDay: boolean } {
  const today = date ? dateInZone(timeZone, ms) : null;
  if (today !== null && today > date) return { hour: 23, minute: 59, nextDay: true };
  return { ...clockInZone(ms, timeZone), nextDay: false };
}
