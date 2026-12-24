import type { ServiceDefinition } from '../../plugin-api.js';
import type { PluginDeclaration } from '../plugin-host/declaration.js';
import type { ServiceLimits } from '../services/install.js';
import {
  maxMultilineChars,
  unitMs,
  type PluginSettingDefinition,
  type SettingDefinition,
} from './definitions.js';
import type { Settings } from './settings.js';

// 插件的项（ADR-0023）：插件声明的凭据、设置项，加上每个服务自动有的三项（开关、两项限制），并进设置的那张表
// （接在原有的项后面），和原有的项同样三层合并、校验。一个插件里先凭据（照声明的次序），再设置项，再它的
// 各个服务的三项；插件照清单的先后。声明有没有误由 plugins.ts 的 checkPlugins 在启动时先查

/** 服务的每日请求上限的范围 */
export const maxRequestsRange = { min: 1, max: 1_000_000 } as const;
/** 服务的监听最短间隔的范围（分钟） */
export const minIntervalRange = { min: 1, max: 10_080 } as const;

/**
 * 服务自动有的三项设置的名字：服务名转大写，接 _ENABLED（开关）、_MAX_REQUESTS_PER_DAY、_MIN_INTERVAL_MINUTES
 */
export function limitNames(service: string): {
  enabled: string;
  maxRequests: string;
  minInterval: string;
} {
  const prefix = service.toUpperCase();
  return {
    enabled: `${prefix}_ENABLED`,
    maxRequests: `${prefix}_MAX_REQUESTS_PER_DAY`,
    minInterval: `${prefix}_MIN_INTERVAL_MINUTES`,
  };
}

/** 声明里的最短间隔（秒）换成设置的默认值：分钟，向上取整 */
function minutesOf(seconds: number): number {
  return Math.ceil(seconds / 60);
}

/** 插件的声明推出来的插件的项（照表里的次序）。插件的声明要先查过（checkPlugins） */
export function pluginSettingDefinitions(
  plugins: readonly PluginDeclaration[],
): PluginSettingDefinition[] {
  return plugins.flatMap((plugin) => [
    ...plugin.credentials.map((credential): PluginSettingDefinition => {
      // 凭据属于哪个服务：它出现在哪个服务的 env 里（几个服务都有时取第一个）
      const service = plugin.services.find((definition) =>
        definition.env.includes(credential.name),
      );
      const base = {
        name: credential.name,
        group: 'tools' as const,
        title: credential.title,
        ...(credential.desc ? { desc: credential.desc } : {}),
        owner: {
          plugin: plugin.name,
          ...(service ? { service: service.name } : {}),
          role: 'credential' as const,
        },
        ...(credential.fileEnv ? { fileEnv: credential.fileEnv } : {}),
      };
      const multiline = credential.multiline
        ? { multiline: true as const, maxChars: maxMultilineChars }
        : {};
      const kind: SettingDefinition = credential.secret
        ? { name: credential.name, group: 'tools', kind: 'secret', ...multiline }
        : { name: credential.name, group: 'tools', kind: 'text', ...multiline };
      return { ...kind, ...base };
    }),
    ...plugin.settings.map((setting): PluginSettingDefinition => {
      const base = {
        name: setting.name,
        group: 'tools' as const,
        title: setting.title,
        ...(setting.desc ? { desc: setting.desc } : {}),
        owner: { plugin: plugin.name, role: 'setting' as const },
      };
      return setting.kind === 'int'
        ? {
            ...base,
            kind: 'int',
            default: setting.default,
            min: setting.min,
            max: setting.max,
            ...(setting.unit ? { displayUnit: setting.unit } : {}),
            ...(setting.step !== undefined ? { step: setting.step } : {}),
          }
        : { ...base, kind: 'switch', default: setting.default };
    }),
    ...plugin.services.flatMap((service): PluginSettingDefinition[] => {
      const names = limitNames(service.name);
      const owner = { plugin: plugin.name, service: service.name };
      return [
        {
          name: names.enabled,
          group: 'tools',
          kind: 'switch',
          default: true,
          title: '启用',
          owner: { ...owner, role: 'enabled' },
        },
        {
          name: names.maxRequests,
          group: 'tools',
          kind: 'int',
          default: service.limits.maxRequestsPerDay,
          ...maxRequestsRange,
          title: '每日请求上限',
          displayUnit: '次',
          owner: { ...owner, role: 'max-requests' },
        },
        {
          name: names.minInterval,
          group: 'tools',
          kind: 'int',
          unit: 'minutes',
          default: minutesOf(service.limits.minIntervalSeconds),
          ...minIntervalRange,
          title: '监听最短间隔',
          desc: '监听任务的间隔不可短于此值。',
          displayUnit: '分钟',
          owner: { ...owner, role: 'min-interval' },
        },
      ];
    }),
  ]);
}

