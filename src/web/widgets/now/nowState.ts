import { createStore } from '@luoli/ui/store';
import { morphStore } from '../../shell/morph';

/* 「此刻」选中的会话。整页（cur）和卡片（card）各选各的，放在模块里：换到别的整页再回来还在。
   在整页里点了哪个，卡片也跟着看哪个，收回去时头像、名字和每一行才对得上；整页自己定的（一打开选最前面的）不带动卡片。
   整页还在长开、收起时点的只记在 next（左栏当场选中），停稳了才换：这时飞着的字是原来那个会话的，中间先换掉会压在一起。
   选中的不在了怎么办见 now-list.ts 的 pickSelected、pickCard */
export const nowState = createStore<{
  cur: string | null;
  card: string | null;
  next: string | null;
}>({ cur: null, card: null, next: null });

export const setNowConv = (cur: string | null) => nowState.set({ cur });
export function pickNowConv(id: string) {
  if (!morphStore.get().busy) return nowState.set({ cur: id, card: id, next: null });
  const waiting = nowState.get().next !== null;
  nowState.set({ next: id });
  if (waiting) return;
  const off = morphStore.subscribe(() => {
    if (morphStore.get().busy) return;
    off();
    const { next } = nowState.get();
    if (next !== null) pickNowConv(next);
  });
}
export const pickCardConv = (card: string) => nowState.set({ card });
export const resetNowState = () => nowState.set({ cur: null, card: null, next: null });
