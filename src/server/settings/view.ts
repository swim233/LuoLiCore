import type { InstalledTool, Logger, Storage } from '../../core/index.js';
import type { Plugin } from '../../plugin-api.js';
import type { Env } from '../../shared/config.js';
import type { SkippedService } from '../services/install.js';
import type { ServiceInfo } from '../services/layer.js';
import type {
  SettingItem,
  SettingValue,
  SettingsResponse,
  SettingsService,
  SettingsTool,
  StartupItem,
} from '../types.js';
import { definitionOf } from './definitions.js';
import type { Settings } from './settings.js';

// GET /api/settings 的内容（ADR-0016）：各项设置的值和来历（密钥只给有没有设置），只读的启动项，
// 工具和服务的情况。任何密钥、凭据的值都不出现在这里

/**
 * 工具：插件的工具照清单的先后（没装上的带缺的变量名），后面是核心服务自己装上的工具；
 * 装上的照发给模型的次序（插件的工具本来就在最前面）
 */
export function describeTools({
  plugins,
  installed,
  skipped,
}: {
  plugins: readonly Plugin[];
  /** 装上的工具，照发给模型的次序 */
  installed: readonly InstalledTool[];
  /** 缺环境变量没装上的工具 */
  skipped: ReadonlyArray<{ name: string; missing: readonly string[] }>;
}): SettingsTool[] {
  const missing = new Map(skipped.map((tool) => [tool.name, [...tool.missing]]));
  const pluginOf = new Map<string, string>();
  const rows: SettingsTool[] = [];
  for (const plugin of plugins) {
    for (const tool of plugin.tools) {
      pluginOf.set(tool.name, plugin.name);
      const lacking = missing.get(tool.name);
      rows.push(
        lacking
          ? { name: tool.name, plugin: plugin.name, installed: false, missing: lacking }
          : { name: tool.name, plugin: plugin.name, installed: true },
      );
    }
  }
  for (const { definition } of installed) {
    if (!pluginOf.has(definition.name)) rows.push({ name: definition.name, installed: true });
  }
  return rows;
}

/** 服务的情况里启动时就定下来的部分（今天的请求数在每次请求接口时现取） */
export type ServiceRows = ReadonlyArray<Omit<SettingsService, 'requestsToday'>>;

/**
 * 插件声明的每个服务（照清单的先后）：装没装上、缺的变量名、接口数、监听的最短间隔、
 * 声明的必需环境变量各自设没设（不给值）；装上的另有每天的上限
 */
export function describeServices({
  plugins,
  installed,
  skipped,
  env,
}: {
  plugins: readonly Plugin[];
  /** 装上的服务（服务层里的） */
  installed: readonly ServiceInfo[];
  skipped: readonly SkippedService[];
  env: Env;
}): ServiceRows {
  const byName = new Map(installed.map((service) => [service.name, service]));
  const missing = new Map(skipped.map((service) => [service.name, [...service.missing]]));
  return plugins.flatMap((plugin) =>
    plugin.services.map((definition) => {
      const service = byName.get(definition.name);
      const lacking = missing.get(definition.name);
      return {
        name: definition.name,
        title: definition.title,
        summary: definition.summary,
        plugin: plugin.name,
        installed: service !== undefined,
        ...(lacking ? { missing: lacking } : {}),
        endpoints: definition.endpoints.length,
        minIntervalSeconds: definition.limits.minIntervalSeconds,
        env: definition.env.map((name) => ({ name, set: Boolean(env[name]) })),
        ...(service ? { maxRequestsPerDay: service.maxRequestsPerDay } : {}),
      };
    }),
  );
}

/**
 * 白名单里 id 的名称：Telegram 平台的会话的平台 id → 标题（群名、私聊对方的显示名），没有标题的不列。
 * 群的 id 和私聊用户的 id 在 Telegram 里不会重（群是负数），一张表就够。只经核心存储的读取接口；
 * 读不出来时记一行 settings.names_failed，返回 undefined（接口照常，只是不带名称）
 */
export type TelegramNames = ReadonlyMap<string, string>;

export async function telegramNames(
  storage: Pick<Storage, 'listConversations'>,
  logger: Logger,
): Promise<TelegramNames | undefined> {
  try {
    const conversations = await storage.listConversations('telegram');
    return new Map(
      conversations.flatMap(({ platformConversationId: id, title }) =>
        id && title ? [[id, title] as const] : [],
      ),
    );
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      'settings.names_failed',
    );
    return undefined;
  }
}

/** 拼出 GET /api/settings 的返回：设置取当时的，白名单的名称、服务今天的请求数现取 */
export async function settingsResponse({
  settings,
  startup,
  tools,
  services,
  requestsToday,
  names,
}: {
  settings: Settings;
  startup: readonly StartupItem[];
  tools: readonly SettingsTool[];
  services: ServiceRows;
  requestsToday: (service: string) => number;
  /** 白名单里 id 的名称（见 telegramNames） */
  names: () => Promise<TelegramNames | undefined>;
}): Promise<SettingsResponse> {
  const known = await names();
  return {
    items: settingItems(settings, known),
    startup: [...startup],
    tools: [...tools],
    services: services.map((service) =>
      service.installed ? { ...service, requestsToday: requestsToday(service.name) } : service,
    ),
  };
}

/**
 * 各项设置此刻的样子（GET /api/settings、PATCH 的返回、settings 事件都用它）：密钥只给有没有设置。
 * 给了 names 时两个白名单各带当前值里认得的 id 的名称；没给（读不出来）时不带
 */
export function settingItems(
  settings: Pick<Settings, 'items' | 'defaultOf'>,
  names?: TelegramNames,
): SettingItem[] {
  return settings.items().map((state): SettingItem => {
    const definition = definitionOf(state.name);
    const { group, kind } = definition;
    const required = 'required' in definition;
    if (kind === 'secret') {
      return {
        name: state.name,
        group,
        kind,
        source: state.source,
        required,
        set: state.raw !== undefined,
        ...(state.fallback
          ? { fallback: { source: state.fallback.source, set: state.fallback.raw !== undefined } }
          : {}),
      };
    }
    const value = apiValue(state.value);
    const fallback = state.fallback && apiValue(state.fallback.value);
    const defaultValue = apiValue(settings.defaultOf(state.name));
    return {
      name: state.name,
      group,
      kind,
      source: state.source,
      required,
      ...(value !== undefined ? { value } : {}),
      ...(defaultValue !== undefined ? { default: defaultValue } : {}),
      ...(definition.kind === 'int'
        ? {
            min: definition.min,
            ...(definition.max !== undefined ? { max: definition.max } : {}),
          }
        : {}),
      ...(definition.kind === 'ids' && names
        ? { names: namesOf(state.value as readonly string[], names) }
        : {}),
      ...(state.fallback
        ? {
            fallback: {
              source: state.fallback.source,
              ...(fallback !== undefined ? { value: fallback } : {}),
            },
          }
        : {}),
    };
  });
}

/** 列表里认得的 id → 名称，照列表的次序 */
function namesOf(ids: readonly string[], names: TelegramNames): Record<string, string> {
  return Object.fromEntries(ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!]] : [])));
}

/** 解析好的值换成接口里的写法（列表复制一份）；没有值时是 undefined */
function apiValue(value: unknown): SettingValue | undefined {
  if (value === undefined) return undefined;
  return Array.isArray(value) ? [...(value as string[])] : (value as SettingValue);
}
