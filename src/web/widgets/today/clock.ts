/* 「现在是几点」：按服务器的时区（TodaySummary.timeZone）算钟面上的小时，不按浏览器的。
   时区名认不出（空的、拼错的）时退回浏览器的本地时区。 */
const formatters = new Map<string, Intl.DateTimeFormat | null>();
function formatter(timeZone: string): Intl.DateTimeFormat | null {
  if (!timeZone) return null;
  let f = formatters.get(timeZone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone, hour: '2-digit', hourCycle: 'h23' });
    } catch {
      f = null;
    }
    formatters.set(timeZone, f);
  }
  return f;
}

/** ms 这一刻在 timeZone 里是几点（0～23）。过了整点、过了 0 点都跟着钟面走 */
export function hourInZone(ms: number, timeZone: string): number {
  const f = formatter(timeZone);
  if (!f) return new Date(ms).getHours();
  const part = f.formatToParts(ms).find((p) => p.type === 'hour');
  const h = Number(part?.value);
  if (!Number.isFinite(h)) return new Date(ms).getHours();
  return h === 24 ? 0 : h;
}
