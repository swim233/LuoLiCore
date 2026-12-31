import type { TaskLike } from './groups';

/* 整页按会话筛选。纯逻辑 */

export interface ConvCount {
  id: string;
  /** 这个会话进行中的任务数 */
  count: number;
}

/** 有进行中任务的会话和各自的个数，先后照会话列表（order，是会话 id 的先后）；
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

/** 选的会话还有进行中的任务才算数；没有了是 null，也就是「全部」 */
export const resolveConv = (conv: string | null, rows: readonly ConvCount[]): string | null =>
  conv !== null && rows.some((r) => r.id === conv) ? conv : null;

/** 筛选下面那一块画的是哪个会话的、打开以后的第几份 */
export interface Sheet {
  conv: string | null;
  n: number;
}
/** 会话换了就是新的一份，里面的行不算新来的：手点的、选的会话没有任务了自己回到「全部」的都一样 */
export const sheetOf = (was: Sheet | null, conv: string | null): Sheet =>
  was && was.conv === conv ? was : { conv, n: was ? was.n + 1 : 0 };
