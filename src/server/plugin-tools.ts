import type { InstalledTool, ToolQuota, ToolSettingValue } from '../core/index.js';
import type { PluginDeclaration } from './plugin-host/declaration.js';
import type { FeedsDb } from './feeds-db.js';
import { localDay } from './services/layer.js';
import type { Settings } from './settings/settings.js';

// 插件的工具执行时拿到的设置项和每天的计数（ADR-0023）。核心只把它们原样放进工具的 ctx（ctx.settings、
// ctx.quota），不认识插件和 feeds.db；这里由洛璃服务照插件的声明（宿主整理的，见 plugin-host/declaration.ts）算。
// 插件改成 cordis 的插件（ADR-0030）以后，插件自己的设置项从 apply 的 config 拿，ctx.settings 照旧挂着：
// - 设置项：工具所属插件声明的设置项，取设置此刻的值。挂在回复开始时取的那一份工具清单上，所以和凭据一样，保存后
//   下一次回复生效，进行中的回复照它开始时的。
// - 每天的计数：插件声明了 quotas 的工具。计数和服务的请求数记在 feeds.db 的同一张表里，按服务器的时区算一天，
//   重启后接着算；键是 tool: 加工具名（服务名里不会有冒号，不和服务的请求数撞），插件卸载、重新安装、换了插件都
//   接着算。上限取那一项设置此刻的值

/** 工具每天的计数在 feeds.db 里的键 */
export function quotaKey(tool: string): string {
  return `tool:${tool}`;
}

/** 声明了每天上限的工具今天的用量：名称、今天的数、此刻的上限 */
export type QuotaRow = { title: string; today: number; max: number };

export type PluginToolExtras = {
  /** 插件的工具：所属插件的设置项此刻的值；不是插件的工具时 undefined */
  settingsOf(tool: string): Readonly<Record<string, ToolSettingValue>> | undefined;
  /** 声明了每天上限的工具的计数口子；没声明时 undefined */
  quotaOf(tool: string): ToolQuota | undefined;
  /** 声明了每天上限的工具今天的用量；没声明时 undefined */
  quotaRow(tool: string): QuotaRow | undefined;
  /** 给一份工具清单挂上设置项此刻的值和计数口子（插件的工具才挂；别的原样） */
  attach(tools: readonly InstalledTool[]): readonly InstalledTool[];
};

/**
 * 一个工具每天的计数口子：计数记在 feeds.db（键见 quotaKey），上限取 setting 那一项此刻的值，设置里没有时用
 * fallback。插件经 ctx.quotas 注册计数时也用它（ADR-0030）
 */
export function createToolQuota({
  tool,
  setting,
  fallback,
  settings,
  feeds,
  now = () => new Date(),
}: {
  tool: string;
  setting: string;
  fallback: number;
  settings: Pick<Settings, 'pluginValue'>;
  feeds: Pick<FeedsDb, 'requestsOn' | 'reserveRequest'>;
  now?: () => Date;
}): ToolQuota {
  const key = quotaKey(tool);
  const limit = () => {
    const value = settings.pluginValue(setting);
    return typeof value === 'number' ? value : fallback;
  };
  return {
    take: () => feeds.reserveRequest(key, localDay(now()), limit()) !== undefined,
    used: () => feeds.requestsOn(key, localDay(now())),
    limit,
  };
}

export function createPluginToolExtras({
  plugins,
  settings,
  feeds,
  now = () => new Date(),
}: {
  plugins: readonly PluginDeclaration[];
  settings: Pick<Settings, 'pluginValue'>;
  /** 计数记在这里（和服务的请求数同一处） */
  feeds: Pick<FeedsDb, 'requestsOn' | 'reserveRequest'>;
  /** 现在（算哪一天用；测试里换） */
  now?: () => Date;
}): PluginToolExtras {
  // 工具 → 所属插件的设置项的名字
  const settingNames = new Map<string, readonly string[]>();
  const quotas = new Map<string, { title: string; quota: ToolQuota }>();
  for (const plugin of plugins) {
    const names = plugin.settings.map(({ name }) => name);
    for (const tool of plugin.tools) settingNames.set(tool.name, names);
    for (const { tool, setting, title } of plugin.quotas) {
      const declared = plugin.settings.find(({ name }) => name === setting);
      const fallback = declared?.kind === 'int' ? declared.default : 0;
      quotas.set(tool, {
        title,
        quota: createToolQuota({ tool, setting, fallback, settings, feeds, now }),
      });
    }
  }

  function settingsOf(tool: string): Readonly<Record<string, ToolSettingValue>> | undefined {
    const names = settingNames.get(tool);
    if (!names) return undefined;
    return Object.freeze(
      Object.fromEntries(
        names.flatMap((name) => {
          const value = settings.pluginValue(name);
          return value === undefined ? [] : [[name, value] as const];
        }),
      ),
    );
  }

  const quotaOf = (tool: string) => quotas.get(tool)?.quota;

  // 清单没换、设置项的值也没变时给上次那一份（核心按清单是不是同一份决定要不要重建呈现历史的函数）
  const allNames = [
    ...new Set(plugins.flatMap((plugin) => plugin.settings.map(({ name }) => name))),
  ];
  let memo:
    | { tools: readonly InstalledTool[]; signature: string; result: readonly InstalledTool[] }
    | undefined;

  return {
    settingsOf,
    quotaOf,
    quotaRow(tool) {
      const entry = quotas.get(tool);
      return entry && { title: entry.title, today: entry.quota.used(), max: entry.quota.limit() };
    },
    attach(tools) {
      const signature = JSON.stringify(allNames.map((name) => settings.pluginValue(name) ?? null));
      if (memo && memo.tools === tools && memo.signature === signature) return memo.result;
      const result = tools.map((tool) => {
        const own = settingsOf(tool.definition.name);
        const quota = quotaOf(tool.definition.name);
        if (!own && !quota) return tool;
        return { ...tool, ...(own ? { settings: own } : {}), ...(quota ? { quota } : {}) };
      });
      memo = { tools, signature, result };
      return result;
    },
  };
}
