import { createStore, useStore } from '@luoli/ui/store';
import { tabOf, toggleSel, viewGroupState } from './settings-nav-rules';
import type { NavState, Sel, ToolTab } from './settings-nav-rules';

/* 设置里上次看的分组、点开的项（只留在页面的状态里，不存进浏览器）：关掉设置再打开、从别处直接打开某一项时用。
   没看过的分组是 undefined，没有点开是 null；换分组时点开的清掉（规矩在 settings-nav-rules.ts） */
export const settingsNav = createStore<NavState>({
  group: undefined,
  sel: null,
  tab: 'plugins',
});

export const viewGroup = (id: string) => settingsNav.set((s) => viewGroupState(s, id));

export const useSel = (): Sel | null => useStore(settingsNav, (s) => s.sel);

/** 退回分组的列表；日志里是收起展开的那一行 */
export function closeDetail() {
  if (settingsNav.get().sel) settingsNav.set({ sel: null });
}

/** 打开这一项的详情。已经在别的详情里（点「来自 插件 xxx」、点插件里的工具）就直接换成它 */
export function openDetail(sel: Sel) {
  settingsNav.set((s) => ({ sel, tab: tabOf(sel, s.tab) }));
}

/** 点日志的一行：再点一次收起 */
export function toggleDetail(sel: Sel) {
  settingsNav.set((s) => ({ sel: toggleSel(s.sel, sel) }));
}

export const showTab = (tab: ToolTab) => settingsNav.set({ tab });
