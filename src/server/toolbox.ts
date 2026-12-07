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
import { memoryToolNames } from './memories/rules.js';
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
import {
  limitNames,
  serviceEnabledFrom,
  serviceLimitsFrom,
  toolEnabledFrom,
} from './settings/plugin-settings.js';
import type {
  PluginValue,
  Settings,
  SettingsCheck,
  SettingsNext,
  UpdateProblem,
} from './settings/settings.js';
import type { PluginToolExtras } from './plugin-tools.js';
import { createSendFileTools, sendFileToolNames, type SendFilesDeps } from './send-files/tools.js';
import type { TaskService } from './tasks/service.js';
import { createTaskTools } from './tasks/tools.js';
import type { SettingsToolGroup } from './types.js';

// 工具箱（ADR-0014、ADR-0023）：插件声明的服务和工具此刻装没装上、此刻的工具清单。
// 先由 createToolCatalog 定下全部可能出现的工具（catalog：每个工具的开关、组、历史的呈现、显示名都照它），
// 再由 createToolBox 照合并好的设置装一次；运行中改了插件的项（凭据、设置项、服务的开关和两项限制）以后由
// refresh 照当时的设置重新算：服务层换成此刻安装着的服务，工具清单换成新的一份（回复、摘要开始时经设置来源取）。
// 一个服务此刻算安装：开关开着，必需的凭据都齐，检查通过。工具的次序：插件的工具（凭据齐了的）、读文档与调服务
// 两个工具（至少一个服务安装着时）、任务的四个工具（这时带上监听的部分）、试跑监听与查动态两个工具（同读文档）、
// 记忆的三个工具、发送文件的两个工具（ADR-0024）。工具的开关（LUOLI_TOOL_*）关着的不发给模型（经核心的 disabledTools）；「测试监听」关着时，
// 任务工具里监听的部分一并去掉

/** 任务工具、试跑监听、查动态要的任务服务 */
type Tasks = Pick<
  TaskService,
  'create' | 'list' | 'cancelIn' | 'update' | 'now' | 'monitorStatus' | 'allows' | 'readFeed'
>;

/** 工具的定义里要的服务层：服务的清单（说明里列的、结果里的名称）和三个口子 */
type ServingLayer = Pick<ServiceLayer, 'services' | 'call' | 'check' | 'readDoc'>;

/** 「测试监听」：它的开关关着时，任务工具里监听的部分一并去掉（ADR-0023） */
const tryMonitorName = 'try_monitor';

/** 一个服务没安装的原因：缺凭据、停用（开关关着）、配置检查没过（运行中才会有） */
export type UninstalledReason = 'missing' | 'disabled' | 'config';

/** 一个工具：名字、显示名（没有显示名的是工具名）、来自哪个插件（核心服务自己的没有） */
export type ToolEntry = { readonly name: string; readonly title: string; readonly plugin?: string };

/**
 * 全部可能出现的工具（启动时定下来，ADR-0023）：插件的全部工具，声明了服务时连同服务的四个工具、带监听的任务
 * 工具，加上记忆的三个工具、发送文件的两个工具。每个工具的开关、组照它；呈现历史里的工具调用、界面摘要和显示名用它：一个工具此刻
 * 卸下、停用了，历史里它的调用照旧呈现、照旧显示。服务的工具里的服务、接口名称照全部声明了的服务写
 */
export type ToolCatalog = {
  /** 全部可能出现的工具，照发给模型的次序（交给核心呈现历史、交给界面摘要；不该发给模型） */
  readonly tools: readonly InstalledTool[];
  /** 同一组工具的名字、显示名、插件 */
  readonly entries: readonly ToolEntry[];
  /** 工具的组（见 SettingsToolGroup） */
  readonly groups: readonly SettingsToolGroup[];
  /** 至少一个服务安装着时才有的工具（读文档、调服务、试跑监听、查动态） */
  readonly needsService: ReadonlySet<string>;
  /** 能测试凭据的工具（插件声明了测试方法的，ADR-0023） */
  readonly testable: ReadonlySet<string>;
  /**
   * 这一刻的工具定义（工具箱用）：插件的工具在前；给了 serving（至少一个服务安装着）时接上服务的工具、任务
   * 工具、试跑监听、查动态，monitors 为 false 时（「测试监听」关着）任务工具不带监听的部分、没有试跑监听；最后是
   * 记忆的三个工具、发送文件的两个工具
   */
  definitions(serving: ServingLayer | undefined, monitors?: boolean): ToolDefinition[];
};

