/* 「任务」桌面卡片上算出来的几样，纯逻辑（画法在 TasksCard.tsx 和 TaskAgenda.tsx，样式在 styles/card-tasks.css）：
   下一个任务、之后的任务、还有多久的说法、顶上一排小标签的两头。 */

/** 任务里用到的几个字段（数据是 TaskRow，测试里只给这几个） */
export interface TaskLike {
  id: number;
  nextDueAt?: string;
  monitor?: unknown;
}
const dueOf = (t: TaskLike) => (t.nextDueAt ? Date.parse(t.nextDueAt) : Infinity);
/** 有约好的下次触发的（定时任务）；监听任务没有 */
const isScheduled = (t: Omit<TaskLike, 'id'>) => !t.monitor && !!t.nextDueAt;

interface TaskSplit<T> {
  /** 下一个任务：进行中的定时任务里下次触发最近的；没有定时任务时是第一个监听任务；一个任务都没有是 null */
  next: T | null;
  /** next 是定时任务（有下次触发的时刻，卡片上带「23 分钟后」的小标签）；不是的时候（只有监听任务）没有这枚标签 */
  scheduled: boolean;
  /** 除了 next 以外所有进行中的：先是定时任务，按下次触发从近到远（同一时刻按 id）；然后是监听任务，照给的先后 */
  after: T[];
}
export function splitTasks<T extends TaskLike>(active: readonly T[]): TaskSplit<T> {
  const scheduled = active.filter(isScheduled).sort((a, b) => dueOf(a) - dueOf(b) || a.id - b.id);
  const monitors = active.filter((t) => !isScheduled(t));
  if (scheduled.length)
    return { next: scheduled[0], scheduled: true, after: [...scheduled.slice(1), ...monitors] };
  return { next: monitors[0] ?? null, scheduled: false, after: monitors.slice(1) };
}

/** 还有多久的单位：不到 60 分钟写分钟，不到 48 小时写小时，再远写天 */
type UntilKind = 'min' | 'hour' | 'day';
interface Until {
  kind: UntilKind;
  n: number;
}
export const UNTIL_UNIT: Record<UntilKind, string> = {
  min: '分钟后',
  hour: '小时后',
  day: '天后',
};
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** 还有多久：不到 60 分钟写分钟（往上取整，最少 1），不到 48 小时写小时（往下取整），再远写天（往下取整） */
export function untilOf(dueMs: number, nowMs: number): Until {
  const ms = dueMs - nowMs;
  if (ms < HOUR) return { kind: 'min', n: Math.max(1, Math.ceil(ms / MIN)) };
  if (ms < 2 * DAY) return { kind: 'hour', n: Math.floor(ms / HOUR) };
  return { kind: 'day', n: Math.floor(ms / DAY) };
}
/** 下一个要触发的任务身上那枚小标签：「23 分钟后」「3 小时后」「5 天后」 */
export function untilText(dueMs: number, nowMs: number): string {
  const u = untilOf(dueMs, nowMs);
  return `${u.n} ${UNTIL_UNIT[u.kind]}`;
}

/** 周期那句分成能整段省掉的几段：在「 · 」和「，」前面切，分隔的符号跟着后面那一段走，拼起来还是原句 */
export const scheduleParts = (line: string): string[] => line.split(/(?= · |，)/);

/** 标题后面的小字「7 个」里的数：进行中的任务数。卡片和全屏都写；没有任务时没有（null） */
export function titleCount(active: readonly TaskLike[]): number | null {
  return active.length ? active.length : null;
}

/** 卡片顶上一排会话的小标签是横着滚的：两头还有没有被滚走的内容。start：左边还有（已经滚离了起点）；end：右边还有（没滚到头）。
    差不到 1 像素算到头（缩放下滚动位置是小数）。哪一头没有，那一头就不淡出，第一枚、最后一枚的外圈才完整 */
export function chipEdges(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { start: boolean; end: boolean } {
  return {
    start: scrollLeft > 1,
    end: scrollLeft + clientWidth < scrollWidth - 1,
  };
}
