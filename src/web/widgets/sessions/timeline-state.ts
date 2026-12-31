import type { Open, Place } from './timeline-rules';

/* 时间线的模块级状态，不放在组件里：组件重建（出错后重新加载、重新登录进来）时接着用。
   - 「打开」那一刻定下的（Open）：选中一个会话（或重新取）的那一刻算好，「以下是新消息」的分隔线不会因为标了已读就消失；
   - 上次停在哪里（Place）：每次滚动、内容变了都更新 */
let open: Open | null = null;
export const getOpen = () => open;
export const setOpen = (o: Open | null) => {
  open = o;
};

let place: Place | null = null;
export const placeOf = (): Place | null => place;
export const savePlace = (p: Place | null) => {
  place = p;
};

/** 数据整批换了（模拟数据切换）：记着的都不要了 */
export function resetTimelineState() {
  open = null;
  place = null;
}