/**
 * 核心服务自己的几组工具（ADR-0023），照这个次序接在插件的组后面；组里的工具照发给模型的次序。字照面板原来的
 * （src/web/widgets/settings/schema.ts 的 TOOL_GROUPS）
 */
const coreGroups: ReadonlyArray<Omit<SettingsToolGroup, 'tools'> & { tools: readonly string[] }> = [
  {
    id: 'services',
    title: '外部服务',
    desc: '阅读服务文档，调用已安装的服务。',
    tools: ['read_docs', 'call_service'],
    needsService: true,
  },
  {
    id: 'tasks',
    title: '任务',
    desc: '创建、查看、修改、取消定时任务与监听任务。',
    tools: ['create_task', 'list_tasks', 'update_task', 'cancel_task'],
  },
  {
    id: 'monitors',
    title: '监听',
    desc: '测试监听任务的描述，查看监听任务保存的条目。',
    tools: [tryMonitorName, 'read_feed'],
    needsService: true,
  },
  {
    id: 'memory',
    title: '记忆',
    desc: '新增、更新、删除会话的记忆。',
    tools: memoryToolNames,
    master: 'LUOLI_MEMORY',
  },
  {
    id: 'files',
    title: '发送文件',
    desc: '把网上的文件或写好的文本文件发到会话中。',
    tools: sendFileToolNames,
  },
];

/** 核心服务自己的几组工具的 id：插件名不能是它们（插件的组的 id 是插件名） */
export const coreGroupIds: readonly string[] = coreGroups.map(({ id }) => id);

/**
 * 定下全部可能出现的工具（启动时，合并设置之前做：每个工具的开关要并进设置的那张表）。插件清单的声明要先查过
 * （checkPlugins）。声明了服务时元文档要读得了、不能有服务叫 monitor（运行中随时可能装上）；全部可能出现的
 * 工具照工具的规则查一遍（重名等），运行中换工具清单时不会再出这种错。有误时返回错误信息（服务打到 stderr 后
 * 退出）。服务层、任务服务、记忆的服务都在工具执行时才取
 */
export function createToolCatalog({
  plugins,
  layer,
  tasks,
  memories,
  sendFiles,
  monitorDoc = createMonitorDoc(),
}: {
  plugins: readonly Plugin[];
  /** 服务层（catalog 里的工具执行时才取） */
  layer: () => Pick<ServiceLayer, 'call' | 'check' | 'readDoc'>;
  tasks: () => Tasks;
  memories: () => Pick<MemoryService, 'assistant' | 'curate'>;
  /** 发送文件的两个工具要的请求器、投递方、查平台（工具执行时才取） */
  sendFiles: () => SendFilesDeps;
  /** 元文档；测试里换成临时文件 */
  monitorDoc?: MonitorDoc;
}): { ok: true; catalog: ToolCatalog } | { ok: false; error: string } {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);

  // 声明了服务时，运行中随时可能装上：元文档和服务名现在就查
  if (declared.length > 0) {
    const problem = monitorDocClash(declared) ?? monitorDoc.check();
    if (problem) return { ok: false, error: problem };
  }

  function definitions(serving: ServingLayer | undefined, monitors = true): ToolDefinition[] {
    if (!serving) {
      return [
        ...pluginTools,
        ...createTaskTools(tasks),
        ...createMemoryTools(memories),
        ...createSendFileTools(sendFiles),
      ];
    }
    return [
      ...pluginTools,
      ...createServiceTools(serving, { monitorDoc }),
      ...createTaskTools(
        tasks,
        monitors ? { monitors: { services: serving.services } } : { services: serving.services },
      ),
      ...(monitors
        ? [createTryMonitorTool({ layer: serving, checkConversation: (id) => tasks().allows(id) })]
        : []),
      createReadFeedTool({ tasks }),
      ...createMemoryTools(memories),
      ...createSendFileTools(sendFiles),
    ];
  }

  // 服务的工具照全部声明了的服务写（说明、界面摘要里的名称）；执行时经此刻的服务层
  const every: ServingLayer = {
    services: declared.map((definition) => serviceInfoOf(definition, declaredLimits(definition))),
    call: (...args) => layer().call(...args),
    check: (...args) => layer().check(...args),
    readDoc: (...args) => layer().readDoc(...args),
  };
  const all = definitions(declared.length > 0 ? every : undefined);
  try {
    installTools(all, {});
  } catch (error) {
    if (error instanceof ToolDefinitionError) return { ok: false, error: error.message };
    throw error;
  }

  const pluginOf = new Map(
    plugins.flatMap((plugin) => plugin.tools.map((tool) => [tool.name, plugin.name] as const)),
  );
  const entries: ToolEntry[] = all.map(({ name, title }) => {
    const plugin = pluginOf.get(name);
    return { name, title: title ?? name, ...(plugin !== undefined ? { plugin } : {}) };
  });
  const withoutServices = new Set(definitions(undefined).map(({ name }) => name));
  return {
    ok: true,
    catalog: {
      tools: all.map((definition): InstalledTool => ({ definition, env: {} })),
      entries,
      groups: groupsOf(plugins, entries),
      needsService: new Set(
        entries.flatMap(({ name }) => (withoutServices.has(name) ? [] : [name])),
      ),
      testable: new Set(plugins.flatMap((plugin) => plugin.probes.map(({ tool }) => tool))),
      definitions,
    },
  };
}

