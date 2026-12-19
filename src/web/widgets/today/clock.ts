/* 「现在是几点几分」：按核心服务的时区（TodaySummary.timeZone）算钟面上的时和分，不按浏览器的。
   时区名认不出（空的、拼错的）时退回浏览器的本地时区。 */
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
