import { weekdayNames, type TaskSchedule } from '../../core/index.js';
import { weekdayIndex, weekdayPattern } from '../weekdays.js';

// 任务的时间（ADR-0010）：都按服务器的时区，即进程的本地时区（Date 的本地时间）。纯函数；
// 测试里固定 TZ。夏令时这类本地时间不存在或重复的情况跟着 Date 走，不另外处理

/** 一次性任务最远能约到几年后 */
export const maxYearsAhead = 1;

/** 周期任务的种类，加上一次性的：建任务工具的 kind */
export const scheduleKinds = ['once', 'daily', 'weekdays', 'weekly', 'monthly'] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];

/** 建任务工具给的时间（参数写平：一个种类加几个可选的字段，组合在 scheduleFrom 里检查） */
export type ScheduleInput = {
  kind: ScheduleKind;
  /** once：本地时刻 YYYY-MM-DD HH:mm，后面可以带星期（见 parseAt） */
  at?: string;
  /** 周期的：HH:mm */
  time?: string;
  /** weekly：1–7，1 是周一 */
  weekday?: number;
  /** monthly：1–31 */
  day?: number;
  /** 周期的，可选：YYYY-MM-DD，含这一天 */
  until?: string;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** 本地时间 YYYY-MM-DD HH:mm（<message> 的 time 去掉末尾的星期） */
export function formatLocal(date: Date): string {
  return `${localDate(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 本地时间 YYYY-MM-DD HH:mm（周二） */
export function formatDue(date: Date): string {
  return `${formatLocal(date)}（${weekdayNames[date.getDay()]}）`;
}

/** 本地时间 MM-DD HH:mm */
export function formatShort(date: Date): string {
  return formatLocal(date).slice(5);
}

/** 本地日期 YYYY-MM-DD */
function localDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

/** 年月日在范围里（月 1–12，日不超过那个月的天数） */
function validDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month - 1);
}

/** HH:mm（时可以是一位）→ 两位的 HH:mm；不对时 undefined */
export function parseClock(text: string): string | undefined {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return undefined;
  return `${pad(hour)}:${pad(minute)}`;
}

/** YYYY-MM-DD HH:mm（中间的空格也可以是 T）→ 本地时间；格式不对、日期不存在时 undefined */
export function parseLocalTime(text: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}:\d{2})$/.exec(text.trim());
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const clock = parseClock(match[4]!);
  if (!clock || !validDate(year, month, day)) return undefined;
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  return new Date(year, month - 1, day, hour, minute);
}

// at 末尾带着的星期：空格加星期（照 <message> 的 time 抄来的写法），或括号里的星期（任务结果里的写法，
// 全角、半角括号都认）
const atWeekday = new RegExp(
  String.raw`^(.*?)(?:\s+(${weekdayPattern})|\s*[（(]\s*(${weekdayPattern})\s*[）)])$`,
);

/**
 * 一次性任务的 at：YYYY-MM-DD HH:mm（见 parseLocalTime），后面可以带星期：`2026-12-06 09:00 周六`、
 * `2026-12-06 09:00（周六）`。星期的说法同记忆的日期核对（周、星期、礼拜加一到日，天也是周日）。
 * 给出时刻、写的那一天（YYYY-MM-DD，原样）和带着的星期（原样，没带时没有）；格式不对、日期不存在、
 * 星期后面还有别的字时 undefined。星期对不对得上由调用方核对
 */
export function parseAt(text: string): { at: Date; date: string; weekday?: string } | undefined {
  const trimmed = text.trim();
  const match = atWeekday.exec(trimmed);
  const base = match ? match[1]! : trimmed;
  const at = parseLocalTime(base);
  if (!at) return undefined;
  const weekday = match ? (match[2] ?? match[3]) : undefined;
  return { at, date: base.trim().slice(0, 10), ...(weekday === undefined ? {} : { weekday }) };
}

/** 公历里这一天（YYYY-MM-DD）是一周里的第几天：0 是周日，同 Date 的 getDay；不看时区 */
function dayOfWeek(date: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const value = new Date(0);
  value.setUTCFullYear(year, month - 1, day);
  return value.getUTCDay();
}

/** YYYY-MM-DD → 那一天本地的 23:59:59.999（截止日期含这一天）；不对时 undefined */
export function endOfLocalDay(text: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (!validDate(year, month, day)) return undefined;
  return new Date(year, month - 1, day, 23, 59, 59, 999);
}

/**
 * 截止日期（YYYY-MM-DD，含当天）换成要存的截止时刻：那一天本地的 23:59:59.999（ISO）。格式不对、
 * 日期不存在、已经过了时 error 说明哪里不对（给模型看）。周期任务、监听任务共用
 */
export function untilFrom(
  text: string,
  now: Date,
): { ok: true; until: string } | { ok: false; error: string } {
  const end = endOfLocalDay(text);
  if (!end) {
    return { ok: false, error: 'until 的格式有误：应写作 2026-12-31（含当天，日期须存在）' };
  }
  if (end.getTime() < now.getTime()) {
    return { ok: false, error: `截止日期已过（当前时间 ${formatDue(now)}）` };
  }
  return { ok: true, until: end.toISOString() };
}

/** 存着的截止时刻是本地的哪一天：YYYY-MM-DD */
export function untilDay(until: string): string {
  return localDate(new Date(until));
}

/** 截止日期的一句人话：「到 12-31 为止」，和 now 不在同一年时写上年份。周期任务、监听任务共用 */
export function untilText(until: string, now: Date): string {
  const day = untilDay(until);
  return `到 ${new Date(until).getFullYear() === now.getFullYear() ? day.slice(5) : day} 为止`;
}

/** ISO 的星期：1 是周一，7 是周日 */
function isoWeekday(date: Date): number {
  return date.getDay() === 0 ? 7 : date.getDay();
}

/** 按时间到点的任务（一次性的、周期的）；监听任务没有约好的时刻 */
export type TimedSchedule = Exclude<TaskSchedule, { kind: 'monitor' }>;

/**
 * 定时任务的处理方式（工具的 mode）：reply 触发回复（回复一律发出），decide 自行决定（回了约定的标记时
 * 不发出、不写入，同「自行决定」的监听任务）
 */
export const taskModes = ['reply', 'decide'] as const;
export type TaskMode = (typeof taskModes)[number];

/**
 * 定时任务存着的处理方式：只在自行决定时存 mode，没有时是触发回复（库里以前的任务都没有）。监听任务的
 * 处理方式写在描述里，不看这里，一律当 reply
 */
export function modeOf(schedule: TaskSchedule): TaskMode {
  return schedule.kind !== 'monitor' && schedule.mode === 'decide' ? 'decide' : 'reply';
}

/** 定时任务换上处理方式：decide 时写上 mode，reply 时去掉 */
export function withMode(schedule: TimedSchedule, mode: TaskMode): TimedSchedule {
  const copy = { ...schedule };
  delete copy.mode;
  return mode === 'decide' ? { ...copy, mode: 'decide' } : copy;
}

/** 周期任务在这一天（本地日期）到不到点 */
function onDay(schedule: Exclude<TimedSchedule, { kind: 'once' }>, day: Date): boolean {
  switch (schedule.kind) {
    case 'daily':
      return true;
    case 'weekdays':
      return isoWeekday(day) <= 5;
    case 'weekly':
      return isoWeekday(day) === schedule.weekday;
    case 'monthly':
      // 那个月没有这一天（如 31 号碰上 2 月）时，在那个月的最后一天
      return (
        day.getDate() === Math.min(schedule.day, daysInMonth(day.getFullYear(), day.getMonth()))
      );
    default:
      return false;
  }
}

/**
 * 在 after 之后（不含）第一次到点的时刻。一次性的：at 还没到时就是它，否则没有。
 * 周期的：从 after 那一天起往后找第一个到点的日子，取那天的 time；晚于截止（until）时没有，
 * 任务就该完成了。不认识的种类、监听任务（没有约好的时刻）没有
 */
export function nextDue(schedule: TaskSchedule, after: Date): Date | undefined {
  if (schedule.kind === 'once') {
    const at = new Date(schedule.at);
    return at.getTime() > after.getTime() ? at : undefined;
  }
  if (schedule.kind === 'monitor') return undefined;
  const clock = parseClock(schedule.time);
  if (!clock) return undefined;
  const [hour, minute] = clock.split(':').map(Number) as [number, number];
  const until = schedule.until === undefined ? undefined : Date.parse(schedule.until);
  // 最长的间隔是每月几号：一个多月；多看几天也无妨
  for (let offset = 0; offset <= 400; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
    if (!onDay(schedule, day)) continue;
    const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
    if (candidate.getTime() <= after.getTime()) continue;
    if (until !== undefined && candidate.getTime() > until) return undefined;
    return candidate;
  }
  return undefined;
}

/** 多久查一次的说法：每 10 分钟、每 2 小时、每 1 天；不是正整数时不写 */
export function everyText(minutes: unknown): string | undefined {
  if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes <= 0)
    return undefined;
  if (minutes % 1440 === 0) return `每 ${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`;
  return `每 ${minutes} 分钟`;
}

/**
 * 一句人话的周期：「一次性」「每天 08:00」「每个工作日 08:00，到 12-31 为止」「每周二 20:00」
 * 「每月 31 号 10:00」。截止日期和 now 同一年时只写月日。监听任务是「每 10 分钟执行一次」
 * （带服务、接口名称的那一行由监听那边写）
 */
export function describeSchedule(schedule: TaskSchedule, now: Date): string {
  if (schedule.kind === 'once') return '一次性';
  if (schedule.kind === 'monitor') {
    const every = everyText(schedule.monitor.interval_minutes);
    return every ? `${every}执行一次` : '监听任务';
  }
  const base = (() => {
    switch (schedule.kind) {
      case 'daily':
        return `每天 ${schedule.time}`;
      case 'weekdays':
        return `每个工作日 ${schedule.time}`;
      case 'weekly':
        return `每${weekdayNames[schedule.weekday % 7] ?? `周${schedule.weekday}`} ${schedule.time}`;
      case 'monthly':
        return `每月 ${schedule.day} 号 ${schedule.time}`;
      default:
        return '周期任务';
    }
  })();
  if (schedule.until === undefined) return base;
  return `${base}，${untilText(schedule.until, now)}`;
}

/**
 * 建任务工具给的时间换成要存的 schedule，连同第一次到点。组合不对、超出范围、at 带的星期和日期对不上、
 * 时刻已经过了、晚于一年后、截止日期已经过了时，error 说明哪里不对（给模型看）。处理方式不在这里，
 * 由调用方另外换上（withMode）
 */
export function scheduleFrom(
  input: ScheduleInput,
  now: Date,
): { ok: true; schedule: TimedSchedule; next: Date } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error });
  const given = (value: string | number | undefined) => value !== undefined && value !== '';
  const nowText = `当前时间 ${formatDue(now)}`;

  if (input.kind === 'once') {
    const extra = (['time', 'weekday', 'day', 'until'] as const).filter((key) => given(input[key]));
    if (extra.length > 0) {
      return fail(`一次性任务只需填写 at，无需填写 ${extra.join('、')}`);
    }
    if (!given(input.at)) return fail('一次性任务须填写 at：触发的时刻，如 2026-11-10 09:00');
    const parsed = parseAt(input.at!);
    if (!parsed) {
      return fail('at 的格式有误：应写作 2026-11-10 09:00（按服务器的时区，日期须存在）');
    }
    const { at, date, weekday } = parsed;
    // 带了星期就核对，排在「已过」「一年后」前面：日子都没对上时先说这个
    if (weekday !== undefined) {
      const actual = dayOfWeek(date);
      if (actual !== weekdayIndex(weekday)) {
        return fail(
          `at 的日期与星期不一致：${date} 是${weekdayNames[actual]}，不是${weekday}，请核对后重新填写`,
        );
      }
    }
    if (at.getTime() <= now.getTime()) return fail(`此时刻已过（${nowText}）`);
    const latest = new Date(now);
    latest.setFullYear(latest.getFullYear() + maxYearsAhead);
    if (at.getTime() > latest.getTime()) {
      return fail(`最长只能设到一年后（${formatLocal(latest)}）`);
    }
    return { ok: true, schedule: { kind: 'once', at: at.toISOString() }, next: at };
  }

  if (given(input.at)) return fail('周期任务无需填写 at，触发的时刻填在 time 里（HH:mm）');
  if (!given(input.time)) return fail('周期任务须填写 time：每次触发的时刻，如 08:00');
  const time = parseClock(input.time!);
  if (!time) return fail('time 的格式有误：应写作 HH:mm，如 08:00');
  if (input.kind !== 'weekly' && given(input.weekday)) return fail('weekday 仅用于 weekly');
  if (input.kind !== 'monthly' && given(input.day)) return fail('day 仅用于 monthly');

  let until: string | undefined;
  if (given(input.until)) {
    const parsed = untilFrom(input.until!, now);
    if (!parsed.ok) return parsed;
    until = parsed.until;
  }
  const limit = until === undefined ? {} : { until };

  let schedule: TimedSchedule;
  switch (input.kind) {
    case 'daily':
    case 'weekdays':
      schedule = { kind: input.kind, time, ...limit };
      break;
    case 'weekly': {
      const weekday = input.weekday;
      if (weekday === undefined) return fail('weekly 须填写 weekday：1–7，1 为周一，7 为周日');
      if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) {
        return fail('weekday 只能是 1–7 的整数：1 为周一，7 为周日');
      }
      schedule = { kind: 'weekly', weekday, time, ...limit };
      break;
    }
    case 'monthly': {
      const day = input.day;
      if (day === undefined) return fail('monthly 须填写 day：1–31');
      if (!Number.isInteger(day) || day < 1 || day > 31) return fail('day 只能是 1–31 的整数');
      schedule = { kind: 'monthly', day, time, ...limit };
      break;
    }
    default:
      return fail('kind 只能是 once、daily、weekdays、weekly、monthly');
  }
  const next = nextDue(schedule, now);
  if (!next) return fail(`截止日期之前已没有可触发的时间（${nowText}）`);
  return { ok: true, schedule, next };
}