/**
 * 工具的组：每个带工具的插件一组（照插件清单的先后；名称是插件声明的，没写时是第一个工具的显示名），然后是核心
 * 服务自己的几组，最后是落不进哪一组的工具各自一组（名称是显示名）。组里的工具照发给模型的次序；一个工具都
 * 没有的组不列（一个服务都没声明时没有外部服务、监听两组）
 */
function groupsOf(plugins: readonly Plugin[], entries: readonly ToolEntry[]): SettingsToolGroup[] {
  const titleOf = new Map(entries.map(({ name, title }) => [name, title]));
  const names = entries.map(({ name }) => name);
  const groups: SettingsToolGroup[] = [];
  for (const plugin of plugins) {
    if (plugin.tools.length === 0) continue;
    const own = new Set(plugin.tools.map(({ name }) => name));
    groups.push({
      id: plugin.name,
      title: plugin.title ?? titleOf.get(plugin.tools[0]!.name)!,
      ...(plugin.summary !== undefined ? { desc: plugin.summary } : {}),
      plugin: plugin.name,
      tools: names.filter((name) => own.has(name)),
    });
  }
  for (const { tools, ...group } of coreGroups) {
    const own = new Set(tools);
    const listed = names.filter((name) => own.has(name));
    if (listed.length > 0) groups.push({ ...group, tools: listed });
  }
  const grouped = new Set(groups.flatMap(({ tools }) => tools));
  // 单独成组的 id 写成 tool:<工具名>，不和插件名、核心服务的组撞上
  for (const name of names) {
    if (!grouped.has(name)) {
      groups.push({ id: `tool:${name}`, title: titleOf.get(name)!, tools: [name] });
    }
  }
  return groups;
}

