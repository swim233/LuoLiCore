import { createStore } from '@luoli/ui/store';

/* 切走再回来、收起再打开都还在，所以放在模块里：整页筛的会话（null 是全部）、展开着的任务、「已结束」开着没有，卡片里展开着的任务 */
export const taskState = createStore<{
  conv: string | null;
  open: number | null;
  ended: boolean;
  card: number | null;
}>({ conv: null, open: null, ended: false, card: null });

/** 换一个会话看，展开着的收起来 */
export const pickTaskConv = (conv: string | null) => taskState.set({ conv, open: null });
/** 点整页里的一行：一次只展开一个 */
export const turnTask = (id: number) => taskState.set((s) => ({ open: s.open === id ? null : id }));
export const turnEnded = () => taskState.set((s) => ({ ended: !s.ended }));
/** 点卡片里的一行。从卡片打开整页时，整页里也展开着它 */
export const turnCard = (id: number) =>
  taskState.set(({ card, open }) =>
    card === id
      ? { card: null, open: open === id ? null : open }
      : { card: id, open: id, conv: null },
  );
