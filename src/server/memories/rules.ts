import type { MemoryActor } from '../../core/index.js';

// 记忆的规矩（ADR-0019）：上限、留底、三个工具的名字只写在这里。记忆的服务按它检查，工具的说明、
// 报错里的数由它填进去，设置的开关按它去掉三个工具

/**
 * 上限：每个会话最多几条、合并后的那份（ADR-0042）最多几条、每条最多几个字（按码点数）、一次回复里洛璃最多改动几条
 * （面板、切段时的整理不受限）
 */
export const memoryLimits = {
  perConversation: 100,
  shared: 200,
  maxChars: 200,
  perReply: 10,
} as const;

/** 一份记忆最多几条：合并后的那份的，或者会话自己的 */
export const countLimit = (shared: boolean): number =>
  shared ? memoryLimits.shared : memoryLimits.perConversation;

/**
 * 往事（合并成的较早事件的概要，每个会话至多一条）最多几个字（按码点数）：合并、面板修改时查。往事不算在每个会话的
 * 条数里
 */
export const digestLimits = { maxChars: 1500 } as const;

/**
 * 几个会话的记忆合并以后整理时，一看就不对的界线（见 TidyStop），越过了整次不写，让她重交。整理只合重复的、往留下的里
 * 补信息，正常不会越过；没有人看着，宁可不整理：
 * - 一次最多删 deletes 条，或者不超过普通记忆条数的 1/deletesPart；
 * - 更新后的内容不短于原来的 1/contentPart；
 * - 新的往事不短于原来最长那一段的 1/digestPart，那一段最多按往事的上限算。不和几段的总长比：各段大半重复时，合成一段
 *   短很多是正常的
 */
export const tidyLimits = { deletes: 5, deletesPart: 2, contentPart: 2, digestPart: 2 } as const;

/** 不合格的里面，被上面的界线拦下的：只有它们带着改之前的数 */
export const tidyStops = <P extends object>(problems: readonly P[]) =>
  problems.filter((problem): problem is Extract<P, { before: number }> => 'before' in problem);

/** 合并往事的工具：只在合并的请求里有，不在回复的工具清单里 */
export const mergeToolName = 'merge_memories';

/**
 * 留底留几天：满这么多天的不给面板、不能恢复；洛璃服务启动时和之后每天清掉早于「现在减这么多天」的。几个会话的记忆合并
 * 之前存的原样同样留这么久，满了不能撤销（ADR-0042）
 */
export const backupDays = 30;

/** 现在减 backupDays 天（毫秒）：留底满没满 backupDays 天、该不该清，都和它比 */
export const backupCutoff = (now: Date) => now.getTime() - backupDays * 86_400_000;

/**
 * 面板删除、清空以后的撤销：凭据多少秒以后作废、内存里最多同时留几个（再多时去掉最早的）
 */
export const memoryUndo = { seconds: 60, maxTokens: 100 } as const;

/**
 * 记忆是哪一种身份改的（下面三张表按它查）：插件（`plugin:插件名`）都算 plugin。合并（merge）不在里面：它不经这三张
 * 表，留底由存储在合并的那个事务里写，日期由合并自己核对，也不在回复里
 */
export type MemoryActorKind = 'assistant' | 'panel' | 'curate' | 'plugin';

export const actorKind = (by: Exclude<MemoryActor, 'merge'>): MemoryActorKind =>
  by.startsWith('plugin:') ? 'plugin' : (by as MemoryActorKind);

/**
 * 留底：谁更新、删除时留底。洛璃（回复里的工具、切段时的整理，ADR-0026）的留，面板的不留；新增都不留
 */
export const keepsBackup: Readonly<Record<MemoryActorKind, boolean>> = {
  assistant: true,
  panel: false,
  curate: true,
  // 插件只有新增（新增不留底），这一行用不上
  plugin: false,
};

/**
 * 新增、更新时核对内容里成对的日期和星期：洛璃（回复里的工具、切段时的整理）的查，插件的同记忆工具也查，面板的不查
 */
export const checksDates: Readonly<Record<MemoryActorKind, boolean>> = {
  assistant: true,
  panel: false,
  curate: true,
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
  // 插件不在回复里
  plugin: false,
};

/** 记忆的三个工具，照发给模型的次序。设置里的记忆开关关着时，这次回复不给它们 */
export const memoryToolNames = ['add_memory', 'update_memory', 'delete_memory'] as const;
