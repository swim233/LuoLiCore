import { isDeep, selKey } from '../../model/settings-nav-rules';
import type { Sel } from '../../model/settings-nav-rules';

/* 设置右边的几页怎么换（纯函数）。最多两层：分组的列表、点开的一项。进第二层时列表留在下面，退回来还是原来那一份 */

export interface Page {
  /** 哪个分组；第二层再加上点开的哪一项 */
  id: string;
  group: string;
  sel: Sel | null;
}
export interface Placed extends Page {
  /** on 在眼前；under 是压在第二层下面的列表；out 正在淡掉，淡完就拿走 */
  place: 'on' | 'under' | 'out';
  /** under 已经淡完、藏起来了 */
  still: boolean;
}
export interface Pages {
  list: Placed[];
  /** 这一次往哪边走：1 进第二层，-1 退回来，0 换分组 */
  dir: -1 | 0 | 1;
}

/** 此刻该有的几页，最后一个在眼前。日志展开的那一行不算一层 */
export function wanted(group: string, sel: Sel | null): Page[] {
  const list: Page = { id: group, group, sel: null };
  return isDeep(sel) ? [list, { id: `${group}/${selKey(sel)}`, group, sel }] : [list];
}

const topOf = (list: readonly Placed[]) => list.find((p) => p.place === 'on');

export const firstPages = (want: readonly Page[]): Pages => ({
  dir: 0,
  list: want.map((p, i) => ({
    ...p,
    place: i === want.length - 1 ? 'on' : 'under',
    still: i < want.length - 1,
  })),
});

/**
 * 换到 want。还在页面上的那一份接着用（正在淡掉的也接回来），先后不动：挪动节点会丢掉滚动的位置；
 * 不要了的在眼前或半路上的就地淡掉，已经藏起来的直接拿走
 */
export function turnTo({ list }: Pages, want: readonly Page[]): Pages {
  const top = want[want.length - 1];
  const was = topOf(list);
  const placeOf = (id: string) => (id === top.id ? 'on' : 'under');
  const kept = list.flatMap((p): Placed[] => {
    const now = want.find((w) => w.id === p.id);
    if (now) {
      const place = placeOf(p.id);
      return [{ ...p, ...now, place, still: place === 'under' && p.still }];
    }
    return p.still ? [] : [{ ...p, place: 'out' }];
  });
  const fresh = want
    .filter((w) => !list.some((p) => p.id === w.id))
    .map((w): Placed => ({ ...w, place: placeOf(w.id), still: w.id !== top.id }));
  const dir = !was || was.group !== top.group ? 0 : top.sel ? 1 : -1;
  return { list: [...kept, ...fresh], dir };
}

/** 一页淡完了：不要的拿走，压在下面的藏好 */
export function settle(s: Pages, id: string): Pages {
  return {
    ...s,
    list: s.list
      .filter((p) => p.id !== id || p.place !== 'out')
      .map((p) => (p.id === id && p.place === 'under' ? { ...p, still: true } : p)),
  };
}