export type ToolBox = {
  /**
   * 这次回复、摘要用的工具（经设置来源交给核心）：tools 是此刻装上的工具，「测试监听」的开关关着时是任务工具
   * 不带监听部分、没有试跑监听的那一份；disabled 是开关关着的工具（照 catalog 的次序），核心把它们去掉。
   * 插件的工具挂着设置项此刻的值和每天的计数（给了 extras 时）
   */
  forReply(): { tools: readonly InstalledTool[]; disabled: readonly string[] };
  /** 此刻装上的工具，照发给模型的次序（不看工具的开关）；安装情况变了以后是新的一份 */
  installed(): readonly InstalledTool[];
  /** 全部可能出现的工具（见 ToolCatalog） */
  readonly catalog: ToolCatalog;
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
  /** 工具的开关此刻开没开 */
  toolEnabled(tool: string): boolean;
  /**
   * 照当前的设置重新算服务和工具的安装情况（改了插件的项以后调用；只改了工具的开关时不用）：服务层换成此刻
   * 安装着的服务，工具清单换成新的一份；装上、卸下的服务和工具各记一行日志（不记值）。touched 是这次改了、
   * 恢复了的项的名字。返回这一次新装上的服务，和此刻安装着、这次动了凭据的服务（recheck）
   */
  refresh(touched?: readonly string[]): { installed: string[]; recheck: string[] };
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
 * 信息）和工具（缺凭据的各提示一行；开关关着的不提示）。全部可能出现的工具先由 createToolCatalog 定下来
 */
export function createToolBox({
  plugins,
  catalog,
  settings,
  env,
  layer,
  secrets,
  logger,
  report,
  extras,
}: {
  plugins: readonly Plugin[];
  catalog: ToolCatalog;
  settings: Pick<Settings, 'pluginItems' | 'pluginValue' | 'catalog'>;
  /** 启动时的环境变量（能由文件给出的凭据的 fileEnv 只认它） */
  env: Env;
  /** 服务层：安装着的服务由工具箱换 */
  layer: ServiceLayer;
  /** 这次运行里见过的凭据的值：装上的服务的凭据、由凭据算出的主机名记进去 */
  secrets: Pick<CredentialSecrets, 'add' | 'list'>;
  logger: Logger;
  /** 启动时的提示（打到 stderr） */
  report: (line: string) => void;
  /** 给插件的工具挂上设置项的值和每天的计数（见 plugin-tools.ts）；不给时不挂 */
  extras?: Pick<PluginToolExtras, 'attach'>;
}): { ok: true; toolbox: ToolBox } | { ok: false; error: string } {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);
  const credentials = settingsCredentials({ settings, env });
  const limits = serviceLimitsFrom(settings);
  const enabled = serviceEnabledFrom(settings);
  const toolEnabled = toolEnabledFrom(settings);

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

  /** 此刻的服务层（至少一个服务安装着时） */
  const serving = () => (layer.services.length > 0 ? layer : undefined);

  /**
   * 「测试监听」关着时用的那一份：任务工具不带监听的部分、没有试跑监听（一个服务都没安装时没有这一份，本来就
   * 没有监听）。插件的工具照 installed 里装上的那些
   */
  function withoutMonitors(
    installed: readonly InstalledTool[],
  ): readonly InstalledTool[] | undefined {
    const current = serving();
    if (!current) return undefined;
    const names = new Set(installed.map(({ definition }) => definition.name));
    const values = Object.assign({}, ...installed.map(({ env: own }) => own)) as Record<
      string,
      string
    >;
    return installTools(
      catalog.definitions(current, false).filter(({ name }) => names.has(name)),
      values,
    ).tools;
  }

  // 启动时：服务
  const startup = installServices(declared, credentials, { logger, report, limits, enabled });
  if (!startup.ok) return startup;
  serve(startup.services);

  // 启动时：工具
  const startDefinitions = catalog.definitions(serving());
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
  let plain = withoutMonitors(current);
  let skipped = setup.skipped;

  function refresh(touched: readonly string[] = []): { installed: string[]; recheck: string[] } {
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

    const definitions = catalog.definitions(serving());
    const { env: values, failed } = toolEnv(definitions);
    for (const [tool, problems] of failed) {
      logger.error({ tool, problems: problems.length }, 'tools.config_failed');
    }
    const usable = definitions.filter(({ name }) => !failed.has(name));
    const previous = current;
    try {
      const installed = installTools(usable, values);
      current = installed.tools;
      plain = withoutMonitors(current);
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
    const recheck = declared
      .filter(({ name, env: own }) => after.has(name) && own.some((item) => touched.includes(item)))
      .map(({ name }) => name);
    return { installed, recheck };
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
      forReply: () => {
        const tools = !toolEnabled(tryMonitorName) && plain ? plain : current;
        return {
          // 插件的工具挂上设置项此刻的值：这次回复从头到尾用这一份
          tools: extras ? extras.attach(tools) : tools,
          disabled: catalog.entries.flatMap(({ name }) => (toolEnabled(name) ? [] : [name])),
        };
      },
      installed: () => current,
      catalog,
      skippedTools: () => skipped,
      credentials,
      limits,
      enabled,
      toolEnabled,
      refresh,
      check,
    },
  };
}
