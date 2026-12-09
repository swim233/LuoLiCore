/* 「任务」全屏里算出来的几样，纯逻辑（画法在 Tasks.tsx 和它旁边的几个文件）：
   主栏的三节（定时、监听、已结束）、左栏按会话筛的列表（有进行中任务的会话、个数）、选中的会话还有没有。 */

/** 任务里用到的几个字段（数据是 TaskRow，测试里只给这几个） */
export interface TaskLike {
  id: number;
  monitor?: unknown;
  conversation: { id: string };
}

export interface Sections<T> {
  /** 进行中的定时任务，保持传进来的先后（按下次触发） */
  timed: T[];
  /** 进行中的监听任务，保持传进来的先后 */
  monitors: T[];
  /** 最近 30 天里结束的，保持传进来的先后（结束得晚的在前） */
  ended: T[];
}

/** 主栏的三节：conv 是左栏选的会话（null 是全部），三节都只留这个会话的；active、ended 的先后由调用的人排好（model/tasks.ts 的 activeTasks、endedTasks） */
export function sectionsOf<T extends TaskLike>(
  active: readonly T[],
  ended: readonly T[],
  conv: string | null,
): Sections<T> {
  const keep = (t: T) => conv === null || t.conversation.id === conv;
  const live = active.filter(keep);
  return {
    timed: live.filter((t) => !t.monitor),
    monitors: live.filter((t) => !!t.monitor),
    ended: ended.filter(keep),
  };
}

export interface ConvCount {
  id: string;
  /** 这个会话进行中的任务数 */
  count: number;
}

/** 左栏的列表：有进行中任务的会话和各自的个数，先后照会话列表（order，是会话 id 的先后）；
    会话列表里找不到的（会话被删了、任务还在），排在最后，照任务出现的先后 */
export function convCounts(active: readonly TaskLike[], order: readonly string[]): ConvCount[] {
  const counts = new Map<string, number>();
  for (const t of active) counts.set(t.conversation.id, (counts.get(t.conversation.id) ?? 0) + 1);
  const rank = new Map(order.map((id, i) => [id, i]));
  const known = [...counts.keys()].filter((id) => rank.has(id));
  const unknown = [...counts.keys()].filter((id) => !rank.has(id));
  known.sort((a, b) => rank.get(a)! - rank.get(b)!);
  return [...known, ...unknown].map((id) => ({ id, count: counts.get(id)! }));
}

/** 选中的会话还在左栏的列表里才算数；不在了（任务都结束了）是 null，也就是「全部」 */
export const resolveConv = (conv: string | null, rows: readonly ConvCount[]): string | null =>
  conv !== null && rows.some((r) => r.id === conv) ? conv : null;

/** 选中的任务还在（进行中的，或结束了还在最近 30 天里）才算数 */
export function resolveTask<T extends { id: number }>(
  sel: number | null,
  tasks: readonly T[],
): T | null {
  return sel === null ? null : (tasks.find((t) => t.id === sel) ?? null);
}
