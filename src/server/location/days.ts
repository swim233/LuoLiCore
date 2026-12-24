import { endOfLocalDay, formatLocal } from '../tasks/schedule.js';
import { noRecordMs, sameStayMs, type Stay } from './stays.js';

// 把停留分到各天（ADR-0041）：一天从本机时区的 0 点算起，跨天的各天各写一段，空了很久的写成没有记录。纯函数

const iso = (ms: number) => new Date(ms).toISOString();
/** 本机时区的 YYYY-MM-DD */
export const dateOf = (date: Date) => formatLocal(date).slice(0, 10);
/** 本机时区里那一天过几天以后的 0 点 */
const dayStart = (date: Date, later = 0) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + later);

/** YYYY-MM-DD → 那一天的 0 点；不对、没有这一天时 undefined */
export function parseDay(text: string): Date | undefined {
  const end = endOfLocalDay(text);
  return end && dayStart(end);
}
/** 从 from 那天到 to 那天，含首尾有几天 */
export const daysBetween = (from: Date, to: Date) =>
  Math.round((dayStart(to).getTime() - dayStart(from).getTime()) / 86_400_000) + 1;

/** 一天里的一段：stay 在一处停留，none 没有记录 */
export type DayPart = {
  /** ISO，只到这一天的 0 点、24 点为止，今天的最晚到现在 */
  start: string;
  end: string;
  /** 0 点以前就开始了 */
  before: boolean;
  /** 到 24 点还没有完；今天的是到现在还没有完 */
  after: boolean;
} & ({ type: 'none' } | ({ type: 'stay' } & Omit<Stay, 'start' | 'end'>));

export type Day = {
  /** YYYY-MM-DD */
  date: string;
  /** 照先后。两段之间空着的是在路上，不到 3 小时。今天还没有、以后的日子是空的 */
  parts: DayPart[];
};

/** 时间线上的一段，时间是毫秒；没有 stay 的是没有记录。end 是无限大时说明到现在还没有完 */
type Span = { start: number; end: number; stay?: Stay };

function spansOf(stays: readonly Stay[], stillThere: boolean, now: number): Span[] {
  const spans: Span[] = [];
  let until = -Infinity;
  for (const stay of stays) {
    const [start, end] = [Date.parse(stay.start), Date.parse(stay.end)];
    if (start - until >= noRecordMs) spans.push({ start: until, end: start });
    spans.push({ start, end, stay });
    until = end;
  }
  const last = spans.at(-1);
  if (last && stillThere && now - until <= sameStayMs) last.end = Infinity;
  else if (now - until >= noRecordMs) spans.push({ start: until, end: Infinity });
  return spans;
}

/**
 * 从 from 那天到 to 那天，各天有哪几段。stays 是全部的停留，从早到晚；stillThere 是照最后一个点看还在最后一条那里，没有过太久
 * 时算到现在还在
 */
export function daysOf(
  { stays, stillThere }: { stays: readonly Stay[]; stillThere: boolean },
  from: Date,
  to: Date,
  now: Date,
): Day[] {
  const spans = spansOf(stays, stillThere, now.getTime());
  const days: Day[] = [];
  for (let day = dayStart(from); day <= to; day = dayStart(day, 1)) {
    const [first, next] = [day.getTime(), dayStart(day, 1).getTime()];
    const parts: DayPart[] = [];
    // 今天的只到现在，以后的日子什么都没有
    const upTo = Math.min(next, now.getTime());
    for (const { start, end, stay } of first < now.getTime() ? spans : []) {
      if (start >= next || (end <= first && start < first)) continue;
      const part = {
        start: iso(Math.max(start, first)),
        end: iso(Math.min(end, Math.max(upTo, start))),
        before: start < first,
        after: end >= next,
      };
      parts.push(stay ? { ...stay, type: 'stay', ...part } : { type: 'none', ...part });
    }
    days.push({ date: dateOf(day), parts });
  }
  return days;
}
