import type { InstalledTool, PriorNotes } from '../../core/index.js';
import { historyToolNames } from '../tool-names.js';

/**
 * system 里「之前的对话」那一节的附注（核心的 PriorNotes）：接在摘要那一节的头一句、清空的那一句的句号之前。
 * 字是用户审过的（.grill/history-search/final.md「system 里加的半句」），一字不改
 */
const historyPriorNotes: PriorNotes = {
  summary: '，需要时用 search_history、read_history 检索',
  cleared: '，原文仍可用 search_history、read_history 检索',
};

/**
 * 这一次给不给附注：两个工具这一次都会发给模型（在这次的工具清单里、不在 disabled 里）时给；只给其中一个时也不给
 * （字里提到了两个工具）。回复前问一次时插件去掉了它们，不在这里管
 */
export function historyNotesFor(
  tools: readonly InstalledTool[],
  disabled: readonly string[],
): PriorNotes | undefined {
  const offered = (name: string) =>
    !disabled.includes(name) && tools.some((tool) => tool.definition.name === name);
  return historyToolNames.every(offered) ? historyPriorNotes : undefined;
}
