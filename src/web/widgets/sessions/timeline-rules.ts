/* 时间线里「停在哪里」的规矩：打开时停在哪、换走再回来停在哪、「以下是新消息」画在哪。
   「打开」的规矩在选中一个会话的那一刻算一次（Open），之后不变：标了已读，分隔线也不动 */

export const DIVIDER_KEY = 'new-divider';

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

/** 离开时停在哪里：视野里的第一条（它的 key）和它的顶边离滚动区顶边多少 px。停在最底下的不记 */
export interface Place {
  key: string;
  top: number;
}

/** 摆好时停在哪一条，null 是到底。离开时翻在上面的回到那里；没有记着的、那一条已经不在了的照打开的规矩：
    画了分隔线停在分隔线，没有就停在 open.anchorId */
export function anchorOf(
  place: Place | null,
  hasKey: (key: string) => boolean,
  dividerSeq: number | null,
  open: Open | null,
): { key: string | null; top?: number } {
  if (place && hasKey(place.key)) return place;
  return { key: dividerSeq !== null ? DIVIDER_KEY : (open?.anchorId ?? null) };
}
