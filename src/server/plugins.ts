import type { InstalledTool, Logger, ToolDefinition } from '../core/index.js';
import type { Plugin, PluginSetting, ServiceDefinition } from '../plugin-api.js';
import { setupTools } from '../shared/tools.js';
import { startupItemNames } from './config.js';
import { CredentialError, type CredentialSource } from './credentials.js';
import { createMonitorDoc, monitorDocClash, type MonitorDoc } from './monitors/docs.js';
import { createReadFeedTool, createTryMonitorTool } from './monitors/tools.js';
import type { MemoryService } from './memories/service.js';
import { createMemoryTools } from './memories/tools.js';
import {
  checkServices,
  installServices,
  ServiceDefinitionError,
  type InstalledService,
  type ServiceLimits,
  type SkippedService,
} from './services/install.js';
import type { ServiceLayer } from './services/layer.js';
import { createServiceTools } from './services/tools.js';
import { isSettingName, type PluginSettingDefinition } from './settings/definitions.js';
import { limitNames, pluginSettingDefinitions } from './settings/plugin-settings.js';
import type { TaskService } from './tasks/service.js';
import { createTaskTools } from './tasks/tools.js';

// 插件（ADR-0014）：服务启动时先检查插件清单（plugins/index.ts）的声明（checkPlugins），得出插件的项
// （凭据、设置项、服务的两项限制，ADR-0023），并进设置的那张表；设置合并好以后分两步装配。先装插件：
// 取出插件里的工具，照合并以后的设置装上插件声明的服务；再装工具：插件的工具、读文档与调服务两个工具
// （装上了服务时）、服务自己的任务工具（ADR-0010）、试跑监听与查动态两个工具（装上了服务时），最后是
// 记忆的三个工具（ADR-0019），按这个顺序发给模型

/** 插件清单有误（名字不合规、重名、凭据和设置项的声明有误……）。信息里列出每个插件与它的问题 */
export class PluginDefinitionError extends Error {
  constructor(readonly problems: Array<{ plugin: string; problems: string[] }>) {
    const list = problems.map(
      (entry) => `${entry.plugin || '（空）'}（${entry.problems.join('，')}）`,
    );
    super(`插件定义有误：${list.join('；')}`);
    this.name = 'PluginDefinitionError';
  }
}

// 同工具名的规则
const pluginName = /^[a-z][a-z0-9_]*$/;
// 凭据、设置项、fileEnv 的名字：大写字母、数字、下划线，以字母开头
const variableName = /^[A-Z][A-Z0-9_]*$/;
/** 留给核心服务的前缀 */
const reservedPrefix = 'LUOLI_';

/**
 * 检查插件清单的声明（启动时最先做，不看环境变量和设置文件）：插件名（规则同工具名）与重名；凭据和设置项
 * 的声明；服务、工具的 env 里的名字都在凭据里声明过；名字（凭据、设置项、fileEnv，和服务自动有的两项）全部
 * 插件里不重复，不以 LUOLI_ 开头，不和核心服务的项重名；再检查服务的声明（见 checkServices）。
 * 有误时返回错误信息（服务打到 stderr 后退出），问题一次列全：插件的问题一行，服务的问题一行。
 * 没有问题时给出插件的项（照表里的次序，见 pluginSettingDefinitions）
 */
