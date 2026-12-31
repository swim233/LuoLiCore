/* 「到底部」钮的规矩（纯逻辑，不碰界面）：什么时候出现、点了怎么走。会话卡片的时间线、会话全屏的时间线、「此刻」的终端（小窗和全屏）三处用同一份。 */

/** 离最底下超过滚动区可见高度的这么多时出现，回到这个距离以内消失 */
export const JUMP_SHOW = 1 / 3;
/** 点了以后：离底不超过这么多屏的，直接平滑滚到底 */
export const JUMP_NEAR = 2;
/** 更远的，先跳到离底这么多屏的地方，再平滑滚完 */
export const JUMP_LAND = 1;
/** 平滑滚到底的时长（毫秒），ease-out 三次曲线 */
export const JUMP_MS = 350;

/** 出不出现：fromBottom 是离最底下还差多少 px，viewH 是滚动区可见的高度。
    parked：用户贴着底时点开了折叠，停在原处、不再跟着新内容走（长列表报的 ScrollState.parked），这时只要没在最底下就出现 */
export const jumpShown = (fromBottom: number, viewH: number, parked = false): boolean =>
  viewH > 0 && (parked || fromBottom > viewH * JUMP_SHOW);

/** 点了以后先直接往下跳多少 px（0 是不用跳，直接平滑滚）：离底超过两屏的，先跳到离底一屏的地方 */
export const jumpHop = (fromBottom: number, viewH: number): number =>
  viewH > 0 && fromBottom > viewH * JUMP_NEAR ? fromBottom - viewH * JUMP_LAND : 0;

/** 钮上的数字（这个会话的未读数，和列表里写的一样）：0 没有，超过 99 写 99+ */
export const jumpCount = (n: number): string => (n > 99 ? '99+' : n > 0 ? String(n) : '');
