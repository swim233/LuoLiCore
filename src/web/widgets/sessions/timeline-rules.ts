/* 时间线里「停在哪里」的规矩（纯逻辑，不碰界面）：打开时停在哪、卡片和全屏之间位置怎么对上、「以下是新消息」画在哪。Timeline.tsx 用。
   - 「打开」的规矩只在选中一个会话的那一刻用：有未读停在「以下是新消息」，没有就到底。那一刻定下的几样（Open）之后不变：标了已读，分隔线也不动；
   - 卡片和全屏是同一个当前会话，位置按「视野里的第一条消息和它离顶边多远」记（不按像素：两边的宽度不同，折行、高度都不同）。 */

interface Row {
  id: string;
  seq: number;
  role: 'user' | 'assistant';
}

/** 「打开」那一刻定下的：有没有未读、当时的已读位置、停在哪一条。换会话或重新取（token 变了）才重算 */
export interface Open {
  conv: string;
  token: number;
  /** 是不是网页会话：它的未读只算洛璃说的 */
  web: boolean;
  hadUnread: boolean;
  readSeq: number;
  /** 打开时停在哪一条的 id（第一条未读；它还没取到时是取到的最上面一条）；没有未读是 null（到底） */
  anchorId: string | null;
}

/** 已读位置之后的第一条消息有没有取到：更早的消息取完了，或已取到的最早一条不晚于已读位置 */
const covered = (rows: readonly Row[], hasMore: boolean, readSeq: number) =>
  !hasMore || (rows[0] !== undefined && rows[0].seq <= readSeq);

/** 第一条未读：网页会话是已读位置之后洛璃的第一条（自己发的、事件不算）；别的会话是已读位置之后的第一条，不论谁发的 */
const firstUnread = (rows: readonly Row[], o: { web: boolean; readSeq: number }) =>
  rows.find((r) => r.seq > o.readSeq && (!o.web || r.role === 'assistant'));

/** 选中一个会话（或重新取）那一刻的状态。第一条未读还没取到时（未读超过一次能取的 1000 条）停在取到的最上面，往上翻取到它以后再画分隔线 */
export function openOf(o: {
  conv: string;
  token: number;
  web: boolean;
  unread: number;
  readSeq: number;
  hasMore: boolean;
  rows: readonly Row[];
}): Open {
  const hadUnread = o.unread > 0;
  const stop = hadUnread
    ? covered(o.rows, o.hasMore, o.readSeq)
      ? firstUnread(o.rows, o)
      : o.rows[0]
    : undefined;
  return {
    conv: o.conv,
    token: o.token,
    web: o.web,
    hadUnread,
    readSeq: o.readSeq,
    anchorId: stop?.id ?? null,
  };
}

/** 「以下是新消息」画在哪一条前面（那一条的序号）：打开时有未读、第一条未读已经取到才画 */
export function dividerSeqOf(
  open: Open | null,
  rows: readonly Row[],
  hasMore: boolean,
): number | null {
  if (!open?.hadUnread || !covered(rows, hasMore, open.readSeq)) return null;
  return firstUnread(rows, open)?.seq ?? null;
}

/** 时间线上一次停在哪里：会话、停在最底下，或视野里的第一条（它的 key）和它的顶边离滚动区顶边多少 px */
export interface Place {
  conv: string;
  at: 'bottom' | { key: string; top: number };
}
/** 时间线摆好时用的起点 */
export type Start =
  { kind: 'open' } | { kind: 'bottom' } | { kind: 'at'; key: string; top: number };

/** 摆好时停在哪：记着的位置是这个会话的就用它（停在最底下的回到最底下，停在某一条的回到那一条，那一条已经不在了就照打开的规矩）；不是就照打开的规矩 */
export function startOf(
  place: Place | null,
  conv: string,
  hasKey: (key: string) => boolean,
): Start {
  if (!place || place.conv !== conv) return { kind: 'open' };
  if (place.at === 'bottom') return { kind: 'bottom' };
  return hasKey(place.at.key) ? { kind: 'at', ...place.at } : { kind: 'open' };
}

/** 起点换算成 VirtualLog 要的 anchorKey（null 是到底）和 anchorTop：打开的规矩是画了分隔线就停在它那里，没有就停在 open.anchorId（没有未读是 null，到底） */
export function anchorOf(
  start: Start,
  dividerSeq: number | null,
  open: Open | null,
): { key: string | null; top?: number } {
  if (start.kind === 'at') return { key: start.key, top: start.top };
  if (start.kind === 'bottom') return { key: null };
  return { key: dividerSeq !== null ? 'new-divider' : (open?.anchorId ?? null) };
}
