/* 已读的判定（纯逻辑）：该不该把会话标成已读，标到第几条。Timeline.tsx 用。 */

export interface ReadState {
  /** 时间线滚到了最底下 */
  atBottom: boolean;
  /** 会话的最后一条消息的序号（服务给的行）；没有消息是 null */
  lastSeq: number | null;
  /** 已读位置 */
  readSeq: number;
  /** 页面里已经取到的最后一条的序号（没取全就不能说看到了最后一条） */
  loadedSeq: number;
  /** 标签页在前台 */
  visible: boolean;
  /** 窗口停稳了：是现在的全屏窗口，打开、切换过来的形变都走完了（还原、退回的窗口不算） */
  settled: boolean;
}

/** 要标到第几条已读；不该标时是 null。已读只往前走 */
export function readTarget(s: ReadState): number | null {
  if (!s.settled || !s.visible || !s.atBottom || s.lastSeq === null) return null;
  if (s.readSeq >= s.lastSeq || s.loadedSeq < s.lastSeq) return null;
  return s.lastSeq;
}
