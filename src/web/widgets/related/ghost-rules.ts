/* 记忆删除以后「已删除 #编号」的占位（右栏的记忆页）：删掉的那一行不立刻消失，变成同样高的一行淡淡的字，
   留到鼠标移开它或过了 4 秒，这样连着删几条时手不用跟着往上挪。纯逻辑，不碰界面（画法在 MemoryTab.tsx）。 */

/** 占位停多久（毫秒）：鼠标一直没离开也到这个时间就收 */
export const GHOST_MS = 4000;

export interface Ghost {
  /** 被删的记忆的编号 */
  ref: string;
  /** 被删的是往事：占位写「已删除往事」，不写编号 */
  digest?: true;
  /** 占位排在谁后面：前一格（记忆，或另一条占位）的编号；排在最前面是 null */
  after: string | null;
  /** 原来那一行的高度（px） */
  height: number;
  /** 接口回来、真的删掉了。删的时候先记下，没删成（行还在）不算 */
  done: boolean;
}

export type Slot<T> = { kind: 'item'; item: T } | { kind: 'ghost'; ghost: Ghost };

/** 把占位放回列表里：只放已经删掉的（done）、列表里又找不到这个编号的（撤销以后它回来了就不放）；
    每一条排在它记着的那一格后面，前一格找不到就不显示。占位按记下的先后依次放，所以连着删的几条各在各的位置 */
export function placeGhosts<T extends { ref: string }>(
  items: readonly T[],
  ghosts: readonly Ghost[],
): Slot<T>[] {
  const out: Slot<T>[] = items.map((item) => ({ kind: 'item', item }));
  const refOf = (s: Slot<T>) => (s.kind === 'item' ? s.item.ref : s.ghost.ref);
  const present = new Set(items.map((i) => i.ref));
  for (const ghost of ghosts) {
    if (!ghost.done || present.has(ghost.ref)) continue;
    const at = ghost.after === null ? 0 : out.findIndex((s) => refOf(s) === ghost.after) + 1;
    if (ghost.after !== null && at === 0) continue;
    out.splice(at, 0, { kind: 'ghost', ghost });
  }
  return out;
}

/** 去掉一条占位：排在它后面的占位改成排在它前面那一格后面（不然它们找不到自己的位置了） */
export function dropGhost(ghosts: readonly Ghost[], ref: string): Ghost[] {
  const gone = ghosts.find((g) => g.ref === ref);
  if (!gone) return [...ghosts];
  return ghosts
    .filter((g) => g.ref !== ref)
    .map((g) => (g.after === ref ? { ...g, after: gone.after } : g));
}

/** 记下一条占位：after 是它前一格的编号（排在最前面是 null）。同一个编号已经有占位时换成新的 */
export function addGhost(ghosts: readonly Ghost[], ghost: Ghost): Ghost[] {
  return [...ghosts.filter((g) => g.ref !== ghost.ref), ghost];
}

/** 已经删掉（done）又被撤销、列表里回来了的占位，没用了：去掉 */
export function pruneGhosts(ghosts: readonly Ghost[], refs: readonly string[]): Ghost[] {
  const present = new Set(refs);
  return ghosts.filter((g) => !(g.done && present.has(g.ref)));
}
