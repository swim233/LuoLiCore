import {
  installTools,
  ToolDefinitionError,
  type InstalledTool,
  type Logger,
  type ToolDefinition,
} from '../core/index.js';
import type { Env } from './config.js';

/**
 * 核心服务装配工具清单（见 server/toolbox.ts）：清单有误时返回错误信息（启动时核心服务打到 stderr 后退出，同提示词
 * 文件出错）；
 * 缺凭据没装上的，每个用 report 提示一行并记一条 warn tools.skipped（只有工具名与缺的凭据名，
 * 不记任何值）；装上的记一条 info tools.installed（没有工具时列表为空）。
 * env 是装得上的工具的凭据的值；has 给了时，缺的凭据照它算（能由文件给出的凭据没读文件、不在 env 里时，
 * 也不算缺），不给时照 env 算。
 * 返回装上的工具，和没装上的（工具名与缺的凭据名，按清单里的先后）
 */
export function setupTools(
  definitions: readonly ToolDefinition[],
  env: Env,
  {
    logger,
    report,
    has,
  }: { logger: Logger; report: (line: string) => void; has?: (name: string) => boolean },
):
  | { ok: true; tools: InstalledTool[]; skipped: Array<{ name: string; missing: string[] }> }
  | { ok: false; error: string } {
  let setup;
  try {
    setup = installTools(definitions, env);
  } catch (error) {
    if (error instanceof ToolDefinitionError) return { ok: false, error: error.message };
    throw error;
  }
  const byName = new Map(definitions.map((definition) => [definition.name, definition]));
  const skipped = setup.skipped.map(({ name, missing }) => ({
    name,
    missing: has ? byName.get(name)!.env.filter((variable) => !has(variable)) : missing,
  }));
  for (const { name, missing } of skipped) {
    report(`工具 ${name} 未安装：缺少凭据 ${missing.join('、')}`);
    logger.warn({ tool: name, missing }, 'tools.skipped');
  }
  logger.info({ tools: setup.tools.map((tool) => tool.definition.name) }, 'tools.installed');
  return { ok: true, tools: setup.tools, skipped };
}
