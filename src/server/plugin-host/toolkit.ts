import type { InstalledTool, Logger } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import type { CredentialSecrets } from '../credentials.js';
import type { MonitorDoc } from '../monitors/docs.js';
import { createPluginToolExtras, type PluginToolExtras } from '../plugin-tools.js';
import type { ServiceLayer } from '../services/layer.js';
import type { Settings, SettingsCheck } from '../settings/settings.js';
import { toolSummaries, type Summarize } from '../tool-summary.js';
import {
  createToolBox,
  createToolCatalog,
  type ToolBox,
  type ToolCatalog,
  type ToolSource,
} from '../toolbox.js';
import type { PluginDeclaration } from './declaration.js';
import { countsFrom, type RequestCounts } from '../request-counts.js';

// 工具箱跟着插件变（ADR-0030）：工具箱（toolbox.ts）照一份不变的插件声明建；插件运行中会安装、卸载、按新的配置
// 重新安装，每次变了这里就照宿主此刻的插件（host.plugins()）重新定 catalog、计数、工具箱，旧的那一份丢掉。
// 呈现历史用的工具另记一份（这次运行里见过的全部工具，卸载的也留着），交给会话管理和界面摘要

export type Toolkit = {
  /**
   * 照这份插件重建。strict（启动时第一次）：查元文档，缺凭据、停用的服务、缺凭据的工具打到 stderr；否则这些只
   * 记日志。凭据齐了检查不过的服务、凭据文件读不了的工具两种都是不装、提示一行（同一个原因只说一次）。define 在 catalog 定下来以后、建工具箱以前调用（核心服务在这里把工具的开关、服务的三项
   * 并进设置）。返回这一次新装上的服务
   */
  rebuild(
    plugins: readonly PluginDeclaration[],
    options: { strict: boolean },
  ): Promise<{ ok: true; installed: string[] } | { ok: false; error: string }>;
  catalog(): ToolCatalog;
  toolbox(): ToolBox;
  extras(): PluginToolExtras;
  /** 建这一份工具箱用的插件声明 */
  plugins(): readonly PluginDeclaration[];
  /**
   * 这次运行里见过的全部工具（同名的换成最新的那一份；卸载的照旧在）：会话管理呈现历史用。变了时给新的数组
   */
  historyTools(): readonly InstalledTool[];
  /** 界面摘要：照 historyTools 现算 */
  readonly summarize: Summarize;
  /** 保存之前的检查：转给此刻的工具箱 */
  readonly check: SettingsCheck;
};

export function createToolkit({
  settings,
  env,
  layer,
  secrets,
  counts,
  logger,
  report,
  components,
  given,
  canSendTo,
  monitorDoc,
  define,
}: {
  settings: Settings;
  env: Env;
  layer: ServiceLayer;
  secrets: CredentialSecrets;
  /** 每天的次数，每次取此刻的；这次运行没有时服务和有上限的插件工具都停（见 toolbox.ts） */
  counts: () => RequestCounts | undefined;
  logger: Logger;
  report: (line: string) => void;
  /** 组件的清单：工具照它的先后排 */
  components: readonly ToolSource[];
  /** 一个组件给出的东西，每次取此刻的；没启动时没有 */
  given: (component: string) => unknown;
  /** 这个平台的会话发不发得了文件；不知道平台时算发不了 */
  canSendTo: (platform: string | undefined) => boolean;
  /** 元文档；测试里换成临时文件 */
  monitorDoc?: MonitorDoc;
  define: (catalog: ToolCatalog) => Promise<void>;
}): Toolkit {
  let current:
    | {
        plugins: readonly PluginDeclaration[];
        catalog: ToolCatalog;
        toolbox: ToolBox;
        extras: PluginToolExtras;
      }
    | undefined;
  let history: readonly InstalledTool[] = [];
  let summaries = toolSummaries(history);

  /** 记下见过的工具：同名的换成新的那一份，新的接在后面；没变时不换数组 */
  function remember(tools: readonly InstalledTool[]): void {
    const next = [...history];
    let changed = false;
    for (const tool of tools) {
      const index = next.findIndex(({ definition }) => definition.name === tool.definition.name);
      if (index >= 0) {
        if (next[index] === tool) continue;
        next[index] = tool;
      } else {
        next.push(tool);
      }
      changed = true;
    }
    if (!changed) return;
    history = next;
    summaries = toolSummaries(history);
  }

  const summarize: Summarize = Object.assign(
    (name: string, input: unknown, output?: unknown) => summaries(name, input, output),
    { title: (name: string) => summaries.title(name) },
  );

  const need = () => {
    if (!current) throw new Error('工具箱尚未创建');
    return current;
  };
  // 配置有误的服务、凭据文件读不了的工具提示过的原因：每次重建传同一份，同一个原因只说一次
  const failures = new Map<string, string>();
  const toolFailures = new Map<string, string>();

  return {
    async rebuild(plugins, { strict }) {
      const built = createToolCatalog({
        plugins,
        layer: () => layer,
        components,
        given,
        ...(monitorDoc ? { monitorDoc } : {}),
        checkDoc: strict,
      });
      if (!built.ok) return built;
      const { catalog } = built;
      await define(catalog);
      const extras = createPluginToolExtras({
        plugins,
        settings,
        feeds: countsFrom(counts),
      });
      const before = new Set(layer.services.map(({ name }) => name));
      const box = createToolBox({
        plugins,
        catalog,
        settings,
        extras,
        env,
        layer,
        secrets,
        logger,
        report,
        counts,
        canSendTo,
        lenient: !strict,
        previousTools: current?.toolbox.installed() ?? [],
        failures,
        toolFailures,
      });
      if (!box.ok) return box;
      current = { plugins, catalog, toolbox: box.toolbox, extras };
      remember([...catalog.tools, ...catalog.workerTools]);
      const installed = layer.services.map(({ name }) => name).filter((name) => !before.has(name));
      return { ok: true, installed };
    },
    catalog: () => need().catalog,
    toolbox: () => need().toolbox,
    extras: () => need().extras,
    plugins: () => need().plugins,
    historyTools: () => history,
    summarize,
    check: (next, touched) => (current ? current.toolbox.check(next, touched) : []),
  };
}
