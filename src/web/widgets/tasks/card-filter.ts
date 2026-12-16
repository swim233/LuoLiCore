import { createStore } from '@luoli/ui/store';

/* 桌面上「任务」卡片的筛选：筛哪个会话（null 是全部）。和全屏里的筛选（taskState.ts）分开：卡片里筛了，全屏不跟着变。
   放在模块里不放组件的 useState：卡片重新挂上（形变回来、换会话）时选的会话还在。 */
export const taskCardState = createStore<{ conv: string | null }>({ conv: null });

export const pickCardConv = (conv: string | null) => taskCardState.set({ conv });

/** 卡片要跟着重画的总线事件（任务、会话的标题和头像、今日概况里的服务器时区） */
export const CARD_EVENTS = [
  'tasks:update',
  'data:reset',
  'link',
  'conv:update',
  'conv:add',
  'today:update',
] as const;