export function checkPlugins(
  plugins: readonly Plugin[],
): { ok: true; settings: PluginSettingDefinition[] } | { ok: false; error: string } {
  // 按名字归并问题，按清单里第一次出现的顺序列出
  const problems = new Map<string, string[]>();
  const report = (name: string, problem: string) => {
    const list = problems.get(name) ?? [];
    if (!list.includes(problem)) list.push(problem);
    problems.set(name, list);
  };
  const counts = new Map<string, number>();
  for (const { name } of plugins) counts.set(name, (counts.get(name) ?? 0) + 1);
  const serviceCounts = new Map<string, number>();
  for (const { name } of plugins.flatMap((plugin) => plugin.services)) {
    serviceCounts.set(name, (serviceCounts.get(name) ?? 0) + 1);
  }
  // 变量名出现在哪些插件里（重名的查法）；同一个插件里出现两次也算
  const owners = new Map<string, string[]>();
  const claim = (variable: string, plugin: string) =>
    owners.set(variable, [...(owners.get(variable) ?? []), plugin]);

  for (const plugin of plugins) {
    const { name } = plugin;
    const problem = (text: string) => report(name, text);
    if (!pluginName.test(name)) problem('名字只能用小写字母、数字和下划线，以字母开头');
    if (counts.get(name)! > 1) problem('重名');

    // 名字的规矩；合规的记下来，最后查重名
    // label：「凭据名」「设置项名」「凭据 X 的 fileEnv」
    const checkName = (label: string, variable: unknown): variable is string => {
      if (typeof variable !== 'string' || !variableName.test(variable)) {
        problem(`${label} ${String(variable) || '（空）'} 须为大写字母、数字和下划线，以字母开头`);
        return false;
      }
      if (variable.startsWith(reservedPrefix)) {
        problem(`${label} ${variable} 不可以 ${reservedPrefix} 开头`);
        return false;
      }
      if (isSettingName(variable) || startupItemNames.includes(variable)) {
        problem(`${label} ${variable} 和核心服务的项重名`);
        return false;
      }
      claim(variable, name);
      return true;
    };

    const declared = new Set<string>();
    for (const credential of plugin.credentials) {
      if (checkName('凭据名', credential.name)) declared.add(credential.name);
      if (typeof credential.title !== 'string' || !credential.title.trim()) {
        problem(`凭据 ${credential.name} 没有名称`);
      }
      if (credential.fileEnv !== undefined) {
        checkName(`凭据 ${credential.name} 的 fileEnv`, credential.fileEnv);
      }
    }
    for (const setting of plugin.settings) {
      checkName('设置项名', setting.name);
      for (const text of settingProblems(setting)) problem(`设置项 ${setting.name} ${text}`);
    }
    for (const service of plugin.services) {
      for (const variable of service.env) {
        if (!declared.has(variable)) {
          problem(`服务 ${service.name} 的 env 中的 ${variable} 未声明为凭据`);
        }
      }
      // 服务自动有的两项（服务名合规、不重名时；服务名的问题由服务的检查报）
      if (pluginName.test(service.name) && serviceCounts.get(service.name) === 1) {
        const names = limitNames(service.name);
        claim(names.maxRequests, name);
        claim(names.minInterval, name);
      }
    }
    for (const tool of plugin.tools) {
      for (const variable of tool.env) {
        if (!declared.has(variable)) {
          problem(`工具 ${tool.name} 的 env 中的 ${variable} 未声明为凭据`);
        }
      }
    }
  }
  for (const [variable, list] of owners) {
    if (list.length < 2) continue;
    for (const plugin of new Set(list)) report(plugin, `名字 ${variable} 重复`);
  }

  const lines: string[] = [];
  if (problems.size > 0) {
    lines.push(
      new PluginDefinitionError([...problems].map(([plugin, list]) => ({ plugin, problems: list })))
        .message,
    );
  }
  try {
    checkServices(plugins.flatMap((plugin) => plugin.services));
  } catch (error) {
    if (!(error instanceof ServiceDefinitionError)) throw error;
    lines.push(error.message);
  }
  if (lines.length > 0) return { ok: false, error: lines.join('\n') };
  return { ok: true, settings: pluginSettingDefinitions(plugins) };
}

/** 一项插件的设置项的声明有什么问题（不含名字），没有问题时是空的 */
function settingProblems(setting: PluginSetting): string[] {
  const problems: string[] = [];
  if (typeof setting.title !== 'string' || !setting.title.trim()) problems.push('没有名称');
  if (setting.desc !== undefined && typeof setting.desc !== 'string') {
    problems.push('的说明须为字符串');
  }
  if ('fileEnv' in setting) problems.push('不可带 fileEnv（仅凭据可以）');
  if (setting.kind === 'int') {
    const { min, max, unit } = setting;
    const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value);
    if (!integer(min) || min < 0 || !integer(max)) {
      problems.push('的 min、max 须为不小于 0 的整数');
    } else if (min > max) {
      problems.push('的 min 大于 max');
    } else if (!integer(setting.default)) {
      problems.push('的默认值须为整数');
    } else if (setting.default < min || setting.default > max) {
      problems.push('的默认值不在 min、max 之间');
    }
    if (unit !== undefined && typeof unit !== 'string') problems.push('的单位须为字符串');
  } else if (setting.kind === 'switch') {
    if (typeof setting.default !== 'boolean') problems.push('的默认值须为布尔值');
  } else {
    problems.push('的类型须为 int 或 switch');
  }
  return problems;
}

/**
 * 第一步，装插件：取出插件里的工具（之后装配工具时再检查），装上插件声明的服务（见 installServices：缺凭据
 * 的不装，各提示一行）。插件的声明要先查过（checkPlugins）。凭据取合并以后的设置（credentials），护栏取
 * 服务的两项设置（limits）。服务的配置有误时返回错误信息（服务打到 stderr 后退出）
 */