/**
 * 这个名字看样子是插件运行时才定义的项（ADR-0030）：插件的工具的开关（LUOLI_TOOL_ 开头）、服务的三项（不以
 * LUOLI_ 开头，以 _ENABLED、_MAX_REQUESTS_PER_DAY、_MIN_INTERVAL_MINUTES 结尾）。设置文件的最外层（老的写法）
 * 出现这样的名字时先留着，等插件注册以后认领
 */
export function mayBeRuntimeItem(name: string): boolean {
  if (name.startsWith('LUOLI_TOOL_')) return true;
  return (
    !name.startsWith('LUOLI_') && /_(ENABLED|MAX_REQUESTS_PER_DAY|MIN_INTERVAL_MINUTES)$/.test(name)
  );
}

/** 工具的开关的名字（ADR-0023）：LUOLI_TOOL_ 接工具名转大写，如 LUOLI_TOOL_FETCH、LUOLI_TOOL_CREATE_TASK */
export function toolSwitchName(tool: string): string {
  return `LUOLI_TOOL_${tool.toUpperCase()}`;
}

/**
 * 每个工具的开关（ADR-0023）：全部可能出现的工具（工具箱的 catalog，照它的次序）各一项，开关，默认开，分组
 * tools，名称是工具的显示名（没有显示名的是工具名）。排在插件的项后面。关着的工具不发给模型
 */
export function toolSwitchDefinitions(
  tools: ReadonlyArray<{ name: string; title: string; plugin?: string }>,
): PluginSettingDefinition[] {
  return tools.map(({ name, title, plugin }) => ({
    name: toolSwitchName(name),
    group: 'tools',
    kind: 'switch',
    default: true,
    title,
    owner: { role: 'tool', tool: name, ...(plugin !== undefined ? { plugin } : {}) },
  }));
}

/** 工具的开关此刻开没开：设置里没有这一项时算开着 */
export function toolEnabledFrom(
  settings: Pick<Settings, 'pluginValue'>,
): (tool: string) => boolean {
  return (tool) => settings.pluginValue(toolSwitchName(tool)) !== false;
}

/** 能由文件给出的凭据的 fileEnv：它们是启动项（只认环境变量），写进设置文件时报「是启动项」 */
export function fileEnvNames(definitions: readonly PluginSettingDefinition[]): string[] {
  return definitions.flatMap((definition) => (definition.fileEnv ? [definition.fileEnv] : []));
}

/**
 * 服务的两项限制取当前设置里的值（ADR-0023）：每日请求上限照 <服务名>_MAX_REQUESTS_PER_DAY，
 * 监听最短间隔照 <服务名>_MIN_INTERVAL_MINUTES 换成秒。设置里没有这一项（不该发生）时用声明里的
 */
export function serviceLimitsFrom(
  settings: Pick<Settings, 'pluginValue'>,
): (definition: ServiceDefinition) => ServiceLimits {
  return (definition) => {
    const names = limitNames(definition.name);
    const maxRequests = settings.pluginValue(names.maxRequests);
    const minInterval = settings.pluginValue(names.minInterval);
    return {
      maxRequestsPerDay:
        typeof maxRequests === 'number' ? maxRequests : definition.limits.maxRequestsPerDay,
      minIntervalSeconds:
        typeof minInterval === 'number'
          ? (minInterval * unitMs.minutes) / unitMs.seconds
          : definition.limits.minIntervalSeconds,
    };
  };
}

/** 服务的开关（<服务名>_ENABLED）此刻开没开：关着时这个服务当作没安装（停用）。设置里没有这一项时算开着 */
export function serviceEnabledFrom(
  settings: Pick<Settings, 'pluginValue'>,
): (definition: ServiceDefinition) => boolean {
  return (definition) => settings.pluginValue(limitNames(definition.name).enabled) !== false;
}
