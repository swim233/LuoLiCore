import { createStore, useStore } from '../../src/store';

/* 「浮层」这一类自己的状态：Toaster 现在挂着没有（演示「挂上之前发的补得出来」用） */
const store = createStore({ toasterOn: true });

export const useToasterOn = () => useStore(store, (s) => s.toasterOn);
export const setToasterOn = (toasterOn: boolean) => store.set({ toasterOn });
