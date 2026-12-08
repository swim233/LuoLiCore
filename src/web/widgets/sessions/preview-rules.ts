/* 「会话」桌面卡片右边的预览：选中哪个会话、显示哪些消息、「以下是新消息」画在哪、哪些消息带头像和名字。纯逻辑，不碰界面（画法在 SessionsCard.tsx、PreviewLog.tsx）。 */

/** 预览用到的会话字段（列表是 db.sorted()：按最后一条消息的时间，新的在前） */
export interface PvConv {
  id: string;
  unread: number;
}

/** 会话的数据取到过没有：连上着就是取到了；连不上时看手上有没有（取到过的，连不上时手上这一份留着，列表、预览照常显示；
    第一次取就连不上的没有，显示读取失败）。phase 是和核心服务的连接，hasData 是数据层里有没有取到过的数据 */
export const convsLoaded = (phase: 'loading' | 'ready' | 'down', hasData: boolean): boolean =>
  phase === 'ready' || hasData;

/** 未读数：各会话的未读之和（卡片标题栏上的金色标签） */
export const unreadTotal = (convs: readonly { unread: number }[]): number =>
  convs.reduce((n, c) => n + c.unread, 0);

/** 刚打开时预览哪个：列表里排在最前面、有未读的那个；都没有未读就是排在最前面（最近有消息）的那个；没有会话是 null */
export function defaultPreview(convs: readonly PvConv[]): string | null {
  return (convs.find((c) => c.unread > 0) ?? convs[0])?.id ?? null;
}

/** 预览显示哪个会话：用户点过的（还在列表里）；没点过、点过的已经不在了，回到默认的 */
export function previewOf(convs: readonly PvConv[], picked: string | null): string | null {
  return picked && convs.some((c) => c.id === picked) ? picked : defaultPreview(convs);
}

/** 预览里最多放几条消息：卡片最高时也放得满，放不下的最上面一条被淡出的边缘盖住 */
export const PREVIEW_ROWS = 16;

export type PvEntry<R> = { kind: 'row'; row: R } | { kind: 'new' };

/** 预览里放哪些：最近的 limit 条消息，已读位置之后的第一条前面画「以下是新消息」。
    只在有未读（unread 大于 0）时画，不论谁发的；已读位置之后的第一条还没取到（更早的消息没取完）时不画；这一条不在显示的几条里也不画 */
export function previewEntries<R extends { seq: number }>(
  rows: readonly R[],
  o: { readSeq: number; unread: number; hasMore: boolean; limit?: number },
): PvEntry<R>[] {
  const shown = rows.slice(-(o.limit ?? PREVIEW_ROWS));
  const covered = !o.hasMore || (rows[0] !== undefined && rows[0].seq <= o.readSeq);
  const firstNew = o.unread > 0 && covered ? rows.find((r) => r.seq > o.readSeq) : undefined;
  const out: PvEntry<R>[] = [];
  for (const row of shown) {
    if (firstNew && row.seq === firstNew.seq) out.push({ kind: 'new' });
    out.push({ kind: 'row', row });
  }
  return out;
}

/** 哪些消息带头像和名字：群友的消息里，同一个人连着说的只有第一条带。who 是每条消息的发言人标识，不是群友的消息（洛璃、自己、事件）是 null，
    这样的消息不带头像（它们的名字照旧在气泡上），也把一串断开。返回和 who 一样长，true 的是带头像的第一条 */
export function headOf(who: readonly (string | null)[]): boolean[] {
  return who.map((w, i) => w !== null && w !== who[i - 1]);
}
