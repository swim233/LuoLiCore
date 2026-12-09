/* 时间的写法，三种：
   - 短的（formatTime，列表行右上角：地方小、要的是大概什么时候）：今天的写时分（19:24），昨天的写「昨天」，更早的写月日（12-06），跨年的（不在今年）写年月日（2025-12-06）；
   - 带钟点的（formatTimeAt，时间线里的每一条：要看得出几点）：今天的写时分，昨天的写「昨天 21:05」，更早的写月日和时分（12-06 16:48），跨年的写年月日和时分（2025-12-06 16:48）。
   - 日期（formatDay，终端里换日的分隔：只有日期没有钟点）：今天写「今天」，昨天写「昨天」，更早写月日（12-06），跨年的写年月日（2025-12-06）。
   比今天晚的日子（还没到的）和更早的一样写。「今天」「昨天」按本地时间的日历算，不按过去了多少个小时。纯函数，不碰 DOM。 */
const pad = (n: number) => String(n).padStart(2, '0');

/** 两个日期之间隔了几个日历日（本地时间；a 比 b 早一天是 -1） */
function dayDiff(a: Date, b: Date): number {
  const da = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime();
  const db = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime();
  return Math.round((da - db) / 86_400_000);
}

/** 无效的时间（NaN、无效的 Date）：写成空串，不抛错 */
const invalid = (t: Date) => Number.isNaN(t.getTime());
/** 是不是有效的时间 */
export const validTime = (value: Date | number): boolean => !invalid(new Date(value));

/** 把时间写成界面上的样子（列表行右上角这样的短写法）；now 是「现在」（测试里给定，不写取当前时间）。时间无效时是空串 */
export function formatTime(value: Date | number, now: Date | number = Date.now()): string {
  return write(value, now, false);
}

/** 带钟点的写法（时间线里的消息、事件、分隔线用，每一条都要看得出几点）：和 formatTime 一样，只是昨天的写「昨天 21:05」、更早的写月日加时分、跨年的写年月日加时分，不丢钟点。时间无效时是空串 */
export function formatTimeAt(value: Date | number, now: Date | number = Date.now()): string {
  return write(value, now, true);
}

function write(value: Date | number, now: Date | number, clock: boolean): string {
  const t = new Date(value);
  const n = new Date(now);
  if (invalid(t) || invalid(n)) return '';
  const hm = `${pad(t.getHours())}:${pad(t.getMinutes())}`;
  const diff = dayDiff(t, n);
  if (diff === 0) return hm;
  if (diff === -1) return clock ? `昨天 ${hm}` : '昨天';
  const md = `${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  const date = t.getFullYear() === n.getFullYear() ? md : `${t.getFullYear()}-${md}`;
  return clock ? `${date} ${hm}` : date;
}

/** 日期的写法（终端里换日的分隔用，只有日期没有钟点）：今天「今天」、昨天「昨天」、更早的月日（12-06）、跨年的年月日（2025-12-06）；还没到的日子和更早的一样写。now 是「现在」（测试里给定）。时间无效时是空串 */
export function formatDay(value: Date | number, now: Date | number = Date.now()): string {
  const t = new Date(value);
  const n = new Date(now);
  if (invalid(t) || invalid(n)) return '';
  const diff = dayDiff(t, n);
  if (diff === 0) return '今天';
  if (diff === -1) return '昨天';
  const md = `${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
  return t.getFullYear() === n.getFullYear() ? md : `${t.getFullYear()}-${md}`;
}

/** 完整的日期（悬停时看）：年-月-日。时间无效时是空串 */
export function fullDay(value: Date | number): string {
  const t = new Date(value);
  if (invalid(t)) return '';
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
}

/** 完整的写法（悬停时看）：年-月-日 时:分:秒。时间无效时是空串 */
export function fullTime(value: Date | number): string {
  const t = new Date(value);
  if (invalid(t)) return '';
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
}
