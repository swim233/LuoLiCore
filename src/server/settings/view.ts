import {
  descriptionIn,
  type InstalledTool,
  type Logger,
  type Storage,
  type ToolDefinition,
} from '../../core/index.js';
import type { ServiceDefinition } from '../../plugin-api.js';
import type { PluginDeclaration } from '../plugin-host/declaration.js';
import type { PluginStatuses } from '../plugin-host/declaration.js';
import type { ToolCatalog } from '../toolbox.js';
import type { CredentialSource } from '../credentials.js';
import type { ServiceLimits } from '../services/install.js';
import { monitorOf } from '../monitors/engine.js';
import type { ServiceInfo } from '../services/layer.js';
import { workerHas, workerToolName } from '../worker/service.js';
import type {
  ModelSourcesState,
  ModelSourcesStatus,
  SettingItem,
  SettingValue,
  SettingsResponse,
  SettingsService,
  SettingsTool,
  SettingsToolGroup,
  StartupItem,
} from '../types.js';
import { defaultFor, definitionOf, isMultiline, type SettingDefinition } from './definitions.js';
import { maskUrl } from './mask-url.js';
import { isLegacyModelItem, type ModelSources } from './model-sources.js';
import type { PluginRows } from './plugins-view.js';
import type { ReplyTools } from './runtime.js';
import type { PluginSettingState, Settings, SettingState } from './settings.js';
import type { SourcePauses } from './source-pauses.js';

// GET /api/settings 的内容（ADR-0016）：各项设置的值和来历（密钥只给有没有设置），只读的启动项，
// 工具和服务的情况。任何密钥的值、文件的路径都不出现在这里；不是密钥的凭据给值（ADR-0023）；地址里的用户名、
// 密码和查询值抹掉（ADR-0034）

/**
 * 工具（ADR-0023）：全部可能出现的工具都列，照发给模型的次序：显示名、插件、开关、此刻装没装上（不看开关）；
 * 没装上的，缺凭据的带缺的凭据名，因为一个服务都没安装而没有的带 needsService；能不能测试凭据
 */
export function describeTools({
  catalog,
  installed,
  skipped,
  enabled,
}: {
  /** 全部可能出现的工具（工具箱的 catalog） */
  catalog: Pick<ToolCatalog, 'entries' | 'needsService' | 'testable'>;
  /** 此刻装上的工具 */
  installed: readonly InstalledTool[];
  /** 此刻没装上的插件工具和缺的凭据 */
  skipped: ReadonlyArray<{ name: string; missing: readonly string[] }>;
  /** 工具的开关 */
  enabled: (tool: string) => boolean;
}): SettingsTool[] {
  const installedNames = new Set(installed.map(({ definition }) => definition.name));
  const missing = new Map(skipped.map((tool) => [tool.name, [...tool.missing]]));
  return catalog.entries.map(({ name, title, plugin }): SettingsTool => {
    const isInstalled = installedNames.has(name);
    const lacking = isInstalled ? undefined : missing.get(name);
    return {
      name,
      title,
      ...(plugin !== undefined ? { plugin } : {}),
      enabled: enabled(name),
      installed: isInstalled,
      ...(lacking && lacking.length > 0 ? { missing: lacking } : {}),
      ...(!isInstalled && !lacking && catalog.needsService.has(name)
        ? { needsService: true as const }
        : {}),
      testable: catalog.testable.has(name),
    };
  });
}

/**
 * 插件声明的每个服务此刻的情况（照清单的先后，ADR-0023）：开关、装没装上（开关开着、凭据齐了、检查通过）、
 * 实际缺的凭据名（停用的也照凭据算，不缺就没有）、接口数、监听的最短间隔和每天的上限（设置的值）、今天已经
 * 发了多少次请求、必需的凭据各自设没设（不给值；照合并以后的设置算，能由文件给出的凭据那个环境变量设了也算设了）
 */
