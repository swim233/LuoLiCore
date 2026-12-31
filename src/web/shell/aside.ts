import { clamp } from '@luoli/ui/util';
import { gapsOf, mixGaps, nearest } from './near';
import type { Gaps } from './near';
import type { Path } from './ride';
import type { Point, Rect } from './snap';
import { inkOf } from './word';

/* 不飞、也不跟着挪的字：待在自己的位置上（整页里的随内容层，卡片里的随卡片的副本），给飞着的让路。页面在元素上写 data-aside，morph.ts 量好两头以后叫 asideOf，每画一帧叫一次 draw。
   从此刻到停下，飞着的字最近会离它多近，它就亮几成：还有要从它身上过去的，等过完再亮，不会亮了又灭；没有挡着的，跟着那一层一起淡进来，不用等。收起时正好反过来，先淡掉。
   一个 data-aside 是一组，里面的字一起亮（套在里面的另算一组）；里面有字正飞着的，剩下的各算各的。
   字的两头只在开头量一次，途中只算数。写着它的元素自己不能有 opacity 的过渡，不然每一帧都慢一拍。 */

/** 停下来就离得比这个远的，算全让开了 */
const CLEAR = 14;
/** 行高比字高：上下各让掉字号的这么多 */
const SLACK = 0.2;

/** 一行字看得见的那一块：截断的只算到裁它的边，行距里空着的不算 */
export function inkBox(el: HTMLElement, node: Node = el): DOMRect {
  const r = inkOf(node);
  const less = parseFloat(getComputedStyle(el).fontSize) * SLACK;
  const clip = [el, el.parentElement!].find((e) => getComputedStyle(e).overflowX !== 'visible');
  const right = clip ? Math.min(r.right, clip.getBoundingClientRect().right) : r.right;
  return new DOMRect(r.left, r.top + less, Math.max(0, right - r.left), r.height - less * 2);
}

interface Group {
  els: HTMLElement[];
  /** 会挡着它的：在卡片那一头、整页那一头各隔多远 */
  near: [Gaps, Gaps][];
  now: number;
}
export interface Aside {
  /** 走到几成 */
  draw(p: number): void;
  clear(): void;
}

const flies = (el: Element) => {
  const fly = el.closest<HTMLElement>('[data-fly]');
  return !!fly && (fly.style.opacity === '0' || fly.style.visibility === 'hidden');
};

/** root 里的字停在 end 那一头（0 是卡片，1 是整页），rectOf 量它停在那儿时在哪，away 是走到另一头时离那儿多远。flying 是飞着的字。只读不写 */
export function asideOf(
  root: HTMLElement,
  end: 0 | 1,
  rectOf: (own: DOMRect) => Rect,
  away: Point,
  flying: readonly Path[],
): Aside | null {
  const groups: Group[] = [];
  for (const el of root.querySelectorAll<HTMLElement>('[data-aside]')) {
    const words: [HTMLElement, [Gaps, Gaps][]][] = [];
    let split = !!el.querySelector('[data-aside]');
    let busy = false;
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const at = n.parentElement!;
      if (!n.textContent!.trim() || at.closest('[data-aside]') !== el) continue;
      if (flies(at)) {
        busy = split = true;
        continue;
      }
      const own = inkBox(at, n);
      if (own.width <= 0 || own.height <= 0) continue;
      const here = rectOf(own);
      const there = { ...here, left: here.left + away.left, top: here.top + away.top };
      const near = flying
        .map(({ a, b }): [Gaps, Gaps] => [
          gapsOf(end ? there : here, a),
          gapsOf(end ? here : there, b),
        ])
        .filter(([a, b]) => {
          /* 一路都隔得够远的不用管；停下来本来就挨着的，等不到它让开 */
          const d = Math.min(CLEAR, Math.max(...(end ? b : a)));
          return d > 1 && !a.some((x, i) => x >= d && b[i] >= d);
        });
      words.push([at, near]);
    }
    if (busy) for (const [at, near] of words) groups.push({ els: [at], near, now: 1 });
    else
      groups.push({
        els: split ? words.map(([at]) => at) : [el],
        near: words.flatMap(([, near]) => near),
        now: 1,
      });
  }
  const busy = groups.filter((g) => g.near.length);
  if (!busy.length) return null;
  const show = (g: Group, k: number) => {
    if (k === g.now) return;
    g.now = k;
    for (const el of g.els) el.style.opacity = k === 1 ? '' : k.toFixed(3);
  };
  return {
    draw(p) {
      for (const g of busy) {
        let k = 1;
        for (const [a, b] of g.near) {
          const rest = end ? b : a;
          const d = Math.min(CLEAR, Math.max(...rest));
          k = Math.min(k, clamp(nearest(mixGaps(a, b, p), rest) / d, 0, 1));
          if (!k) break;
        }
        show(g, k);
      }
    },
    clear() {
      for (const g of busy) show(g, 1);
    },
  };
}
