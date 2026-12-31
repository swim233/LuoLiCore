import { createStore } from '@luoli/ui/store';
import type { ConvFilter } from './conv-rules';

/* 左列的筛选和搜索。放在模块里：筛选那一排在左列的头里，搜索框在脚上，列表在中间，三处用一份；断线重连、开关整页都还在，刷新、退出登录就回到全部。
   text 是拿来搜的字，输入法组词的途中不进来 */
export const listFilter = createStore<{ kind: ConvFilter; text: string }>({
  kind: 'all',
  text: '',
});
export const resetListFilter = () => listFilter.set({ kind: 'all', text: '' });

/** 搜索框里有字就清空，返回真：这一次 Esc 用掉了 */
export function clearSearch(): boolean {
  if (!listFilter.get().text) return false;
  listFilter.set({ text: '' });
  return true;
}

/** 搜索框的 id：按「/」时找它 */
export const SEARCH_ID = 'conv-search';
