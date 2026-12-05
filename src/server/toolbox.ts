import {
  installTools,
  ToolDefinitionError,
  type InstalledTool,
  type Logger,
  type ToolDefinition,
} from '../core/index.js';
import type { Plugin, ServiceDefinition } from '../plugin-api.js';
import type { Env } from '../shared/config.js';
import { setupTools } from '../shared/tools.js';
import {
  CredentialError,
  pluginCredentials,
  settingsCredentials,
  type CredentialSecrets,
  type CredentialSource,
} from './credentials.js';
import type { MemoryService } from './memories/service.js';
import { createMemoryTools } from './memories/tools.js';
import { createMonitorDoc, monitorDocClash, type MonitorDoc } from './monitors/docs.js';
import { createReadFeedTool, createTryMonitorTool } from './monitors/tools.js';
import {
  declaredLimits,
  installServices,
  prepareService,
  type InstalledService,
  type ServiceLimits,
} from './services/install.js';
import { serviceInfoOf, type ServiceLayer } from './services/layer.js';
import { createServiceTools } from './services/tools.js';
import { limitNames, serviceEnabledFrom, serviceLimitsFrom } from './settings/plugin-settings.js';
import type {
  PluginValue,
  Settings,
  SettingsCheck,
  SettingsNext,
  UpdateProblem,
} from './settings/settings.js';
import type { TaskService } from './tasks/service.js';
import { createTaskTools } from './tasks/tools.js';

// 工具箱（ADR-0014、ADR-0023）：插件声明的服务和工具此刻装没装上、此刻的工具清单。启动时照合并好的设置装一次；
// 运行中改了插件的项（凭据、设置项、服务的开关和两项限制）以后由 refresh 照当时的设置重新算：服务层换成此刻
// 安装着的服务，工具清单换成新的一份（回复、摘要开始时经设置来源取）。
// 一个服务此刻算安装：开关开着，必需的凭据都齐，检查通过。工具的次序：插件的工具（凭据齐了的）、读文档与调服务
// 两个工具（至少一个服务安装着时）、任务的四个工具（这时带上监听的部分）、试跑监听与查动态两个工具（同读文档）、
// 记忆的三个工具

/** 任务工具、试跑监听、查动态要的任务服务 */
type Tasks = Pick<
  TaskService,
  'create' | 'list' | 'cancelIn' | 'update' | 'now' | 'monitorStatus' | 'allows' | 'readFeed'
>;

/** 一个服务没安装的原因：缺凭据、停用（开关关着）、配置检查没过（运行中才会有） */
export type UninstalledReason = 'missing' | 'disabled' | 'config';

export type ToolBox = {
  /** 此刻的工具清单，照发给模型的次序；安装情况变了以后是新的一份（没变时是同一份） */
  tools(): readonly InstalledTool[];
  /**
   * 全部可能出现的工具（启动时定下来）：插件的全部工具，声明了服务时连同服务的四个工具、带监听的任务工具，
   * 加上记忆的三个工具。呈现历史里的工具调用、界面摘要和显示名用它：一个工具此刻卸下、停用了，历史里它的
   * 调用照旧呈现、照旧显示。服务的工具里的服务、接口名称照全部声明了的服务写。不发给模型，不执行
   */
  readonly catalog: readonly InstalledTool[];
  /**
   * 此刻没装上的插件工具：工具名、缺的凭据（照插件清单的先后；运行中由文件给出的凭据读不了的也在这里，缺的是空的）
   */
  skippedTools(): ReadonlyArray<{ name: string; missing: string[] }>;
  /** 插件的凭据（当前的设置）：服务的情况里「设没设」照它 */
  readonly credentials: Pick<CredentialSource, 'has'>;
  /** 服务的护栏（两项设置此刻的值） */
  limits(definition: ServiceDefinition): ServiceLimits;
  /** 服务的开关此刻开没开 */
  enabled(definition: ServiceDefinition): boolean;
  /**
   * 照当前的设置重新算服务和工具的安装情况（改了插件的项以后调用）：服务层换成此刻安装着的服务，工具清单换成新的
   * 一份；装上、卸下的服务和工具各记一行日志（不记值）。返回这一次新装上的服务
   */
  refresh(): { installed: string[] };
  /**
   * 保存之前的检查（ADR-0023，登记给设置的 addCheck）：这次修改动了某个服务的凭据或开关、改完以后这个服务开着
   * 而且必需的凭据都齐时，照安装的那一套检查它；凭据齐了的插件工具，由文件给出的凭据读一遍。不过时给出
   * config 的问题，记在说得出的那个凭据上，说不出时记在这次改的、属于这个服务的第一项凭据上（只改了开关时
   * 记在开关上）
   */
  check: SettingsCheck;
};

