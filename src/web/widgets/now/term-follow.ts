/* 「此刻」的终端跟不跟着新内容走（纯逻辑，滚动本身在 use-term.ts）。
   规矩：停在最底就跟；不在最底、又不跟的，一定有「回到最新」。两样都没有的话，新内容来了看不见，也看不出有 */

/** 离底不超过这么多像素算停在最底：行高带小数，浏览器给的滚动位置会差一点 */
const AT_END = 2;

/** follow 跟着新内容走；away 停在原处，出「回到最新」。following：本来就在跟（正往最底滑的也算）；below：离底多远 */
export const stayOf = (following: boolean, below: number): 'follow' | 'away' =>
  following || below <= AT_END ? 'follow' : 'away';

/** 卡片停在上面时，要不要自己回到最底：离开以后她又开始过另一次回复（说完了的也算），而且没有人正在用这张卡片。
    leftIn：离开最底时是哪一次回复；latest：最近的是哪一次，没有回复过不写。都写触发的时间 */
export const comesBack = (o: { leftIn?: number; latest?: number; inUse: boolean }): boolean =>
  o.latest !== undefined && o.latest !== o.leftIn && !o.inUse;
