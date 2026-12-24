import { createStore } from '@luoli/ui/store';

/* 点开了的、移出了上下文的消息 id（只记在这个标签页里）。一组里有任何一条在里面，整组就是展开的：
   展开着的组又并进来一条仍然展开，拆成两组两边都还开着 */
export const goneOpen = createStore<{ ids: readonly string[] }>({ ids: [] });

/** group 是一组的全部消息：展开着的整组收回，收着的整组展开 */
export const toggleGone = (group: readonly string[]) => {
  const { ids } = goneOpen.get();
  goneOpen.set({
    ids: group.some((id) => ids.includes(id))
      ? ids.filter((k) => !group.includes(k))
      : [...ids, ...group],
  });
};