export function describeServices({
  plugins,
  installed,
  credentials,
  limits,
  enabled,
  requestsToday,
}: {
  plugins: readonly PluginDeclaration[];
  /** 此刻安装着的服务（服务层里的） */
  installed: readonly ServiceInfo[];
  credentials: Pick<CredentialSource, 'has'>;
  /** 服务的护栏（设置里的两项） */
  limits: (definition: ServiceDefinition) => ServiceLimits;
  /** 服务的开关 */
  enabled: (definition: ServiceDefinition) => boolean;
  /** 这个服务今天已经发了多少次请求 */
  requestsToday: (service: string) => number;
}): SettingsService[] {
  const installedNames = new Set(installed.map((service) => service.name));
  return plugins.flatMap((plugin) =>
    plugin.services.map((definition): SettingsService => {
      const lacking = definition.env.filter((name) => !credentials.has(name));
      const { maxRequestsPerDay, minIntervalSeconds } = limits(definition);
      return {
        name: definition.name,
        title: definition.title,
        summary: definition.summary,
        plugin: plugin.name,
        enabled: enabled(definition),
        testable: definition.probe !== undefined,
        installed: installedNames.has(definition.name),
        ...(lacking.length > 0 ? { missing: lacking } : {}),
        endpoints: definition.endpoints.length,
        endpointList: definition.endpoints.map(({ id, title }) => ({ id, title })),
        minIntervalSeconds,
        env: definition.env.map((name) => ({ name, set: credentials.has(name) })),
        maxRequestsPerDay,
        requestsToday: requestsToday(definition.name),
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

/** 一个工具此刻发给模型的说明（见 SettingsTool） */
export type ToolDescriptions = Pick<
  SettingsTool,
  'description' | 'workerDescription' | 'sharedDescription'
>;

/**
 * 工具此刻发给模型的说明（只有工具的说明，不带参数的说明；只在 GET 里给，见 SettingsTool 的 description）：
 * 这次回复会用的那一份定义（reply，「测试监听」关着时任务工具是不带监听部分的那一份）里有的取它；装着但不在
 * 那一份里的（开关关着的「测试监听」）取此刻装上的那一份；没装上的取全部工具清单里的那一份。shared 是用合并后的那份记忆
 * 的会话换过的几个（ADR-0042，合并着时给）：它们另给一种说明
 *
 * 能分派 worker 时这一份是 worker 的，她自己的照发请求的那一套换（reply 的 arrange，见 worker/arrange.ts）：她也有的
 * 用她的，两份不一样、worker 也有的另给 worker 的。工具自己的开关关着时照样给，是开了以后的样子（run_worker 除外，它关着
 * 时没有换，是不讲交付文件的那一份）；分派 worker 的那一份要看别的工具开没开，所以最后再照真的会发出去的那几个换一次
 *
 * 说明随别的工具变的（ToolDefinition 的 describe）照没有关掉的全部工具写：没装上的也算有，是装上以后的样子
 */
export function toolDescriptions({
  reply: { tools, disabledTools, arrange },
  installed,
  catalog,
  shared = [],
}: {
  /** 一次回复的工具（见 runtime.ts 的 replyToolsFrom） */
  reply: Pick<ReplyTools, 'tools' | 'arrange'> & { disabledTools: readonly string[] };
  installed: readonly InstalledTool[];
  catalog: readonly InstalledTool[];
  shared?: readonly ToolDefinition[];
}): ReadonlyMap<string, ToolDescriptions> {
  const lists = [catalog, installed, tools];
  const names = new Set(
    lists
      .flat()
      .map(({ definition }) => definition.name)
      .filter((name) => !disabledTools.includes(name)),
  );
  const describe = (given: ReadonlyArray<readonly InstalledTool[]>) =>
    new Map(
      given
        .flat()
        .map(({ definition }) => [definition.name, descriptionIn(names, definition)] as const),
    );
  const plain = describe(lists);
  const offered = tools.filter(({ definition }) => !disabledTools.includes(definition.name));
  const dispatching = offered.some(({ definition }) => definition.name === workerToolName);
  const sharing = new Map(shared.map((tool) => [tool.name, tool.description]));
  const hers =
    dispatching && arrange
      ? describe([...lists, offered].map((list) => arrange(list, { sharedMemory: false })))
      : plain;
  return new Map(
    [...plain].map(([name, description]) => {
      const own = hers.get(name) ?? description;
      return [
        name,
        {
          description: own,
          ...(own !== description && workerHas(name) ? { workerDescription: description } : {}),
          ...(sharing.has(name) ? { sharedDescription: sharing.get(name)! } : {}),
        },
      ];
    }),
  );
}

/**
 * 每个服务有几个进行中的监听任务在用（全部会话；描述的 service 是它；只在 GET 里给，见 SettingsService 的
 * monitorTasks）。只经核心存储的读取接口；读不出任务表时记一行 settings.monitors_failed，返回 undefined
 * （接口照常，各服务不带这一项）
 */
export async function monitorTaskCounts(
  storage: Pick<Storage, 'listTasks'>,
  logger: Logger,
): Promise<ReadonlyMap<string, number> | undefined> {
  try {
    const counts = new Map<string, number>();
    for (const task of await storage.listTasks({ status: 'active' })) {
      const service = monitorOf(task)?.service;
      if (typeof service === 'string') counts.set(service, (counts.get(service) ?? 0) + 1);
    }
    return counts;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      'settings.monitors_failed',
    );
    return undefined;
  }
}

/** 一个工具今天的用量（只在 GET 里给，见 SettingsTool） */
export type ToolUsage = Pick<SettingsTool, 'callsToday' | 'quota'>;

/**
 * 工具今天的用量（ADR-0023）：工具调用表里 since（今天 0 点，服务器的时区）以来每个工具调用了几次、没成功的
 * 几次（只经核心存储的读取接口）；声明了每天上限的工具另带名称、今天的数、此刻的上限。读不出调用表时记一行
 * settings.usage_failed，只给每天的上限那一项
 */
export async function toolUsage({
  storage,
  since,
  tools,
  quotaRow,
  logger,
}: {
  storage: Pick<Storage, 'toolCallTotals'>;
  since: string;
  /** 全部可能出现的工具的名字 */
  tools: readonly string[];
  /** 声明了每天上限的工具今天的用量（见 plugin-tools.ts） */
  quotaRow: (tool: string) => ToolUsage['quota'];
  logger: Logger;
}): Promise<ReadonlyMap<string, ToolUsage>> {
  let totals: ReadonlyMap<string, { total: number; failed: number }> | undefined;
  try {
    totals = new Map(
      (await storage.toolCallTotals(since)).map(({ tool, total, failed }) => [
        tool,
        { total, failed },
      ]),
    );
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      'settings.usage_failed',
    );
  }
  return new Map(
    tools.map((name) => {
      const quota = quotaRow(name);
      return [
        name,
        {
          ...(totals ? { callsToday: totals.get(name) ?? { total: 0, failed: 0 } } : {}),
          ...(quota ? { quota } : {}),
        },
      ];
    }),
  );
}

/**
 * 拼出 GET /api/settings 的返回：设置、工具和服务的情况取此刻的（ADR-0023：运行中会变），白名单的名称现读，
 * 工具今天的用量（给了 usage 时）、工具发给模型的说明（给了 descriptions 时）、服务有几个监听任务在用（给了
 * monitorTasks 时）现算。这三样只在这里有，settings 事件和 PATCH 的返回里没有
 */
export async function settingsResponse({
  settings,
  startup,
  tools,
  toolGroups,
  services,
  names,
  usage,
  descriptions,
  monitorTasks,
  statuses,
  plugins,
  systemTimeZone,
  sourcePauses,
}: {
  settings: Settings;
  startup: readonly StartupItem[];
  /** 工具此刻的情况（见 describeTools） */
  tools: () => SettingsTool[];
  /** 工具的组（启动时定下来） */
  toolGroups: readonly SettingsToolGroup[];
  /** 服务此刻的情况（见 describeServices） */
  services: () => SettingsService[];
  /** 白名单里 id 的名称（见 telegramNames） */
  names: () => Promise<TelegramNames | undefined>;
  /** 工具今天的用量（见 toolUsage） */
  usage?: () => Promise<ReadonlyMap<string, ToolUsage>>;
  /** 工具此刻发给模型的说明（见 toolDescriptions） */
  descriptions?: () => Promise<ReadonlyMap<string, ToolDescriptions>>;
  /** 每个服务有几个进行中的监听任务在用（见 monitorTaskCounts；undefined 是读不出） */
  monitorTasks?: () => Promise<ReadonlyMap<string, number> | undefined>;
  /** 插件的设置项的状态（插件经 ctx.statuses 报的，ADR-0030） */
  statuses?: PluginStatuses;
  /** 插件、留着的设置（见 pluginRows，ADR-0030）；不给时没有这两样 */
  plugins?: () => PluginRows;
  /** 系统时区（ADR-0034，见 time-zone.ts）；不给时没有这一样 */
  systemTimeZone?: string;
  /** 哪些模型来源暂停着 */
  sourcePauses?: SourcePauses;
}): Promise<SettingsResponse> {
  const known = await names();
  const used = await usage?.();
  const counts = await monitorTasks?.();
  const described = await descriptions?.();
  return {
    items: settingItems(settings, known, statuses),
    modelSources: modelSourcesView(settings.modelSources(), sourcePauses),
    startup: [...startup],
    tools: tools().map((row) => ({
      ...row,
      ...described?.get(row.name),
      ...used?.get(row.name),
    })),
    toolGroups: toolGroups.map((group) => ({ ...group, tools: [...group.tools] })),
    services: services().map((row) =>
      counts ? { ...row, monitorTasks: counts.get(row.name) ?? 0 } : row,
    ),
    ...plugins?.(),
    ...(systemTimeZone === undefined ? {} : { systemTimeZone }),
  };
}

/**
 * 各项设置此刻的样子（GET /api/settings、PATCH 的返回、settings 事件都用它）：原有的项照表里的次序，
 * 后面是插件的项（ADR-0023）。密钥只给有没有设置。给了 names 时两个白名单各带当前值里认得的 id 的名称；
 * 没给（读不出来）时不带。多行的项（附加请求头、插件的多行凭据）带 multiline。插件的项另带名称、属于谁，设置项有
 * 说明、单位时带上（服务的两项限制带单位「次」「分钟」），能由文件给出的凭据带 file（那个环境变量的名字、设没设，不带路径）；插件安装时给它报了状态时带 status
 * （ADR-0025）。模型的接口那七项不列（见 modelSourcesView）
 */
export function settingItems(
  settings: Pick<Settings, 'items' | 'defaultOf' | 'pluginItems' | 'catalog'>,
  names?: TelegramNames,
  statuses?: PluginStatuses,
): SettingItem[] {
  const core = settings
    .items()
    .filter((state) => !isLegacyModelItem(state.name))
    .map((state) => itemOf(state, definitionOf(state.name), settings.defaultOf(state.name), names));
  const plugin = settings.pluginItems().flatMap((state): SettingItem[] => {
    const definition = settings.catalog.pluginOf(state.name);
    // 插件的各项本来就是照定义表解析出来的：走不到，留着给类型收窄
    if (!definition) return [];
    const status = statuses?.get(state.name);
    return [
      {
        ...itemOf(
          state,
          definition,
          defaultFor(definition, () => ''),
        ),
        title: definition.title,
        owner: { ...definition.owner },
        ...(definition.desc ? { desc: definition.desc } : {}),
        ...(definition.displayUnit ? { unit: definition.displayUnit } : {}),
        ...(definition.step !== undefined ? { step: definition.step } : {}),
        ...(state.file ? { file: { ...state.file } } : {}),
        ...(status !== undefined ? { status } : {}),
      },
    ];
  });
  return [...core, ...plugin];
}

/** 各来源当前的模型暂停着没有、此刻回复会先用哪一个。不给 pauses 时都没有暂停 */
export function modelSourcesStatus(
  { sources }: ModelSources,
  pauses?: SourcePauses,
): ModelSourcesStatus {
  const statuses = sources.map((source) => {
    const pause = pauses?.pauseOf(source, source.currentModel);
    return {
      id: source.id,
      name: source.name,
      ...(pause ? { paused: { until: pause.until.toISOString(), failure: pause.failure } } : {}),
    };
  });
  const using = statuses.find(({ paused }) => !paused) ?? statuses[0]!;
  return { using: using.id, sources: statuses };
}

/**
 * 模型来源写成接口里的样子：key、附加请求头只给设没设，地址抹掉凭据（同 itemOf）；暂停着没有、此刻先用哪一个见
 * modelSourcesStatus
 */
export function modelSourcesView(
  modelSources: ModelSources,
  pauses?: SourcePauses,
): ModelSourcesState {
  const { using, sources: statuses } = modelSourcesStatus(modelSources, pauses);
  return {
    using,
    sources: modelSources.sources.map((source, at) => ({
      ...statuses[at]!,
      baseURL: maskUrl(source.baseURL),
      apiKeySet: source.apiKey !== undefined,
      headersSet: source.headers !== undefined,
      models: [...source.models],
      currentModel: source.currentModel,
      sessionHeader: source.sessionHeader,
      filesApi: source.filesApi,
      filesApiDays: source.filesApiDays,
    })),
    purposes: { ...modelSources.purposes },
  };
}

/** 一项此刻的样子写成接口里的样子（原有的、插件的通用的部分） */
function itemOf(
  state: SettingState | PluginSettingState,
  definition: SettingDefinition,
  defaultValue: unknown,
  names?: TelegramNames,
): SettingItem {
  const { group, kind } = definition;
  const required = definition.required === true;
  const multiline = isMultiline(definition) ? { multiline: true as const } : {};
  if (kind === 'secret') {
    return {
      name: state.name,
      group,
      kind,
      source: state.source,
      required,
      ...multiline,
      set: state.raw !== undefined,
      ...(state.fallback
        ? { fallback: { source: state.fallback.source, set: state.fallback.raw !== undefined } }
        : {}),
    };
  }
  // 地址（ADR-0034）：值、退回的值、默认值都只给抹过凭据的样子（见 mask-url.ts）
  const shown = (raw: unknown) =>
    kind === 'url' && typeof raw === 'string' ? maskUrl(raw) : apiValue(raw);
  const value = shown(state.value);
  const fallback = state.fallback && shown(state.fallback.value);
  const defaultApi = shown(defaultValue);
  return {
    name: state.name,
    group,
    kind,
    source: state.source,
    required,
    ...multiline,
    ...(value !== undefined ? { value } : {}),
    ...(defaultApi !== undefined ? { default: defaultApi } : {}),
    ...(definition.kind === 'int'
      ? {
          min: definition.min,
          ...(definition.max !== undefined ? { max: definition.max } : {}),
          ...(definition.options ? { options: [...definition.options] } : {}),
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
