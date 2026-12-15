import type { PluginDeclaration, PluginSetting } from './plugin-host/declaration.js';
import { startupItemNames } from './config.js';
import { checkServices, ServiceDefinitionError } from './services/install.js';
import { coreGroupIds } from './toolbox.js';
import { isSettingName, type PluginSettingDefinition } from './settings/definitions.js';
import {
  limitNames,
  pluginSettingDefinitions,
  toolSwitchName,
} from './settings/plugin-settings.js';

// 插件的声明的检查（ADR-0014、ADR-0023）：插件的宿主（plugin-host/）找插件时拿 Config 推出的凭据和设置项查一遍
// （名字、重名、和核心服务的项重名），插件运行时注册工具、服务时再拿整理好的整份声明查一遍（不过就是注册失败，
// 这个插件安装失败）。得出的插件的项（凭据、设置项、服务自动有的三项）并进设置的那张表

/** 插件的声明有误（名字不合规、重名、凭据和设置项的声明有误……）。信息里列出每个插件与它的问题 */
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
 * 检查插件的声明（不看环境变量和设置文件）：插件名（规则同工具名）与重名；凭据和设置项
 * 的声明；服务、工具的 env 里的名字都在凭据里声明过；名字（凭据、设置项、fileEnv，和服务自动有的三项）全部
 * 插件里不重复，不以 LUOLI_ 开头，不和核心服务的项重名；再检查服务的声明（见 checkServices）。
 * 有误时返回错误信息，问题一次列全：插件的问题一行，服务的问题一行。
 * 没有问题时给出插件的项（照表里的次序，见 pluginSettingDefinitions）
 */
export function checkPlugins(plugins: readonly PluginDeclaration[]):
  | { ok: true; settings: PluginSettingDefinition[] }
  | {
      ok: false;
      error: string;
      /** 各插件自己的问题（不含服务的声明有误；宿主说一个插件为什么装不上时用） */
      problems: ReadonlyArray<{ plugin: string; problems: readonly string[] }>;
    } {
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
    // 插件的工具在面板里是一组，组的 id 是插件名，不能和核心服务自己的几组撞上
    if (coreGroupIds.includes(name)) problem('名字和核心服务的工具组重名');
    if (plugin.title !== undefined && (typeof plugin.title !== 'string' || !plugin.title.trim())) {
      problem('名称须为非空的字符串');
    }
    if (plugin.summary !== undefined && typeof plugin.summary !== 'string') {
      problem('简介须为字符串');
    }

    // 名字的规矩；合规的记下来，最后查重名
    // label：「凭据名」「设置项名」「凭据 X 的 fileEnv」「服务 X 的设置项名」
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
      // 服务自动有的三项（服务名合规、不重名时；服务名的问题由服务的检查报）：名字同样过名字的规矩
      // （服务名以 luoli 开头时推出的名字以 LUOLI_ 开头）
      if (pluginName.test(service.name) && serviceCounts.get(service.name) === 1) {
        for (const variable of Object.values(limitNames(service.name))) {
          checkName(`服务 ${service.name} 的设置项名`, variable);
        }
      }
    }
    // 工具怎么测试凭据（ADR-0023）：写的是这个插件自己的工具，一个工具只写一项
    const probed = new Set<string>();
    for (const probe of plugin.probes) {
      const tool = String(probe.tool);
      if (!plugin.tools.some((candidate) => candidate.name === probe.tool)) {
        problem(`probes 里的工具 ${tool || '（空）'} 不是本插件的工具`);
      } else if (probed.has(tool)) {
        problem(`probes 里的工具 ${tool} 重复`);
      }
      probed.add(tool);
      if (typeof probe.run !== 'function') problem(`probes 里的工具 ${tool} 没有 run 函数`);
    }
    // 工具每天的上限（ADR-0023）：写的是这个插件自己的工具，一个工具只写一项；上限是这个插件自己的 int 设置项
    const limited = new Set<string>();
    for (const quota of plugin.quotas) {
      const tool = String(quota.tool);
      if (!plugin.tools.some((candidate) => candidate.name === quota.tool)) {
        problem(`quotas 里的工具 ${tool || '（空）'} 不是本插件的工具`);
      } else if (limited.has(tool)) {
        problem(`quotas 里的工具 ${tool} 重复`);
      }
      limited.add(tool);
      if (
        !plugin.settings.some((setting) => setting.name === quota.setting && setting.kind === 'int')
      ) {
        problem(
          `quotas 里工具 ${tool} 的上限 ${String(quota.setting) || '（空）'} 不是本插件的整数设置项`,
        );
      }
      if (typeof quota.title !== 'string' || !quota.title.trim()) {
        problem(`quotas 里工具 ${tool} 没有名称`);
      }
    }
    for (const tool of plugin.tools) {
      for (const variable of tool.env) {
        if (!declared.has(variable)) {
          problem(`工具 ${tool.name} 的 env 中的 ${variable} 未声明为凭据`);
        }
      }
      // 工具的开关（ADR-0023）：名字由工具名推出，以 LUOLI_TOOL_ 开头，不能和核心服务的项重名
      // （LUOLI_TOOL_TIMEOUT 等）。工具名不合规的由工具的检查报
      if (typeof tool.name === 'string' && pluginName.test(tool.name)) {
        const switchName = toolSwitchName(tool.name);
        if (isSettingName(switchName) || startupItemNames.includes(switchName)) {
          problem(`工具 ${tool.name} 的开关 ${switchName} 和核心服务的项重名`);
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
  if (lines.length > 0) {
    return {
      ok: false,
      error: lines.join('\n'),
      problems: [...problems].map(([plugin, list]) => ({ plugin, problems: list })),
    };
  }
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
    if (setting.step !== undefined && (!integer(setting.step) || setting.step < 1)) {
      problems.push('的 step 须为正整数');
    }
  } else if (setting.kind === 'switch') {
    if (typeof setting.default !== 'boolean') problems.push('的默认值须为布尔值');
  } else {
    problems.push('的类型须为 int 或 switch');
  }
  return problems;
}
