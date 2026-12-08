import { createStore } from '@luoli/ui/store';

/* 右栏（RelatedCol）的页面状态：每个全屏（scope）各记着停在哪个标签页，换会话、关掉再打开全屏都在原来那一页。
   放在模块里，不放组件的 useState（全屏每次打开都是新建的）；刷新页面就回到默认的「记忆」。 */
export type RelatedTab = 'memory' | 'tasks' | 'info';

export const DEFAULT_TAB: RelatedTab = 'memory';

export const relatedState = createStore<{ tabs: Record<string, RelatedTab> }>({ tabs: {} });

export const tabOf = (scope: string): RelatedTab => relatedState.get().tabs[scope] ?? DEFAULT_TAB;

export const pickTab = (scope: string, tab: RelatedTab) =>
  relatedState.set((s) => ({ tabs: { ...s.tabs, [scope]: tab } }));
