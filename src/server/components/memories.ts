import { memoryRoutes } from '../memories/api.js';
import {
  createMemoryMerging,
  mergeNotifier,
  startMemoryMergeSchedule,
  type MemoryMerging,
} from '../memories/merge.js';
import { startBackupPruning } from '../memories/prune.js';
import { memoryToolNames } from '../memories/rules.js';
import { createMemoryService, type MemoryService } from '../memories/service.js';
import { createMemoryTools } from '../memories/tools.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    /** merging：合并往事和合并以后的整理，接口用 */
    memories: MemoryService & { readonly merging: MemoryMerging };
  }
}

/**
 * 记忆（见 ../memories/service.ts）：洛璃的三个工具和面板的接口都经过它。main.ts 等它有了结果才安装插件：插件安装时就会用
 * ctx.memories；几个会话的记忆自动合并成一份（ADR-0042）也要在插件、接口、前端都没有起来时做完
 */
export const memories = defineComponent({
  name: 'memories',
  title: '记忆',
  affects: '无法查看、新增、更新、删除和合并记忆，已保存的记忆仍用于回复',
  needs: [
    'clock',
    'settings',
    'storage',
    'fileStore',
    'prompts',
    'slots',
    'replyActive',
    'mergeSettings',
    'push',
  ],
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
  routes: memoryRoutes,
  async start(
    { clock, settings, storage, fileStore, prompts, slots, replyActive, mergeSettings, push },
    { bus, logger, quiesce, defer, run },
  ) {
    const now = () => clock.now();
    const service = createMemoryService({
      storage,
      logger,
      now,
      active: replyActive,
      owner: () => settings.values().LUOLI_TELEGRAM_OWNER,
      groups: () => settings.values().LUOLI_TELEGRAM_CHATS,
    });
    defer(slots.relatedMemories.register(() => service.shared.fromGroups()));
    // 合并往事：一个会话同时只有一次（定时的和面板的「合并往事」共用）。模型调用、工具调用记在那个会话下。合并后的那份的整理
    // （ADR-0042）也在这里
    const merging = createMemoryMerging({
      storage,
      service,
      prompts,
      settings: mergeSettings,
      fileStore,
      logger,
      notify: mergeNotifier(push),
      now,
      enabled: () => settings.values().LUOLI_MEMORY,
    });
    // 进行中的合并、整理（定时的、手动的）中止
    quiesce(() => merging.close());

    // owner 清空、换了人时，原来的私聊不再用合并后的那份记忆；没有运行时改的，现在对一遍
    bus.on('settings:changed', ({ names }) => {
      if (names.includes('LUOLI_TELEGRAM_OWNER')) void service.shared.ownerChanged();
    });
    await service.shared.ownerChanged();
    if (settings.values().LUOLI_MEMORY) await service.shared.joinFirst();

    run(() => {
      // 留底满 30 天清掉：现在清一次，之后每 24 小时清一次；开关关着时照样清。退出时正在清的那一次做完
      const pruning = startBackupPruning({ storage, logger, clock });
      quiesce(() => pruning.stop());
      // 几个会话的记忆合并以后还没整理过的，请求一次模型整理重复的，在后台做，不等
      const tidied = merging.tidy().done;
      // 定时合并往事：每天 04:00 一次；今天的 04:00 已过、今天还没做过时，现在补做一次，排在上面的整理后面。到点时看记忆的
      // 总开关和定期合并的开关
      const schedule = startMemoryMergeSchedule({
        storage,
        merging,
        enabled: () => {
          const { LUOLI_MEMORY, LUOLI_MEMORY_MERGE } = settings.values();
          return LUOLI_MEMORY && LUOLI_MEMORY_MERGE;
        },
        logger,
        clock,
        after: tidied,
      });
      quiesce(() => schedule.stop());
    });
    return { ...service, merging };
  },
});
