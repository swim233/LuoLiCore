import { isStoredToolContent, type InstalledTool } from '../core/index.js';
import { clip } from './clip.js';
import { contentText } from './parts.js';
import { skippedLookup } from './worker/lookups.js';

/** 摘要最多这么多个字符 */
const summaryChars = 200;

/**
 * 工具调用给人看的两样（ADR-0019）。
 * - 调用本身是一句话的摘要：按工具名找到定义里的摘要函数（defineTool 的 summary），交给它参数与结果
 *   （还没有结果、出错、没有执行时不给，见 ToolSkipped；带图片的结果只给文字部分，与 history 一样，另给 ui）。没写摘要、摘要函数出错、返回的
 *   不是非空的字符串，都当作没写（undefined）：界面显示参数的前一截。换行压成空格，最多 summaryChars 个字符。
 * - title 是显示名（defineTool 的 title）：面板显示工具调用时用它代替工具名。换行压成空格、去掉首尾空白，
 *   是空的、不在装上的工具里（以前有过、现在删了）都是 undefined，界面照旧显示工具名。
 * 都按装上的工具给：这次回复不带的工具（如记忆的开关关着）在历史里的调用照样有
 */
export type Summarize = {
  (name: string, input: unknown, output?: unknown): string | undefined;
  title(name: string): string | undefined;
};

/** 换行等空白压成一个空格、去掉首尾空白；是空的为 undefined */
function oneLine(text: string): string | undefined {
  const line = text.replace(/\s+/g, ' ').trim();
  return line || undefined;
}

export function toolSummaries(tools: readonly InstalledTool[]): Summarize {
  const byName = new Map(
    tools.flatMap(({ definition }) =>
      definition.summary ? [[definition.name, definition.summary] as const] : [],
    ),
  );
  const titles = new Map(
    tools.flatMap(({ definition }) => {
      const title = definition.title === undefined ? undefined : oneLine(definition.title);
      return title === undefined ? [] : [[definition.name, title] as const];
    }),
  );
  const summarize = (name: string, input: unknown, output?: unknown) => {
    const summary = byName.get(name);
    if (!summary) return undefined;
    let text: unknown;
    try {
      text = summary({
        input,
        ...(output === undefined || skippedLookup(name, output)
          ? {}
          : isStoredToolContent(output)
            ? {
                output: contentText(output),
                ...(output.ui === undefined ? {} : { ui: output.ui }),
              }
            : { output }),
      });
    } catch {
      return undefined;
    }
    if (typeof text !== 'string') return undefined;
    const line = oneLine(text);
    return line === undefined ? undefined : clip(line, summaryChars);
  };
  return Object.assign(summarize, { title: (name: string) => titles.get(name) });
}

/** 没有装工具时：都没有摘要、没有显示名 */
export const noSummaries: Summarize = Object.assign(() => undefined, {
  title: () => undefined,
});