/**
 * 启动时建工具箱：照当前的设置装上服务（见 installServices：停用的、缺凭据的各提示一行，配置有误时返回错误
 * 信息）和工具（缺凭据的各提示一行）。插件清单的声明要先查过（checkPlugins）。声明了服务时元文档要读得了、
 * 不能有服务叫 monitor；全部可能出现的工具（catalog）照工具的规则查一遍（重名等），运行中换工具清单时不会
 * 再出这种错。有误时返回错误信息（服务打到 stderr 后退出）
 */
export function createToolBox({
  plugins,
  settings,
  env,
  layer,
  tasks,
  memories,
  secrets,
  logger,
  report,
  monitorDoc = createMonitorDoc(),
}: {
  plugins: readonly Plugin[];
  settings: Pick<Settings, 'pluginItems' | 'pluginValue' | 'catalog'>;
  /** 启动时的环境变量（能由文件给出的凭据的 fileEnv 只认它） */
  env: Env;
  /** 服务层：安装着的服务由工具箱换 */
  layer: ServiceLayer;
  /** 任务服务、记忆的服务要等包过一层的存储建好才有：工具执行时才取 */
  tasks: () => Tasks;
  memories: () => Pick<MemoryService, 'assistant'>;
  /** 这次运行里见过的凭据的值：装上的服务的凭据、由凭据算出的主机名记进去 */
  secrets: Pick<CredentialSecrets, 'add' | 'list'>;
  logger: Logger;
  /** 启动时的提示（打到 stderr） */
  report: (line: string) => void;
  /** 元文档；测试里换成临时文件 */
  monitorDoc?: MonitorDoc;
}): { ok: true; toolbox: ToolBox } | { ok: false; error: string } {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);
  const credentials = settingsCredentials({ settings, env });
  const limits = serviceLimitsFrom(settings);
  const enabled = serviceEnabledFrom(settings);

  // 声明了服务时，运行中随时可能装上：元文档和服务名现在就查
  if (declared.length > 0) {
    const problem = monitorDocClash(declared) ?? monitorDoc.check();
    if (problem) return { ok: false, error: problem };
  }

  // 全部可能出现的工具：服务的工具照全部声明了的服务写（只用来呈现、显示，不执行）
  const declaredInfos = declared.map((definition) =>
    serviceInfoOf(definition, declaredLimits(definition)),
  );
  const everyLayer = {
    services: declaredInfos,
    call: layer.call,
    check: layer.check,
    readDoc: layer.readDoc,
  };
  const catalogDefinitions = definitionsFor(declared.length > 0 ? everyLayer : undefined);
  try {
    installTools(catalogDefinitions, {});
  } catch (error) {
    if (error instanceof ToolDefinitionError) return { ok: false, error: error.message };
    throw error;
  }
  const catalog = catalogDefinitions.map((definition): InstalledTool => ({ definition, env: {} }));

  /**
   * 这一刻的工具定义：插件的工具在前；至少一个服务安装着时（给了 serving）接上服务的工具、带监听的任务工具、
   * 试跑监听、查动态；最后是记忆的三个工具
   */
  function definitionsFor(
    serving: Pick<ServiceLayer, 'services' | 'call' | 'check' | 'readDoc'> | undefined,
  ): ToolDefinition[] {
    if (!serving) {
      return [...pluginTools, ...createTaskTools(tasks), ...createMemoryTools(memories)];
    }
    return [
      ...pluginTools,
      ...createServiceTools(serving, { monitorDoc }),
      ...createTaskTools(tasks, { monitors: { services: serving.services } }),
      createTryMonitorTool({ layer: serving, checkConversation: (id) => tasks().allows(id) }),
      createReadFeedTool({ tasks }),
      ...createMemoryTools(memories),
    ];
  }

  /**
   * 凭据齐了的插件工具取它们的值（由文件给出的这时才读）。读不了的工具记下问题（启动时报错退出，运行中照没装上
   * 处理）；缺凭据的不取（之后不装）
   */
  function toolEnv(definitions: readonly ToolDefinition[]): {
    env: Record<string, string>;
    failed: Map<string, string[]>;
  } {
    const values: Record<string, string> = {};
    const failed = new Map<string, string[]>();
    for (const definition of definitions) {
      if (!definition.env.every((name) => credentials.has(name))) continue;
      const problems: string[] = [];
      const own: Record<string, string> = {};
      for (const name of definition.env) {
        try {
          own[name] = credentials.read(name) ?? '';
        } catch (error) {
          if (!(error instanceof CredentialError)) throw error;
          problems.push(error.message);
        }
      }
      if (problems.length > 0) failed.set(definition.name, problems);
      else Object.assign(values, own);
    }
    return { env: values, failed };
  }

  /** 装上的服务的凭据、由凭据算出的主机名记进 secrets，换进服务层 */
  function serve(services: readonly InstalledService[]): void {
    for (const service of services) for (const value of service.secrets) secrets.add(value);
    layer.install(services);
  }

  // 启动时：服务
  const startup = installServices(declared, credentials, { logger, report, limits, enabled });
  if (!startup.ok) return startup;
  serve(startup.services);

  // 启动时：工具
  const startDefinitions = definitionsFor(layer.services.length > 0 ? layer : undefined);
  const startEnv = toolEnv(startDefinitions);
  if (startEnv.failed.size > 0) {
    return {
      ok: false,
      error: [...startEnv.failed]
        .flatMap(([tool, problems]) => problems.map((text) => `工具 ${tool} 的配置有误：${text}`))
        .join('\n'),
    };
  }
  const setup = setupTools(startDefinitions, startEnv.env, {
    logger,
    report,
    has: credentials.has,
  });
  if (!setup.ok) return setup;
  let current: readonly InstalledTool[] = setup.tools;
  let skipped = setup.skipped;

  function refresh(): { installed: string[] } {
    const before = new Set(layer.services.map(({ name }) => name));
    const services: InstalledService[] = [];
    const nextReasons = new Map<string, UninstalledReason>();
    for (const definition of declared) {
      if (!enabled(definition)) {
        nextReasons.set(definition.name, 'disabled');
        continue;
      }
      const prepared = prepareService(definition, credentials, limits(definition), secrets.list());
      if (prepared.kind === 'installed') services.push(prepared.service);
      else nextReasons.set(definition.name, prepared.kind === 'missing' ? 'missing' : 'config');
      // 保存之前检查过；这里还没过（如文件在那之后读不了了）只记日志，照没安装处理
      if (prepared.kind === 'invalid') {
        logger.error(
          { service: definition.name, problems: prepared.problems.length },
          'services.config_failed',
        );
      }
    }
    serve(services);

    const definitions = definitionsFor(layer.services.length > 0 ? layer : undefined);
    const { env: values, failed } = toolEnv(definitions);
    for (const [tool, problems] of failed) {
      logger.error({ tool, problems: problems.length }, 'tools.config_failed');
    }
    const usable = definitions.filter(({ name }) => !failed.has(name));
    const previous = current;
    try {
      const installed = installTools(usable, values);
      current = installed.tools;
      const skippedNames = new Set([
        ...installed.skipped.map(({ name }) => name),
        ...failed.keys(),
      ]);
      // 照清单的先后；由文件给出的凭据读不了的也算没装上（凭据都设了，缺的是空的）
      skipped = definitions
        .filter(({ name }) => skippedNames.has(name))
        .map(({ name, env }) => ({
          name,
          missing: env.filter((variable) => !credentials.has(variable)),
        }));
    } catch (error) {
      // 全部可能出现的工具启动时查过，不该到这里；万一到了，照旧用原来的清单
      logger.error(
        { error: error instanceof Error ? error.message : String(error) },
        'tools.refresh_failed',
      );
    }

    // 日志：装上、卸下的服务和工具，不记值
    const after = new Set(layer.services.map(({ name }) => name));
    const installed = [...after].filter((name) => !before.has(name));
    if (installed.length > 0) logger.info({ services: installed }, 'services.installed');
    for (const name of before) {
      if (!after.has(name)) {
        logger.info({ service: name, reason: nextReasons.get(name) }, 'services.uninstalled');
      }
    }
    const toolNames = (tools: readonly InstalledTool[]) =>
      tools.map(({ definition }) => definition.name);
    const was = new Set(toolNames(previous));
    const now = new Set(toolNames(current));
    const addedTools = [...now].filter((name) => !was.has(name));
    const removedTools = [...was].filter((name) => !now.has(name));
    if (addedTools.length > 0) logger.info({ tools: addedTools }, 'tools.installed');
    if (removedTools.length > 0) logger.info({ tools: removedTools }, 'tools.uninstalled');
    return { installed };
  }

  function check(next: SettingsNext, touched: readonly string[]): UpdateProblem[] {
    const valueOf = (name: string): PluginValue =>
      next.plugin.find((item) => item.name === name)?.value;
    const nextCredentials: CredentialSource = pluginCredentials({
      items: () => next.plugin,
      catalog: settings.catalog,
      env,
    });
    const nextLimits = serviceLimitsFrom({ pluginValue: valueOf });
    const nextEnabled = serviceEnabledFrom({ pluginValue: valueOf });
    // 这次送来的凭据的值也要抹（检查给的话里不该有，以防万一）
    const extra = [
      ...secrets.list(),
      ...next.plugin.flatMap((item) => (typeof item.value === 'string' ? [item.value] : [])),
    ];
    const problems: UpdateProblem[] = [];
    const add = (name: string, text: string) => {
      if (
        !problems.some(
          (entry) =>
            entry.name === name && entry.problem.code === 'config' && entry.problem.text === text,
        )
      ) {
        problems.push({ name, problem: { code: 'config', text } });
      }
    };
    const isCredential = (name: string) =>
      settings.catalog.pluginOf(name)?.owner.role === 'credential';

    for (const definition of declared) {
      const names = limitNames(definition.name);
      const first = touched.find((name) => definition.env.includes(name));
      if (first === undefined && !touched.includes(names.enabled)) continue;
      if (!nextEnabled(definition)) continue;
      const prepared = prepareService(definition, nextCredentials, nextLimits(definition), extra);
      if (prepared.kind !== 'invalid') continue;
      for (const { text, variable } of prepared.problems) {
        add(variable && isCredential(variable) ? variable : (first ?? names.enabled), text);
      }
    }
    for (const definition of pluginTools) {
      if (!touched.some((name) => definition.env.includes(name))) continue;
      if (!definition.env.every((name) => nextCredentials.has(name))) continue;
      for (const name of definition.env) {
        try {
          nextCredentials.read(name);
        } catch (error) {
          if (!(error instanceof CredentialError)) throw error;
          add(error.variable, error.message);
        }
      }
    }
    return problems;
  }

  return {
    ok: true,
    toolbox: {
      tools: () => current,
      catalog,
      skippedTools: () => skipped,
      credentials,
      limits,
      enabled,
      refresh,
      check,
    },
  };
}
