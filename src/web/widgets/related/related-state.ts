import { createStore } from '@luoli/ui/store';

/* 会话资料停在哪个标签页：换会话、收起再打开都在原来那一页 */
export type RelatedTab = 'memory' | 'tasks' | 'info';

export const relatedState = createStore<{ tab: RelatedTab }>({ tab: 'memory' });
export const pickTab = (tab: RelatedTab) => relatedState.set({ tab });
