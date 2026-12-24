/* 右栏（RelatedCol）里不碰界面的几条规矩：任务的排法、「最近一次回复」取哪个时间、记忆页露出修改框时滚多少。 */

/** 任务的次序：定时的在前、监听的在后；各自保持传进来的次序（传进来的已经按下次触发排过） */
export function scheduledFirst<T extends { monitor?: unknown }>(tasks: readonly T[]): T[] {
  return [...tasks.filter((t) => !t.monitor), ...tasks.filter((t) => t.monitor)];
}

interface ReplyEvidence {
  /** 这个会话最后一条消息的预览（会话那一行带的）；没有消息时没有 */
  last?: { role: 'user' | 'assistant'; createdAt: string; event?: unknown };
  /** 已经取到的消息（可能只是最近的一批） */
  loaded: readonly { role: 'user' | 'assistant'; createdAt: string; event?: boolean }[];
  /** 状态里记着的上次回复（所有会话里最近的那一次）：在哪个会话、什么时候（毫秒，没有为 0） */
  statusConv: string | null;
  statusAt: number;
  convId: string;
}

/** 这个会话最近一次回复的时间（毫秒）。服务没有单独给这一项，从手上有的里面取最晚的：会话的最后一条消息是洛璃的回复、
    已经取到的消息里最后一条洛璃的回复、状态里记着的上次回复（是这个会话的）。一个都没有（没回复过，或回复都在没取到的更早的消息里）是 null */
export function lastReplyAt(e: ReplyEvidence): number | null {
  const times: number[] = [];
  if (e.last && e.last.role === 'assistant' && !e.last.event)
    times.push(Date.parse(e.last.createdAt));
  for (let i = e.loaded.length - 1; i >= 0; i--) {
    const r = e.loaded[i];
    if (r.role === 'assistant' && !r.event) {
      times.push(Date.parse(r.createdAt));
      break;
    }
  }
  if (e.statusConv === e.convId && e.statusAt > 0) times.push(e.statusAt);
  const valid = times.filter((t) => !Number.isNaN(t));
  return valid.length ? Math.max(...valid) : null;
}

/** 纵向的一段：getBoundingClientRect 的上下边 */
interface Span {
  top: number;
  bottom: number;
}

/**
 * 让 el 露出来，列表要滚多少（px，正的往下，0 是不用滚）。view 是列表的可视区，pad 是它的上下内边距（露出来指落在内边距以里）。
 * onlyInView：el 整个在可视区外面时不滚——人已经翻去别处看了，别处的改动不该把列表拉回来
 */
export function revealBy(
  el: Span,
  view: Span,
  pad: { top: number; bottom: number },
  onlyInView = false,
): number {
  if (onlyInView && (el.bottom <= view.top || el.top >= view.bottom)) return 0;
  const top = view.top + pad.top;
  const bottom = view.bottom - pad.bottom;
  if (el.bottom > bottom) return el.bottom - bottom + 8;
  if (el.top < top) return el.top - top - 8;
  return 0;
}
