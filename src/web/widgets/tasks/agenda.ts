import { daysFromToday, fmtDateTime } from '../../lib/zone';

/* 任务卡片（日程）：定时任务按触发的日子分组。纯逻辑，画法在 TaskAgenda.tsx。日子都按核心服务的时区（调用的人传 tz）。 */

interface Dated {
  id: number;
  nextDueAt?: string;
}
export interface DayGroup<T> {
  /** 比今天晚几天；已经过了触发的时刻、服务还没来得及处理的算今天（0） */
  key: number;
  /** 「今天」「明天」，再远的是「12-17 周三」（不是今年的带上年） */
  label: string;
  /** 这一天的任务，按触发的先后（同一时刻按 id） */
  items: T[];
}

function weekdayOf(ms: number, tz?: string): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', { weekday: 'short', timeZone: tz || undefined }).format(
      ms,
    );
  } catch {
    return new Intl.DateTimeFormat('zh-CN', { weekday: 'short' }).format(ms);
  }
}

/** 一组的名字：今天、明天，再远的写月-日加星期 */
export function dayLabel(ms: number, tz?: string, now = Date.now()): string {
  const diff = daysFromToday(ms, tz, now);
  if (diff <= 0) return '今天';
  if (diff === 1) return '明天';
  return `${fmtDateTime(ms, tz, now).split(' ')[0]} ${weekdayOf(ms, tz)}`;
}

/** 把定时任务按日子分组：从今天往后，没有任务的日子不出现 */
export function agendaDays<T extends Dated>(
  timed: readonly T[],
  tz?: string,
  now = Date.now(),
): DayGroup<T>[] {
  const due = (t: T) => (t.nextDueAt ? Date.parse(t.nextDueAt) : Infinity);
  const sorted = [...timed].sort((a, b) => due(a) - due(b) || a.id - b.id);
  const groups: DayGroup<T>[] = [];
  for (const t of sorted) {
    const ms = due(t);
    const key = Math.max(0, daysFromToday(ms, tz, now));
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(t);
    else groups.push({ key, label: dayLabel(ms, tz, now), items: [t] });
  }
  return groups;
}
