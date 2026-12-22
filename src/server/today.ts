/**
 * now 在 timeZone 里是哪一天（YYYY-MM-DD），以及那一天 0 点的时刻。
 * 0 点因夏令时不存在时（少数时区在 0 点拨钟），取那天最早的时刻。
 * 0 点出现两次时（夏令时结束时从 01:00 拨回 00:00）取哪一个看时区：比 UTC 快的（如 Asia/Gaza 的某些年份）取
 * 第二个，第一个 0 点到拨钟的那一小时算在前一天；不比 UTC 快的（如 America/Havana、Atlantic/Azores）取第一个，
 * 那一小时算在这一天。只影响极少数时区的那一天，不值得为统一它多绕一圈
 */
export function startOfDay(now: Date, timeZone: string): { date: string; since: Date } {
  const { year, month, day } = wallClock(now, timeZone);
  const midnightAsUtc = Date.UTC(year, month - 1, day);
  return { date: dateOf(midnightAsUtc), since: midnight(midnightAsUtc, timeZone) };
}

/** 某一天在 timeZone 里的 0 点（规矩见 startOfDay）；那一天用它的 0 点当成 UTC 时的毫秒数表示 */
function midnight(midnightAsUtc: number, timeZone: string): Date {
  // 先把当地 0 点当成 UTC，再减去那时的时差；时差在这一天里变过时再校正一次
  let since = midnightAsUtc - offset(midnightAsUtc, timeZone);
  since = midnightAsUtc - offset(since, timeZone);
  // 0 点被拨过去了：当地时间已经不是这一天的 0 点，退到这一天开始的那一刻
  const check = wallClock(new Date(since), timeZone);
  if (check.day !== new Date(midnightAsUtc).getUTCDate()) since += 3_600_000;
  return new Date(since);
}

/** timeZone 里的一天，从它的 0 点（含）到下一天的 0 点（不含） */
export type Day = { date: string; since: Date; until: Date };

/**
 * today（startOfDay 给的）以前的每一天，从 first 那一刻所在的那天起，从早到晚。相邻两天首尾相接，最后一天接着
 * today 的 0 点。从今天往回数，不看 first 的日期：0 点取第二个时，第一个 0 点之后的那一小时归前一天
 */
export function daysBefore(
  today: { date: string; since: Date },
  first: Date,
  timeZone: string,
): Day[] {
  const days: Day[] = [];
  let midnightAsUtc = Date.parse(today.date);
  let until = today.since;
  while (until > first) {
    midnightAsUtc -= 86_400_000;
    const since = midnight(midnightAsUtc, timeZone);
    days.push({ date: dateOf(midnightAsUtc), since, until });
    until = since;
  }
  return days.reverse();
}

/**
 * 一天按钟面小时分成的几段，从早到晚、首尾相接。夏令时重复的那一小时通常连在一起、是一段；0 点那一小时重复时
 * 可能一头一尾各有一段；被跳过的没有。每一刻钟看一次钟面：现在的时区和 UTC 都差一刻钟的整数倍
 */
export function hoursOf(
  { since, until }: Day,
  timeZone: string,
): Array<{ hour: number; since: Date; until: Date }> {
  const quarter = 15 * 60_000;
  const hours: ReturnType<typeof hoursOf> = [];
  for (let at = since.getTime(); at < until.getTime(); at += quarter) {
    const hour = wallHour(new Date(at), timeZone);
    const end = new Date(at + quarter);
    const last = hours.at(-1);
    if (last?.hour === hour) last.until = end;
    else hours.push({ hour, since: new Date(at), until: end });
  }
  return hours;
}

/**
 * at 在 timeZone 里的钟面小时（0～23）。夏令时结束、钟面小时出现两次时，两段给出同一个数；
 * 夏令时开始时被跳过的那一小时不会出现
 */
export function wallHour(at: Date, timeZone: string): number {
  return wallClock(at, timeZone).hour;
}

/**
 * at 在 timeZone 里的钟面 5 分钟段（0～287）：钟面小时 × 12 加钟面分钟 ÷ 5 取整。夏令时的规矩同 wallHour：
 * 钟面时间出现两次的那一段给出同样的数，被跳过的那一段不会出现
 */
export function wallSlot(at: Date, timeZone: string): number {
  const { hour, minute } = wallClock(at, timeZone);
  return hour * 12 + Math.floor(minute / 5);
}

type WallClock = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

/** 某时刻在 timeZone 里的钟面时间 */
function wallClock(at: Date, timeZone: string): WallClock {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, format);
  }
  const parts = format.formatToParts(at);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  };
}

/** timeZone 在某时刻比 UTC 快多少毫秒 */
function offset(at: number, timeZone: string): number {
  const wall = wallClock(new Date(at), timeZone);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/** YYYY-MM-DD */
function dateOf(midnightAsUtc: number): string {
  return new Date(midnightAsUtc).toISOString().slice(0, 10);
}
