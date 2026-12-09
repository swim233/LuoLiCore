import { createStore } from '@luoli/ui/store';

/* 「任务」全屏的状态：左栏选的会话（null 是全部）、选中的任务、「已结束」那一节展开没有。
   「下一件」进全屏、切到别的全屏再回来，这些都还在，所以放在模块里，不放组件的 useState（和会话的 sessionsState 一样）。 */
export const taskState = createStore<{
  conv: string | null;
  sel: number | null;
  endedOpen: boolean;
}>({ conv: null, sel: null, endedOpen: false });

export const pickTaskConv = (conv: string | null) => taskState.set({ conv });
export const pickTask = (sel: number | null) => taskState.set({ sel });
export const toggleEnded = () => taskState.set({ endedOpen: !taskState.get().endedOpen });
export const resetTaskState = () => taskState.set({ conv: null, sel: null, endedOpen: false });
