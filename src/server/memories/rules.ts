import type { MemoryActor } from '../../core/index.js';

// 记忆的规矩（ADR-0019）：上限、留底、三个工具的名字只写在这里。记忆的服务按它检查，工具的说明、
// 报错里的数由它填进去，设置的开关按它去掉三个工具

/** 上限：每个会话最多几条、每条最多几个字（按码点数）、一次回复里洛璃最多改动几条（面板不受限） */
export const memoryLimits = { perConversation: 100, maxChars: 200, perReply: 10 } as const;

/** 留底：谁更新、删除时留底。洛璃（工具）的留，面板的不留；新增都不留 */
export const keepsBackup: Readonly<Record<MemoryActor, boolean>> = {
  assistant: true,
  panel: false,
};

/** 记忆的三个工具，照发给模型的次序。设置里的记忆开关关着时，这次回复不给它们 */
export const memoryToolNames = ['add_memory', 'update_memory', 'delete_memory'] as const;
