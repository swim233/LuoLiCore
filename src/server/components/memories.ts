import { memoryRoutes } from '../memories/api.js';
import type { MemoryMerging } from '../memories/merge.js';
import { memoryToolNames } from '../memories/rules.js';
import type { MemoryService } from '../memories/service.js';
import { createMemoryTools } from '../memories/tools.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    /** merging：合并往事和合并以后的整理，接口用 */
    memories: MemoryService & { readonly merging: MemoryMerging };
  }
}

/** 记忆（见 ../memories/service.ts），还没迁 */
export const memories = declareComponent({
  name: 'memories',
  routes: memoryRoutes,
  tools: {
    groups: [
      {
        id: 'memory',
        title: '记忆',
        desc: '新增、更新、删除会话的记忆。',
        tools: memoryToolNames,
        master: 'LUOLI_MEMORY',
      },
    ],
    define: (memories) => createMemoryTools(memories),
    variants: { sharedMemory: (memories) => createMemoryTools(memories, { sharedMemory: true }) },
  },
});