export function installPlugins({
  plugins,
  credentials,
  limits,
  logger,
  report,
}: {
  plugins: readonly Plugin[];
  credentials: CredentialSource;
  /** 服务的护栏；不给时用声明里的 */
  limits?: (definition: ServiceDefinition) => ServiceLimits;
  logger: Logger;
  report: (line: string) => void;
}):
  | {
      ok: true;
      tools: ToolDefinition[];
      services: InstalledService[];
      /** 缺凭据没装上的服务 */
      skippedServices: SkippedService[];
    }
  | { ok: false; error: string } {
  const installed = installServices(
    plugins.flatMap((plugin) => plugin.services),
    credentials,
    { logger, report, ...(limits ? { limits } : {}) },
  );
  if (!installed.ok) return installed;
  return {
    ok: true,
    tools: plugins.flatMap((plugin) => plugin.tools),
    services: installed.services,
    skippedServices: installed.skipped,
  };
}

/**
 * 工具的凭据：凭据齐了的工具取它们的值（由文件给出的这时才读，读不了算配置有误，问题一次列全）；
 * 缺凭据的工具不取（之后不装）
 */
function toolEnv(
  definitions: readonly ToolDefinition[],
  credentials: CredentialSource,
): { ok: true; env: Record<string, string> } | { ok: false; error: string } {
  const env: Record<string, string> = {};
  const problems = new Set<string>();
  for (const definition of definitions) {
    if (!definition.env.every((name) => credentials.has(name))) continue;
    for (const name of definition.env) {
      try {
        const value = credentials.read(name);
        if (value !== undefined) env[name] = value;
      } catch (error) {
        if (!(error instanceof CredentialError)) throw error;
        problems.add(`工具 ${definition.name} 的配置有误：${error.message}`);
      }
    }
  }
  return problems.size > 0 ? { ok: false, error: [...problems].join('\n') } : { ok: true, env };
}

/**
 * 第二步，装工具：插件的工具在前；装上了服务时（给了服务层）接上读文档、调服务两个工具；
 * 然后是任务的四个工具；装上了服务时接着是试跑监听、查动态两个工具（ADR-0014），这时 read_docs 能读元文档
 * 「监听任务的写法」，建任务、改任务能写监听任务；最后是记忆的三个工具（ADR-0019，总是有，这次回复给不给
 * 由设置里的开关定）。按这个顺序发给模型。
 * 工具清单有误、元文档有误、有服务叫 monitor（和元文档重名）、工具的凭据由文件给出却读不了时返回错误信息
 * （服务打到 stderr 后退出）；缺凭据的工具不装，各提示一行（见 setupTools）。任务服务、记忆的服务要等包过
 * 一层的存储建好才有，给的是取服务的函数，工具执行时才取它
 */
export function setupServiceTools({
  tools,
  services,
  tasks,
  memories,
  credentials,
  logger,
  report,
  monitorDoc = createMonitorDoc(),
}: {
  /** 插件里的工具（installPlugins 的结果） */
  tools: readonly ToolDefinition[];
  /**
   * 服务层；一个服务都没装上时（不给，或者里面没有服务）没有读文档、调服务、试跑监听、查动态四个工具，
   * 也不能建监听任务
   */
  services?: ServiceLayer;
  tasks: () => Pick<
    TaskService,
    'create' | 'list' | 'cancelIn' | 'update' | 'now' | 'monitorStatus' | 'allows' | 'readFeed'
  >;
  memories: () => Pick<MemoryService, 'assistant'>;
  /** 工具的凭据（插件的工具才要） */
  credentials: CredentialSource;
  logger: Logger;
  report: (line: string) => void;
  /** 元文档；测试里换成临时文件 */
  monitorDoc?: MonitorDoc;
}):
  | { ok: true; tools: InstalledTool[]; skipped: Array<{ name: string; missing: string[] }> }
  | { ok: false; error: string } {
  const layer = services && services.services.length > 0 ? services : undefined;
  const install = (definitions: readonly ToolDefinition[]) => {
    const env = toolEnv(definitions, credentials);
    if (!env.ok) return env;
    return setupTools(definitions, env.env, { logger, report, has: credentials.has });
  };
  if (!layer) {
    return install([...tools, ...createTaskTools(tasks), ...createMemoryTools(memories)]);
  }
  const problem = monitorDocClash(layer.services) ?? monitorDoc.check();
  if (problem) return { ok: false, error: problem };
  return install([
    ...tools,
    ...createServiceTools(layer, { monitorDoc }),
    ...createTaskTools(tasks, { monitors: { services: layer.services } }),
    createTryMonitorTool({ layer, checkConversation: (id) => tasks().allows(id) }),
    createReadFeedTool({ tasks }),
    ...createMemoryTools(memories),
  ]);
}
