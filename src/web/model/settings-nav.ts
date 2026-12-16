import { createStore, useStore } from '@luoli/ui/store';
import { toggleSel, viewGroupState } from './settings-nav-rules';
import type { NavState, Sel } from './settings-nav-rules';

/* 设置全屏里上次看的分组、右栏里选中的项（只留在页面的状态里，不存进浏览器）：关掉全屏再打开、从桌面卡片点最上面的入口时用。
   没看过的分组是 undefined，没有选中是 null；换分组时选中的清掉（规矩在 settings-nav-rules.ts） */
export const settingsNav = createStore<NavState>({ group: undefined, sel: null });

export const viewGroup = (id: string) => settingsNav.set((s) => viewGroupState(s, id));

export const useSel = (): Sel | null => useStore(settingsNav, (s) => s.sel);

/** 关右栏 */
export function closeDetail() {
  if (settingsNav.get().sel) settingsNav.set({ sel: null });
}

/** 右栏直接换成这一项（点「来自 插件 xxx」跳到插件、点插件里的工具跳到那一组）：不像点名称那样再点关掉 */
export function openDetail(sel: Sel) {
  settingsNav.set({ sel });
}

/** 点一行的名称：再点一次已选中的就关右栏 */
export function pickDetail(sel: Sel) {
  settingsNav.set((s) => ({ sel: toggleSel(s.sel, sel) }));
}
