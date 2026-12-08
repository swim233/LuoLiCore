import { createStore, useStore } from '@luoli/ui/store';

/* 「此刻」的小窗：点顶栏的状态钮浮出来、再点状态钮、点小窗外面、按 Esc 收起（样子在 shell/NowPopLayer.tsx）。
   只有「开着没有」一个状态；进出的过渡是画的那一层自己走的，反复点也能中途反向。有人触发时不自动浮出。 */
export const nowPop = createStore<{ open: boolean }>({ open: false });
export const useNowPop = <R>(sel: (s: { open: boolean }) => R) => useStore(nowPop, sel);
export const closePop = () => {
  if (nowPop.get().open) nowPop.set({ open: false });
};
export const togglePop = () => nowPop.set({ open: !nowPop.get().open });
