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
  /** 有人在看：标签页在前台，而且浏览器窗口有焦点（切到别的程序时没有）。窗口重新得到焦点时要再查一次 */
  active: boolean;
  /** 时间线看得见、停稳了：没有整页盖着，形变也走完了 */
  settled: boolean;
}

/** 要标到第几条已读；不该标时是 null。已读只往前走 */
export function readTarget(s: ReadState): number | null {
  if (!s.settled || !s.active || !s.atBottom || s.lastSeq === null) return null;
  if (s.readSeq >= s.lastSeq || s.loadedSeq < s.lastSeq) return null;
  return s.lastSeq;
}

/** 离底不到这么多 px 时，长列表（库的 VirtualLog）算贴着底：新来的一条会自己推上来、停到最底下 */
const STICK_PX = 80;

/** 新消息来的那一刻（还没画出来）问：时间线会不会跟着它到最底下，和 VirtualLog 判断「贴底」的条件一样。
    推上来要约 0.2 秒，这期间量到的都是「不在最底下」；等推完再标已读的话，未读数会先冒出来再没，所以在这一刻就定下。
    sliding：程序正在往底下滑（上一条还在推、发出后回到底部）；wheelDir：没走完的滚轮往哪边（-1 往上）；
    parked：点开了东西停在原处，新来的不会自己露出来（ScrollState.parked） */
export const followsNew = (o: {
  sliding: boolean;
  fromBottom: number;
  wheelDir: -1 | 0 | 1;
  parked?: boolean;
}): boolean => o.sliding || (!o.parked && o.fromBottom < STICK_PX && o.wheelDir >= 0);

/** 时间线算不算停稳了。full：有整页盖着；busy：形变（打开、收回、切换）还在走 */
export const settledOf = (full: boolean, busy: boolean): boolean => !full && !busy;
