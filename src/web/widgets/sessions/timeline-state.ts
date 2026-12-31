import type { Open, Place } from './timeline-rules';

/* 不放在时间线组件里的两样：换会话时组件是重建的 */

/** 选中当前会话那一刻定下的 */
let open: Open | null = null;
export const getOpen = () => open;
export const setOpen = (o: Open | null) => {
  open = o;
};

/** 各个会话离开时停在哪；停在最底下的没有 */
const places = new Map<string, Place>();
export const placeOf = (conv: string): Place | null => places.get(conv) ?? null;
export const savePlace = (conv: string, p: Place | undefined) => {
  if (p) places.set(conv, p);
  else places.delete(conv);
};

/** 数据整批换了（模拟数据切换）：记着的都不要了 */
export function resetTimelineState() {
  open = null;
  places.clear();
}
