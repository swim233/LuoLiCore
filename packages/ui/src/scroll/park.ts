/* 长列表里点开折叠时停在原处的规矩（VirtualLog 用；不碰界面，测试直接测它）。
   贴着底时用户点开了某一条里的折叠：点的那一行不动，多出来的往下长，并且从这时起不再跟着新内容走（停着，parked），滚回最底下才接着跟。
   自己变高的（逐字、新来的一条、自动展开的）不算，照旧贴底；点开了但没有把内容撑出去的也不算停着；又收起来、回到了最底下，也接着跟。 */

/** 点了以后这么久（毫秒）内这一条变高变矮，算是点引起的 */
const TAP_MS = 1000;
/** 离底不超过这么多 px 就是在最底下（滚动位置带小数，两边的高度取整，差得到 1 以上） */
const AT_BOTTOM = 2;
/** 高度在过渡的，隔这么久（毫秒）没有再变就是停稳了。没停稳就贴底，会把剩下的一两像素先滚掉、下一帧又退回来，点的那一行跟着抖 */
export const PARK_SETTLE_MS = 100;

export interface Park {
  /** 停着：点开过东西，还没回到最底下 */
  readonly on: boolean;
  /** 点了 row 里的折叠，opens：是点开（不是收起）。高度还没变，变了才算 */
  tap(row: unknown, opens: boolean, now: number): void;
  /** 这一轮这几条变了高度。返回 true：是刚点开的那一条，这一轮不要贴底 */
  change(rows: readonly unknown[], now: number): boolean;
  /** 点开的内容是新插进来的几条，点的那一条自己不变高（用的地方给了 unstickKey） */
  spread(now: number): void;
  /** 版面、滚动位置都写好以后（change 之后、滚动之后）按离底多少定：
      follow：回到了最底下，接着贴底；later：也在最底下，但点的那一条还在变，过 PARK_SETTLE_MS 再问 settle；stay：照旧 */
  place(below: number, now: number): 'stay' | 'later' | 'follow';
  /** 停稳了。返回 true：接着贴底（最后一次变完时在最底下，之后又来了新内容也算） */
  settle(): boolean;
  /** 换了会话、程序滚到了最底下 */
  clear(): void;
}

export function createPark(): Park {
  let on = false;
  let tap: { row: unknown; opens: boolean; until: number; last: number } | null = null;
  /** 点的那一条变完时在最底下，等停稳 */
  let back = false;
  /** 刚才那一轮变的就是点的那一条，还没 place */
  let hit = false;
  const clear = () => {
    on = back = hit = false;
    tap = null;
  };
  return {
    get on() {
      return on;
    },
    tap(row, opens, now) {
      tap = { row, opens, until: now + TAP_MS, last: -Infinity };
    },
    change(rows, now) {
      hit = tap !== null && now <= tap.until && rows.includes(tap.row);
      if (hit) tap!.last = now;
      return hit && tap!.opens;
    },
    spread(now) {
      if (!tap?.opens || now > tap.until) return;
      tap.last = now;
      on = true;
    },
    place(below, now) {
      const mine = hit;
      hit = false;
      if (below > AT_BOTTOM) {
        if (mine) {
          back = false;
          on ||= tap!.opens;
        }
        return 'stay';
      }
      if (!on && !(mine && tap!.opens) && !back) return 'stay';
      if (tap && now - tap.last < PARK_SETTLE_MS) {
        back = true;
        return 'later';
      }
      clear();
      return 'follow';
    },
    settle() {
      if (!back) return false;
      clear();
      return true;
    },
    clear,
  };
}

/** 点在这个元素上会开合哪种折叠：<details> 的头，或者带 aria-expanded 的钮（开菜单、弹窗的不算）。
    返回 'open'（此刻收着，点了展开）、'close'，不是折叠是 null */
export function foldTap(target: Element): 'open' | 'close' | null {
  const head = target.closest('summary, [aria-expanded]');
  if (!head || head.hasAttribute('aria-haspopup')) return null;
  const shut =
    head.tagName === 'SUMMARY'
      ? !(head.parentElement as HTMLDetailsElement).open
      : head.getAttribute('aria-expanded') === 'false';
  return shut ? 'open' : 'close';
}
