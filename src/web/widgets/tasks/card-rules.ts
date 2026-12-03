import { fmtClockIn } from '../../lib/zone';
import { dueClockText } from '../../model/tasks';

/* 「任务」桌面卡片上算出来的几样，纯逻辑（画法在 TasksCard.tsx，样式在 styles/tasks-card.css）：
   下一个任务、之后的任务、大字（还有多久）、刻度（最后一小时，一分钟一格）、刻度下面一行的钟点、小形态底下那行小字。
   时间都按服务器的时区（调用的人传 tz）。 */

/** 任务里用到的几个字段（数据是 TaskRow，测试里只给这几个） */
export interface TaskLike {
  id: number;
  nextDueAt?: string;
  monitor?: unknown;
}
const dueOf = (t: TaskLike) => (t.nextDueAt ? Date.parse(t.nextDueAt) : Infinity);
/** 有约好的下次触发的（定时任务）；监听任务没有 */
const isScheduled = (t: Omit<TaskLike, 'id'>) => !t.monitor && !!t.nextDueAt;

export interface TaskSplit<T> {
  /** 下一个任务：进行中的定时任务里下次触发最近的；没有定时任务时是第一个监听任务；一个任务都没有是 null */
  next: T | null;
  /** next 是定时任务（有触发的时刻，大字是还有多久）；不是的时候大字是任务的个数 */
  scheduled: boolean;
  /** 之后的任务（时间线）：除了 next 以外所有进行中的：先是定时任务，按下次触发从近到远（同一时刻按 id）；然后是监听任务，照给的先后 */
  after: T[];
}
export function splitTasks<T extends TaskLike>(active: readonly T[]): TaskSplit<T> {
  const scheduled = active.filter(isScheduled).sort((a, b) => dueOf(a) - dueOf(b) || a.id - b.id);
  const monitors = active.filter((t) => !isScheduled(t));
  if (scheduled.length)
    return { next: scheduled[0], scheduled: true, after: [...scheduled.slice(1), ...monitors] };
  return { next: monitors[0] ?? null, scheduled: false, after: monitors.slice(1) };
}

/** 大字：还有多久（分钟、小时、天），或者没有定时任务时的任务个数 */
export type HeroKind = 'min' | 'hour' | 'day' | 'count';
export interface HeroFace {
  kind: HeroKind;
  n: number;
}
export const HERO_UNIT: Record<HeroKind, string> = {
  min: '分钟后',
  hour: '小时后',
  day: '天后',
  count: '个任务',
};
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 还有多久：不到 60 分钟写分钟（往上取整，最少 1），不到 48 小时写小时（往下取整），再远写天（往下取整） */
export function untilOf(dueMs: number, nowMs: number): HeroFace {
  const ms = dueMs - nowMs;
  if (ms < HOUR) return { kind: 'min', n: Math.max(1, Math.ceil(ms / MIN)) };
  if (ms < 2 * DAY) return { kind: 'hour', n: Math.floor(ms / HOUR) };
  return { kind: 'day', n: Math.floor(ms / DAY) };
}
export function heroOf(split: TaskSplit<TaskLike>, total: number, nowMs: number): HeroFace {
  if (split.scheduled && split.next?.nextDueAt)
    return untilOf(Date.parse(split.next.nextDueAt), nowMs);
  return { kind: 'count', n: total };
}

/** 刻度：触发前的最后一小时，60 格，一分钟一格 */
export const TICKS = 60;
export interface Ticks {
  /** 走过的格子数（前 walked 格是走过的） */
  walked: number;
  /** 「现在」那一格的序号；离触发超过一小时时没有（60 格全暗） */
  head: number | null;
}
/** 离触发还有 m 分钟（往上取整，最少 1）：m ≤ 60 时前 60 − m 格是走过的，接着的一格是现在；更远的全暗 */
export function ticksOf(dueMs: number, nowMs: number): Ticks {
  const m = Math.max(1, Math.ceil((dueMs - nowMs) / MIN));
  if (m > TICKS) return { walked: 0, head: null };
  return { walked: TICKS - m, head: TICKS - m };
}

/** 刻度下面一行等宽的小字：那一小时开始的钟点、「现在 19:39」、触发的钟点；离触发超过一小时时只有最后一个 */
export interface Stamps {
  start?: string;
  now?: string;
  end: string;
}
export function stampsOf(dueMs: number, nowMs: number, tz?: string): Stamps {
  const end = dueClockText(dueMs, tz, nowMs);
  if (ticksOf(dueMs, nowMs).head === null) return { end };
  return {
    start: fmtClockIn(dueMs - HOUR, tz),
    now: `现在 ${fmtClockIn(nowMs, tz)}`,
    end,
  };
}

/** 下一个任务那一行的钟点：定时任务写触发的钟点（今天只写钟点，别的天带日期），监听任务写「监听」 */
export const MONITOR_LABEL = '监听';
export function nextLabel(
  next: { nextDueAt?: string; monitor?: unknown },
  nowMs: number,
  tz?: string,
): string {
  if (isScheduled(next)) return dueClockText(Date.parse(next.nextDueAt!), tz, nowMs);
  return MONITOR_LABEL;
}

/** 小形态底下那行小字：「之后还有 14 个」，有执行失败的监听任务时后面接「 · 1 个监听执行失败」（这一截用红）；都没有时是 null（这一行不出）。
    之后没有别的任务、只有执行失败的：只写执行失败那一截 */
export interface AfterLine {
  rest: string | null;
  bad: string | null;
}
export function afterLine(after: number, failing: number): AfterLine | null {
  const rest = after > 0 ? `之后还有 ${after} 个` : null;
  const bad = failing > 0 ? `${failing} 个监听执行失败` : null;
  return rest || bad ? { rest, bad } : null;
}

/** 标题后面的小字「7 个」里的数：进行中的任务数。桌面卡片的小形态不写（标题只有「任务」），大字就是个数（只有监听任务）时也不写，免得同一个数说两遍；
    大形态里大字是还有多久时写；全屏照旧写。没有任务时没有（null） */
export function titleCount(
  active: readonly TaskLike[],
  form: 'small' | 'large',
  full: boolean,
): number | null {
  if (!active.length) return null;
  if (!full && (form === 'small' || !splitTasks(active).scheduled)) return null;
  return active.length;
}
