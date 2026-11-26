import { createStore } from '@luoli/ui/store';

/* 设置全屏里上次看的分组（只留在页面的状态里，不存进浏览器）：关掉全屏再打开、从桌面卡片点最上面的入口时用。
   没看过是 undefined */
export const settingsNav = createStore<{ group: string | undefined }>({ group: undefined });

export const viewGroup = (id: string) => settingsNav.set({ group: id });
