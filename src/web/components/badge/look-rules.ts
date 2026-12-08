import type { EndKind, Snap } from '../../model/status';

/* 徽记的样子的纯逻辑（接在状态汇总后面的那一层在 appearance.ts，这里不碰 DOM、计时器）。 */

/** 画出来的主状态：八种状态里的七种（离线是单独的一项），加上回复完的停留 */
export type Main =
  'idle' | 'waiting' | 'thinking' | 'replying' | 'tool' | 'retry' | 'error' | 'linger';
export interface Look {
  main: Main;
  /** 伴星数 0~3：只在工作状态里有 */
  comps: number;
  offline: boolean;
}
/** 状态汇总算出的「想要的样子」，带着最后一个会话是怎么结束的 */
export interface Desired extends Look {
  end: EndKind | null;
}

export const MAX_COMPS = 3;
const WORK = new Set<Main>(['thinking', 'replying', 'tool', 'retry']);
/** 思考、回复、工具、重试：工作状态（星星在，伴星才出现） */
export const isWork = (m: Main) => WORK.has(m);
export const sameLook = (a: Look, b: Look) =>
  a.main === b.main && a.comps === b.comps && a.offline === b.offline;

/** 从状态汇总算出想要的样子；down：面板连不上核心服务（状态汇总停在断开前，不能信，画成云遮月） */
export function desiredOf(snap: Snap, down = false): Desired {
  const st = snap.state;
  if (st === 'offline' || down) return { main: 'idle', comps: 0, offline: true, end: null };
  const main: Main = st;
  const comps = isWork(main) ? Math.min(MAX_COMPS, Math.max(0, snap.count - 1)) : 0;
  return { main, comps, offline: false, end: snap.ended };
}
