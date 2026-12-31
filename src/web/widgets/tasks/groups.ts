import { daysFromToday, fmtDateTime } from '../../lib/zone';

/* 进行中的任务怎么分组。纯逻辑：卡片一列排完，整页有日子的一组放左边、别的放右边。日子都按核心服务的时区（调用的人传 tz） */

export interface TaskLike {
  id: number;
  nextDueAt?: string;
  monitor?: unknown;
  conversation: { id: string };
}
/** 有哪几组、从上到下的次序。加一组只改这里；dated 是有下次触发、按日子再分的 */
const GROUPS: readonly {
  key: string;
  label: string;
  dated: boolean;
  has(t: Pick<TaskLike, 'monitor'>): boolean;
}[] = [
  { key: 'timed', label: '定时', dated: true, has: (t) => !t.monitor },
  { key: 'watch', label: '监听', dated: false, has: (t) => !!t.monitor },
];

export interface TaskGroup<T> {
  key: string;
  label: string;
  dated: boolean;
  tasks: T[];
}
/** 每一组都在，没有任务的是空的；组里的先后照传进来的。conv 是只看哪个会话的（null 是全部） */
export const groupTasks = <T extends TaskLike>(
  tasks: readonly T[],
  conv: string | null = null,
): TaskGroup<T>[] =>
  GROUPS.map(({ key, label, dated, has }) => ({
    key,
    label,
    dated,
    tasks: tasks.filter((t) => has(t) && (conv === null || t.conversation.id === conv)),
  }));

/** 列表里的一格：一个小标题，或一个任务。key 变了就是另一格：旧的收起来、新的长出来 */
export type Slot<T> =
  | { key: string; group: string; label: string }
  | { key: string; group: string; task: T; today: boolean };

/** 有日子的一组：「今天」「明天」「12-17 周三」（不是今年的带上年）下面各是那天的任务，没有任务的日子不出现。
    过了触发的时刻、服务还没来得及处理的算今天 */
export function daySlots<T extends TaskLike>(
  { key: group, tasks }: TaskGroup<T>,
  tz: string | undefined,
  now: number,
): Slot<T>[] {
  const due = (t: T) => (t.nextDueAt ? Math.max(Date.parse(t.nextDueAt), now) : now);
  const dayOf = (ms: number) => daysFromToday(ms, tz, 0); // 从 1970 年 1 月 1 日数起，过了零点不变
  const out: Slot<T>[] = [];
  let last = NaN;
  for (const task of [...tasks].sort((a, b) => due(a) - due(b) || a.id - b.id)) {
    const day = dayOf(due(task));
    if (day !== last) out.push({ key: `d${day}`, group, label: dayLabel(due(task), tz, now) });
    last = day;
    out.push({ key: `${task.id}@${day}`, group, task, today: day === dayOf(now) });
  }
  return out;
}
/** 没有日子的一组，照原来的先后 */
export const plainSlots = <T extends TaskLike>({ key: group, tasks }: TaskGroup<T>): Slot<T>[] =>
  tasks.map((task) => ({ key: String(task.id), group, task, today: false }));

export function dayLabel(ms: number, tz: string | undefined, now: number): string {
  const diff = daysFromToday(ms, tz, now);
  if (diff <= 0) return '今天';
  if (diff === 1) return '明天';
  return `${fmtDateTime(ms, tz, now).split(' ')[0]} ${weekdayOf(ms, tz)}`;
}
function weekdayOf(ms: number, tz?: string): string {
  const of = (timeZone?: string) =>
    new Intl.DateTimeFormat('zh-CN', { weekday: 'short', timeZone }).format(ms);
  try {
    return of(tz || undefined);
  } catch {
    return of();
  }
}

/** 从卡片打开整页时哪几行飞过去：整行都露着的里面，占多数的那一组（一样多的取靠上的）。
    两组在整页里一左一右，一起飞会在半路交叉 */
export function flyingOf<T extends { group: string }>(shown: readonly T[]): T[] {
  const count = new Map<string, number>();
  for (const { group } of shown) count.set(group, (count.get(group) ?? 0) + 1);
  const most = Math.max(...count.values());
  const pick = [...count.keys()].find((g) => count.get(g) === most);
  return shown.filter((s) => s.group === pick);
}
