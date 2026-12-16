import { createStore } from '@luoli/ui/store';
import type { Open, Place } from './timeline-rules';

/* 时间线的模块级状态：桌面卡片里的时间线和全屏里的是同一个当前会话，下面几样两边共用，所以不放在组件里（全屏每次打开都是新建的）。
   - 「打开」那一刻定下的（Open）：选中一个会话（或重新取）的那一刻算好，之后两边都用它，「以下是新消息」的分隔线才不会因为一边标了已读就在另一边消失；
   - 各自上次停在哪里（Place）：卡片、全屏各记一份，每次滚动、内容变了都更新。进全屏时全屏的时间线从卡片的位置摆好；
     还原回桌面前（形变复制卡片之前）把全屏的位置交给卡片，卡片的时间线重新摆到那里；
     切到别的全屏再回来时从全屏自己记的位置摆好（全屏的记着，直到还原回桌面交给卡片）。 */
export type TlHost = 'card' | 'full';

let open: Open | null = null;
export const getOpen = () => open;
export const setOpen = (o: Open | null) => {
  open = o;
};

const places: Record<TlHost, Place | null> = { card: null, full: null };
export const placeOf = (host: TlHost): Place | null => places[host];
export const savePlace = (host: TlHost, p: Place | null) => {
  places[host] = p;
};
/** 时间线新建时摆好用的位置：全屏取自己记的（切到别的全屏再回来），没有就取卡片的（从桌面进全屏）；卡片取自己记的 */
export const initialPlace = (host: TlHost): Place | null =>
  host === 'full' ? (places.full ?? places.card) : places.card;

/** 卡片的时间线要重新摆到记着的位置（还原回桌面前，全屏的位置交给了卡片）：rev 变了就重摆 */
export const tlSync = createStore<{ rev: number }>({ rev: 0 });

/** 把全屏里记的位置交给卡片，并通知卡片的时间线重摆；apply 为假时只把全屏记的位置作废，不动卡片（打开到一半又关）。
    全屏里没有记（没打开过「会话」的全屏）返回 false。调用的地方（还原的形变开始前）要用 flushSync 包起来：
    卡片的时间线在同一次提交里摆好，形变复制的就是摆好的样子 */
export function handFullPlaceToCard(apply = true): boolean {
  const p = places.full;
  places.full = null;
  if (!p || !apply) return false;
  places.card = p;
  tlSync.set((s) => ({ rev: s.rev + 1 }));
  return true;
}

/** 数据整批换了（模拟数据切换）：记着的都不要了 */
export function resetTimelineState() {
  open = null;
  places.card = null;
  places.full = null;
}
