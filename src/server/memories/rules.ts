import type { MemoryActor } from '../../core/index.js';

// 记忆的规矩（ADR-0019）：上限、留底、三个工具的名字只写在这里。记忆的服务按它检查，工具的说明、
// 报错里的数由它填进去，设置的开关按它去掉三个工具

/**
 * 上限：每个会话最多几条、每条最多几个字（按码点数）、一次回复里洛璃最多改动几条（面板、切段时的整理不受限）
 */
export const memoryLimits = { perConversation: 100, maxChars: 200, perReply: 10 } as const;

/**
 * 往事（合并成的较早事件的概要，每个会话至多一条）最多几个字（按码点数）：合并、面板修改时查。往事不算在每个会话的
 * 条数里
 */
export const digestLimits = { maxChars: 1500 } as const;

/** 合并记忆的工具：只在合并的请求里有，不在回复的工具清单里 */
export const mergeToolName = 'merge_memories';

/**
 * 留底留几天：满这么多天的不给面板、不能恢复；洛璃服务启动时和之后每天清掉早于「现在减这么多天」的
 */
export const backupDays = 30;

/**
 * 面板删除、清空以后的撤销：凭据多少秒以后作废、内存里最多同时留几个（再多时去掉最早的）
 */
export const memoryUndo = { seconds: 60, maxTokens: 100 } as const;

/** 记忆是哪一种身份改的：插件（`plugin:插件名`）都算 plugin */
export type MemoryActorKind = 'assistant' | 'panel' | 'curate' | 'merge' | 'plugin';

export const actorKind = (by: MemoryActor): MemoryActorKind =>
  by.startsWith('plugin:') ? 'plugin' : (by as MemoryActorKind);

/**
 * 留底：谁更新、删除时留底。洛璃（回复里的工具、切段时的整理，ADR-0026，合并记忆）的留，面板的不留；新增都不留
 */
export const keepsBackup: Readonly<Record<MemoryActorKind, boolean>> = {
  assistant: true,
  panel: false,
  curate: true,
  // 合并改的、删的，往事的旧版都留（由存储在合并的那个事务里写）
  merge: true,
  // 插件只能新增，新增不留底
  plugin: false,
};

/**
 * 新增、更新时核对内容里成对的日期和星期：洛璃（回复里的工具、切段时的整理、合并的往事和更新）的查，插件的同记忆
 * 工具也查，面板的不查
 */
export const checksDates: Readonly<Record<MemoryActorKind, boolean>> = {
  assistant: true,
  panel: false,
  curate: true,
  merge: true,
  plugin: true,
};

/**
 * 受「一次回复最多改动几条」（memoryLimits.perReply）管的：只有回复里的工具。面板、切段时的整理
 * （ADR-0026，用户定的）不受限，只受每个会话的条数上限管
 */
export const limitsPerReply: Readonly<Record<MemoryActorKind, boolean>> = {
  assistant: true,
  panel: false,
  curate: false,
  // 合并不在回复里
  merge: false,
  // 插件不在回复里
  plugin: false,
};

/** 记忆的三个工具，照发给模型的次序。设置里的记忆开关关着时，这次回复不给它们 */
export const memoryToolNames = ['add_memory', 'update_memory', 'delete_memory'] as const;
