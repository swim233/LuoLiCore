import { createStore } from '@luoli/ui/store';

/* 「此刻」全屏的状态：选中的会话。切到别的全屏再回来、小窗点「全屏」带着会话进来，这些都要还在，所以放在模块里，不放组件的 useState（和会话的 sessionsState 一样）。
   终端往上翻到哪里（每个会话各记一份）记在 Terminal.tsx 里，也是模块里的。
   选中哪个由 now-list.ts 的 pickSelected 定：自动选的也记下来，免得之后有新的回复开始、最前面的换了，选中的跟着跳。 */
export const nowState = createStore<{ cur: string | null }>({ cur: null });

export const pickNowConv = (id: string | null) => nowState.set({ cur: id });
export const resetNowState = () => nowState.set({ cur: null });
