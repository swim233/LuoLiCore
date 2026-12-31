/* 时间线里两条之间空多少。行距算在上面那一条里（styles/log-parts.css 的 .tl-it），收起一条时跟着收掉 */

/** 人说的、洛璃说的、居中的一行（事件、换日、以下是新消息）、段的分隔线 */
export type RowKind = 'peer' | 'her' | 'line' | 'seg';

/** joined：同一个人连着说的，只有第一条带名字和时间 */
export function gapOf(a: RowKind, b: RowKind, joined = false): number {
  if (joined) return 3;
  if (a === 'seg' || b === 'seg') return 24;
  return a === 'peer' && b === 'peer' ? 14 : 20;
}

export interface GapRow {
  kind: RowKind;
  joined?: boolean;
  /** 头上多着「已移出上下文」那一行：从上面看它是居中的一行 */
  lined?: boolean;
  /** 收着、不占地方 */
  hidden?: boolean;
}

/** 每一条下面空多少：看下一条露着的。最后一条是 0，下面的留白由滚动区留；收着的也是 0 */
export function gapsOf(rows: readonly GapRow[]): number[] {
  const out = rows.map(() => 0);
  let next: GapRow | undefined;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    if (r.hidden) continue;
    if (next) out[i] = gapOf(r.kind, next.lined ? 'line' : next.kind, next.joined);
    next = r;
  }
  return out;
}

/* 没画出来量过的一条先按多高摆：消息按只有一行字算（气泡 40，洛璃的多 2），带名字的上面多 22；居中的一行 28，段的分隔线 20 */
const ONE = { peer: 40, her: 42, line: 28, seg: 20 };
const HEAD = 22;
/** 估一条多高，after 是它下面的空。估得准，往上翻得很快、来不及先量时，画面才不会挪 */
export function estOf(r: GapRow & { head: boolean }, after: number): number {
  if (r.hidden) return 0;
  const named = r.kind === 'her' || (r.kind === 'peer' && r.head);
  return ONE[r.kind] + (named ? HEAD : 0) + after;
}
