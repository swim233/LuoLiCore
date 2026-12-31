import type { Path } from './ride';
import type { Rect } from './snap';

/* 途中两块字隔多远，只有算术：给飞着的让路（aside.ts）、绕开标题（morph.ts 的 data-dodge）用 */

export type Gaps = readonly [number, number, number, number];
/** 四个方向各隔多远，负的是叠进去了。最大的那个就是两块隔多远 */
export const gapsOf = (u: Rect, v: Rect): Gaps => [
  u.left - v.left - v.width,
  v.left - u.left - u.width,
  u.top - v.top - v.height,
  v.top - u.top - u.height,
];
/** 从 a 走到 b，走了 k */
export const mixGaps = (a: Gaps, b: Gaps, k: number) =>
  a.map((x, i) => x + (b[i] - x) * k) as unknown as Gaps;
/** 从 a 匀着走到 b，路上最近的时候隔多远。四个方向都是匀着变的，最近的一刻只会在两头，或者哪两个方向正好一样大的时候 */
export function nearest(a: Gaps, b: Gaps): number {
  let least = Math.min(Math.max(...a), Math.max(...b));
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 4; j++) {
      const t = (a[j] - a[i]) / (b[i] - a[i] - b[j] + a[j]);
      if (t > 0 && t < 1) least = Math.min(least, Math.max(...mixGaps(a, b, t)));
    }
  return least;
}

/** 飞着的一组和标题之间至少留这么多 */
const DODGE = 10;
/** 一组字斜着下来，从标题右边过时离得不到 DODGE 的，整组往右让多少：走到 k 时让 bend × k(1−k)，两头不让。team 是组里每行字的两头 */
export function bendOf(title: Path, team: readonly Path[]): number {
  const at = (r: Path, k: number, edge: (r: Rect) => number) =>
    edge(r.a) + (edge(r.b) - edge(r.a)) * k;
  let bend = 0;
  for (const k of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
    const top = Math.min(...team.map((f) => at(f, k, (r) => r.top)));
    if (top > at(title, k, (r) => r.top + r.height)) continue;
    const left = Math.min(...team.map((f) => at(f, k, (r) => r.left)));
    const right = at(title, k, (r) => r.left + r.width);
    bend = Math.max(bend, (right + DODGE - left) / (k * (1 - k)));
  }
  return bend;
}
