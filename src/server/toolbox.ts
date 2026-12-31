import {
  installTools,
  ToolDefinitionError,
  type ConversationSettings,
  type InstalledTool,
  type Logger,
  type ToolDefinition,
} from '../core/index.js';
import type { ServiceDefinition, TelegramScope } from '../plugin-api.js';
import type { PluginDeclaration } from './plugin-host/declaration.js';
import { inTelegramScope } from './plugin-host/owner-request.js';
import type { Env } from '../shared/config.js';
import { setupTools } from '../shared/tools.js';
import {
  CredentialError,
  pluginCredentials,
  settingsCredentials,
  type CredentialSecrets,
  type CredentialSource,
} from './credentials.js';
import type { ConversationPlace } from './conversation-place.js';
import { createMonitorDoc, monitorDocClash, type MonitorDoc } from './monitors/docs.js';
import {
  declaredLimits,
  installServices,
  prepareService,
  serviceFailed,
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
import type { SettingValues } from './settings/definitions.js';
import type { PluginToolExtras } from './plugin-tools.js';
import type { RequestCounts } from './request-counts.js';
import type { ServingLayer, ToolDeclaration, ToolForm, ToolGroup } from './tool-declaration.js';
import { tryMonitorName } from './tool-names.js';
import type { SettingsToolGroup } from './types.js';
import { arrangeForDispatch } from './worker/arrange.js';

// 工具箱（ADR-0014、ADR-0023）：插件声明的服务和工具此刻装没装上、此刻的工具清单。
// 先由 createToolCatalog 定下全部可能出现的工具（catalog：每个工具的开关、组、历史的呈现、显示名都照它），
// 再由 createToolBox 照合并好的设置装一次；运行中改了插件的项（凭据、设置项、服务的开关和两项限制）以后由
// refresh 照当时的设置重新算：服务层换成此刻安装着的服务，工具清单换成新的一份（回复、摘要开始时经设置来源取）。
// 一个服务此刻算安装：开关开着，必需的凭据都齐，检查通过。
// 工具的次序：插件的工具（凭据齐了的）、外部服务的两个（读文档、调服务，至少一个服务安装着时），然后是各组件声明的
// （见 tool-declaration.ts），照组件清单、组、组里名字的先后。工具的开关（LUOLI_TOOL_*）关着的不发给模型（经核心的
// disabledTools）；「测试监听」关着时，任务工具里监听的部分一并去掉。能分派 worker 时，她自己的那一份另由 arrange 换过
// （见 worker/arrange.ts），worker 用的是没换过的；用合并后的那份记忆的会话（ADR-0042），记忆的工具也在 arrange 里换成另一套
// 说明。照设置换的（检索历史消息的说明随配没配语义检索换）她和 worker 看到的要一样，所以换在 tools 里，不在 arrange 里

/** 一个服务没安装的原因：缺凭据、停用（开关关着）、配置检查没过（运行中才会有） */
export type UninstalledReason = 'missing' | 'disabled' | 'config';

/** 一个工具：名字、显示名（没有显示名的是工具名）、来自哪个插件（核心服务自己的没有） */
export type ToolEntry = { readonly name: string; readonly title: string; readonly plugin?: string };

/**
 * 全部可能出现的工具（ADR-0023；插件运行中变了以后重新定，ADR-0030）：正在运行的插件的全部工具，注册了服务时
 * 连同服务的四个工具、带监听的任务工具，加上各组件声明的。每个工具的开关、组照它；一个工具
 * 此刻没安装、停用了，它的组件没启动，开关和组照旧在（呈现历史另用这次运行里见过的全部工具，见 plugin-host/toolkit.ts）。
 * 服务的工具里的服务、接口名称照注册了的全部服务写
 */
export type ToolCatalog = {
  /** 全部可能出现的工具，照发给模型的次序（交给核心呈现历史、交给界面摘要；不该发给模型） */
  readonly tools: readonly InstalledTool[];
  /** 同一组工具的名字、显示名、插件 */
  readonly entries: readonly ToolEntry[];
  /**
   * 有开关的工具（名字、显示名、插件）：entries 加上一个服务都没注册时也有的读文档、调服务、测试监听、查看动态。
   * 这四个是核心服务的工具，它们的开关是核心服务的项，有没有服务都在设置的表里（ADR-0030：插件运行中装卸，
   * 服务时有时无，开关不能跟着出表）
   */
  readonly switches: readonly ToolEntry[];
  /** 工具的组（见 SettingsToolGroup），不看此刻用不用得了 */
  readonly groups: readonly SettingsToolGroup[];
  /** 给设置页的组：声明它的组件没启动的标上这次运行用不了 */
  groupsNow(): readonly SettingsToolGroup[];
  /** 至少一个服务安装着时才有的工具（读文档、调服务、试跑监听、查动态） */
  readonly needsService: ReadonlySet<string>;
  /** 能测试凭据的工具（插件声明了测试方法的，ADR-0023） */
  readonly testable: ReadonlySet<string>;
  /**
   * 这一刻的工具定义（工具箱用）：给了 serving（至少一个服务安装着）时有服务的工具、任务工具里监听的部分；monitors 为
   * false 时（「测试监听」关着）任务工具不带监听的部分、没有试跑监听
   */
  definitions(serving: ServingLayer | undefined, monitors?: boolean): ToolDefinition[];
  /** 能分派 worker 时她自己的那几个，换掉 definitions 里同名的（见 worker/arrange.ts） */
  dispatchedDefinitions(serving: ServingLayer | undefined, monitors: boolean): ToolDefinition[];
  /** 用合并后的那份记忆的会话（ADR-0042）换成这一份 */
  readonly sharedMemoryTools: readonly ToolDefinition[];
  /** 照设置换的几份：when 为真时换掉同名的 */
  readonly settingsVariants: ReadonlyArray<{
    when(values: SettingValues): boolean;
    readonly definitions: readonly ToolDefinition[];
  }>;
  /**
   * 不看工具自己的开关，这一次都不给的核心服务的工具：总开关关着的组，没启动的组件造的、它声明的组里的，这个会话没有的
   * （位置的几个工具只在用户自己的会话里）。不知道是哪个会话时（worker）不给 conversation
   */
  withheld(values: SettingValues, conversation?: ConversationPlace): readonly string[];
  /**
   * 只在哪几种 Telegram 会话里给的插件工具（注册时写明的，ADR-0048）。worker 的工具清单不带是哪个会话，所以它永远没有这些
   */
  readonly telegramOnly: ReadonlyMap<string, TelegramScope>;
  /** 要用消息编号的插件工具（注册时写明的，ADR-0048） */
  readonly messageIdTools: ReadonlySet<string>;
  /** 每天的次数有上限的插件工具（注册时写明的） */
  readonly counted: ReadonlySet<string>;
  /** 只有 worker 有的：不在上面的清单里，没有开关；认显示名、摘要用，也不许插件的工具和它们重名 */
  readonly workerTools: readonly InstalledTool[];
  /** 她的这个工具，worker 有没有（她这一次有的话） */
  workerHas(tool: string): boolean;
};

/** 声明了工具的：组件清单里的一项 */
export type ToolSource = { readonly name: string; readonly tools?: ToolDeclaration<never> };

/** 外部服务的两个工具归底座，排在各组件的前面 */
const serviceGroup: ToolGroup = {
  id: 'services',
  title: '外部服务',
  desc: '阅读服务文档，调用已安装的服务。',
  tools: ['read_docs', 'call_service'],
  needsService: true,
};

/**
 * 定下全部可能出现的工具：正在运行的插件注册的工具（ADR-0030；插件变了以后重新定）和核心服务自己的工具（components 声明的）。
 * 每个工具的开关要并进设置的那张表。插件的声明要先查过（checkPlugins）。元文档要读得了（checkDoc 时）、不能有服务叫
 * monitor；工具照工具的规则查一遍（重名等）。有误时返回错误信息（启动时打到 stderr 后退出）。服务层、组件给出的东西都在
 * 工具执行时才取
 */
export function createToolCatalog({
  plugins,
  layer,
  components,
  given,
  monitorDoc = createMonitorDoc(),
  checkDoc = true,
}: {
  plugins: readonly PluginDeclaration[];
  /** 服务层（catalog 里的工具执行时才取） */
  layer: () => Pick<ServiceLayer, 'call' | 'check' | 'readDoc'>;
  /** 组件的清单：工具照它的先后排 */
  components: readonly ToolSource[];
  /** 一个组件给出的东西；没启动时没有，这时它的工具都不给 */
  given: (component: string) => unknown;
  /** 元文档；测试里换成临时文件 */
  monitorDoc?: MonitorDoc;
  /**
   * 查不查元文档读得了（ADR-0030：启动时总是查，不管有没有服务；插件运行中变了以后重建时不再查）
   */
  checkDoc?: boolean;
}): { ok: true; catalog: ToolCatalog } | { ok: false; error: string } {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);

  const problem = monitorDocClash(declared) ?? (checkDoc ? monitorDoc.check() : undefined);
  if (problem) return { ok: false, error: problem };

  const sources = components.flatMap(({ name, tools }) => {
    if (!tools) return [];
    const take = (): never => {
      const value = given(name);
      // 没启动时它的工具都不给，走不到这里
      if (value === undefined) throw new Error(`组件 ${name} 未启动`);
      return value as never;
    };
    return [{ name, tools, take }];
  });
  const coreGroups = [serviceGroup, ...sources.flatMap(({ tools }) => tools.groups)];
  const order = new Map(
    coreGroups.flatMap(({ tools }) => tools).map((name, index) => [name, index] as const),
  );
  /** 照组的先后排；不在任何一组里的不知道排在哪里，算定义有误 */
  function ordered(definitions: readonly ToolDefinition[]): ToolDefinition[] {
    const loose = definitions.filter(({ name }) => !order.has(name));
    if (loose.length > 0) {
      throw new ToolDefinitionError(
        loose.map(({ name }) => ({ tool: name, problems: ['未列入任何工具组'] })),
      );
    }
    return definitions.toSorted((a, b) => order.get(a.name)! - order.get(b.name)!);
  }

  const definitions = (serving: ServingLayer | undefined, monitors = true): ToolDefinition[] => {
    const form: ToolForm = { serving, monitors };
    return [
      ...pluginTools,
      ...ordered([
        ...(serving ? createServiceTools(serving, { monitorDoc }) : []),
        ...sources.flatMap(({ tools, take }) => tools.define(take, form)),
      ]),
    ];
  };

  // 服务的工具照全部声明了的服务写（说明、界面摘要里的名称）；执行时经此刻的服务层
  const every: ServingLayer = {
    services: declared.map((definition) => serviceInfoOf(definition, declaredLimits(definition))),
    call: (...args) => layer().call(...args),
    check: (...args) => layer().check(...args),
    readDoc: (...args) => layer().readDoc(...args),
  };
  const workerTools = sources.flatMap(({ tools, take }) => tools.workerOnly?.(take) ?? []);
  let withServices: ToolDefinition[];
  let withoutServices: ToolDefinition[];
  let all: ToolDefinition[];
  try {
    // 有没有服务，两份都在这里定：漏列进组的可能只在其中一份里
    withServices = definitions(every);
    withoutServices = definitions(undefined);
    all = declared.length > 0 ? withServices : withoutServices;
    installTools([...all, ...workerTools], {});
  } catch (error) {
    if (error instanceof ToolDefinitionError) return { ok: false, error: error.message };
    throw error;
  }

  const pluginOf = new Map(
    plugins.flatMap((plugin) => plugin.tools.map((tool) => [tool.name, plugin.name] as const)),
  );
  const entryOf = ({ name, title }: ToolDefinition): ToolEntry => {
    const plugin = pluginOf.get(name);
    return { name, title: title ?? name, ...(plugin !== undefined ? { plugin } : {}) };
  };
  const entries: ToolEntry[] = all.map(entryOf);
  const always = new Set(withoutServices.map(({ name }) => name));
  const groups = groupsOf(plugins, entries, coreGroups);
  const notForWorker = new Set(
    coreGroups.flatMap(({ tools, worker }) => (worker === false ? tools : [])),
  );
  /** 一个组件没启动时用不了的：它造的，和它声明的组里别的组件造的 */
  const lostOf = ({ tools, take }: (typeof sources)[number]): string[] => [
    ...tools.define(take, { serving: every, monitors: true }).map(({ name }) => name),
    ...tools.groups.flatMap((group) => group.tools),
  ];
  const started = (name: string) => given(name) !== undefined;
  return {
    ok: true,
    catalog: {
      tools: all.map((definition): InstalledTool => ({ definition, env: {} })),
      entries,
      switches: withServices.map(entryOf),
      groups,
      groupsNow() {
        const down = new Set<string>(
          sources.flatMap(({ name, tools }) =>
            started(name) ? [] : tools.groups.map(({ id }) => id),
          ),
        );
        return groups.map((group) =>
          down.has(group.id) ? { ...group, unavailable: true as const } : group,
        );
      },
      needsService: new Set(entries.flatMap(({ name }) => (always.has(name) ? [] : [name]))),
      testable: new Set(plugins.flatMap((plugin) => plugin.probes.map(({ tool }) => tool))),
      definitions,
      dispatchedDefinitions: (serving, monitors) =>
        sources.flatMap(
          ({ tools, take }) => tools.variants?.dispatching?.(take, { serving, monitors }) ?? [],
        ),
      sharedMemoryTools: sources.flatMap(
        ({ tools, take }) => tools.variants?.sharedMemory?.(take) ?? [],
      ),
      settingsVariants: sources.flatMap(({ tools, take }) => {
        const variant = tools.variants?.settings;
        return variant ? [{ when: variant.when, definitions: variant.define(take) }] : [];
      }),
      withheld: (values, conversation) => [
        ...coreGroups.flatMap(({ master, tools }) =>
          master !== undefined && !values[master] ? tools : [],
        ),
        ...sources.flatMap((source) =>
          started(source.name)
            ? (source.tools.withheld?.(source.take(), conversation) ?? [])
            : lostOf(source),
        ),
      ],
      telegramOnly: new Map(
        plugins.flatMap((plugin) =>
          plugin.telegramOnly.map(({ tool, scope }) => [tool, scope] as const),
        ),
      ),
      messageIdTools: new Set(plugins.flatMap((plugin) => plugin.messageIds)),
      counted: new Set(plugins.flatMap((plugin) => plugin.quotas.map(({ tool }) => tool))),
      workerTools: workerTools.map((definition) => ({ definition, env: {} })),
      workerHas: (tool) => !notForWorker.has(tool),
    },
  };
}

/**
 * 工具的组：每个带工具的插件一组（照插件名的先后，ADR-0030；名称是插件声明的，没写时是第一个工具的显示名），然后是核心
 * 服务自己的几组。组里的工具照发给模型的次序；一个工具都没有的组不列（一个服务都没声明时没有外部服务、监听两组）
 */
function groupsOf(
  plugins: readonly PluginDeclaration[],
  entries: readonly ToolEntry[],
  coreGroups: readonly ToolGroup[],
): SettingsToolGroup[] {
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
  for (const { id, title, desc, needsService, master, tools } of coreGroups) {
    const own = new Set(tools);
    const listed = names.filter((name) => own.has(name));
    if (listed.length === 0) continue;
    groups.push({
      id,
      title,
      ...(desc !== undefined ? { desc } : {}),
      ...(needsService ? { needsService } : {}),
      ...(master !== undefined ? { master } : {}),
      tools: listed,
    });
  }
  return groups;
}

export type ToolBox = {
  /**
   * 这次回复、摘要用的工具（经设置来源交给核心）：tools 是此刻装上的工具，「测试监听」的开关关着时是任务工具
   * 不带监听部分、没有试跑监听的那一份，照设置换的几份也换好了；disabled 是这一次不给的，核心把它们去掉：开关关着的，只在
   * 某几种 Telegram 会话里给、这个会话不是的（照此刻设置里的 owner），没有每天的次数时有上限的插件工具，和 catalog 的
   * withheld。插件的工具挂着设置项此刻的值和每天的计数（给了 extras 时）。arrange 把它换成她自己的那一份（核心的 arrangeTools）：
   * 用合并后的那份记忆的会话换记忆的三个工具，能分派 worker 时换几个（见 worker/arrange.ts）；worker 用 tools。
   * conversation 是会话在哪里；不知道时（worker）不给，照哪里都不是处理
   */
  forReply(conversation?: ConversationPlace): {
    tools: readonly InstalledTool[];
    disabled: readonly string[];
    /** 要用消息编号的工具（见 ReplyTools） */
    messageIdTools: ReadonlySet<string>;
    arrange: NonNullable<ConversationSettings['arrangeTools']>;
  };
  /** 此刻装上的工具，照发给模型的次序（不看工具的开关）；安装情况变了以后是新的一份 */
  installed(): readonly InstalledTool[];
  /** 全部可能出现的工具（见 ToolCatalog） */
  readonly catalog: ToolCatalog;
  /**
   * 此刻没装上的插件工具：工具名、缺的凭据（照插件名的先后；运行中由文件给出的凭据读不了的也在这里，缺的是空的）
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
 * 启动时建工具箱：照当前的设置装上服务（见 installServices：停用的、缺凭据的、配置有误的不装，各提示一行）和
 * 工具（缺凭据的、凭据由文件给出而读不了的不装，各提示一行；开关关着的不提示）。全部可能出现的工具先由
 * createToolCatalog 定下来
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
  counts,
  canSendTo,
  extras,
  lenient = false,
  previousTools = [],
  failures = new Map<string, string>(),
  toolFailures = new Map<string, string>(),
}: {
  plugins: readonly PluginDeclaration[];
  catalog: ToolCatalog;
  settings: Pick<Settings, 'pluginItems' | 'pluginValue' | 'catalog' | 'values'>;
  /** 启动时的环境变量（能由文件给出的凭据的 fileEnv 只认它） */
  env: Env;
  /** 服务层：安装着的服务由工具箱换 */
  layer: ServiceLayer;
  /** 这次运行里见过的凭据的值：装上的服务的凭据、由凭据算出的主机名记进去 */
  secrets: Pick<CredentialSecrets, 'add' | 'list'>;
  logger: Logger;
  /** 启动时的提示（打到 stderr） */
  report: (line: string) => void;
  /**
   * 每天的次数；这次运行没有时（feeds.db 无法打开），服务一个都不装，每天的次数有上限的插件工具哪个会话都不给：数不了次数就
   * 不能放行
   */
  counts: () => RequestCounts | undefined;
  /** 这个平台的会话发不发得了文件；不知道平台时算发不了 */
  canSendTo: (platform: string | undefined) => boolean;
  /** 给插件的工具挂上设置项的值和每天的计数（见 plugin-tools.ts）；不给时不挂 */
  extras?: Pick<PluginToolExtras, 'attach'>;
  /**
   * 运行中插件变了以后重建（ADR-0030）时为真：不照启动时的规矩（缺凭据、停用打到 stderr），照运行中改了插件的项
   * 那一套（见 refresh：没装上的只记日志，配置有误的服务、凭据文件读不了的工具提示一行）
   */
  lenient?: boolean;
  /** 重建之前的那一份工具（lenient 时只用来记装上、卸下了哪些工具的日志） */
  previousTools?: readonly InstalledTool[];
  /**
   * 凭据齐了、配置有误的服务提示过的原因（见 serviceFailed）：工具箱跟着插件重建时传同一份，同一个原因只说一次
   */
  failures?: Map<string, string>;
  /** 同 failures，给凭据由文件给出、读不了的插件工具（见 toolFailed） */
  toolFailures?: Map<string, string>;
}): { ok: true; toolbox: ToolBox } | { ok: false; error: string } {
  const declared = plugins.flatMap((plugin) => plugin.services);
  const pluginTools = plugins.flatMap((plugin) => plugin.tools);
  const credentials = settingsCredentials({ settings, env });
  const limits = serviceLimitsFrom(settings);
  const enabled = serviceEnabledFrom(settings);
  const toolEnabled = toolEnabledFrom(settings);
  /** 此刻能装的服务 */
  const installable = () => (counts() ? declared : []);

  /**
   * 凭据齐了的插件工具取它们的值（由文件给出的这时才读）。读不了的工具记下问题（照没装上处理，见 toolFailed）；
   * 缺凭据的不取（之后不装）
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

  /**
   * 凭据由文件给出、读不了的工具（不装，ADR-0030，用户定的：同服务配置有误，不再整个启动报错退出）：提示一行
   * 「工具 {名字} 安装失败：{原因}」（几处问题用「；」连起来），记一条 error tools.config_failed；同一个工具同一个
   * 原因只说一次（toolFailures 记着说过的）。别的工具（装上的、缺凭据的、清单里没有了的）从 toolFailures 拿掉，
   * 再坏时再说
   */
  function toolFailed(
    definitions: readonly ToolDefinition[],
    failed: ReadonlyMap<string, string[]>,
  ): void {
    const listed = new Set(definitions.map(({ name }) => name));
    for (const name of toolFailures.keys()) {
      if (!listed.has(name) || !failed.has(name)) toolFailures.delete(name);
    }
    for (const [tool, problems] of failed) {
      const reason = problems.join('；');
      if (toolFailures.get(tool) === reason) continue;
      toolFailures.set(tool, reason);
      report(`工具 ${tool} 安装失败：${reason}`);
      logger.error({ tool, problems: problems.length }, 'tools.config_failed');
    }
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

  let current: readonly InstalledTool[] = previousTools;
  let plain: readonly InstalledTool[] | undefined;
  // 能分派 worker 时她自己的那几个，连同「测试监听」关着时用的
  type Dispatched = Record<'monitored' | 'unmonitored', readonly ToolDefinition[]>;
  let dispatched: Dispatched = { monitored: [], unmonitored: [] };
  const dispatchedOf = (): Dispatched => {
    const layer = serving();
    const of = (monitors: boolean) => catalog.dispatchedDefinitions(layer, monitors);
    return { monitored: of(true), unmonitored: of(false) };
  };
  let skipped: ReadonlyArray<{ name: string; missing: string[] }> = [];
  if (!lenient) {
    // 启动时：服务
    const startup = installServices(installable(), credentials, {
      logger,
      report,
      limits,
      enabled,
      failures,
    });
    if (!startup.ok) return startup;
    serve(startup.services);

    // 启动时：工具
    const startDefinitions = catalog.definitions(serving());
    const startEnv = toolEnv(startDefinitions);
    toolFailed(startDefinitions, startEnv.failed);
    const setup = setupTools(
      startDefinitions.filter(({ name }) => !startEnv.failed.has(name)),
      startEnv.env,
      { logger, report, has: credentials.has },
    );
    if (!setup.ok) return setup;
    current = setup.tools;
    plain = withoutMonitors(current);
    dispatched = dispatchedOf();
    // 照清单的先后；凭据文件读不了的也算没装上（凭据都设了，缺的是空的）
    const startSkipped = new Map(setup.skipped.map((entry) => [entry.name, entry]));
    skipped = startDefinitions.flatMap(({ name }) => {
      if (startEnv.failed.has(name)) return [{ name, missing: [] }];
      const entry = startSkipped.get(name);
      return entry ? [entry] : [];
    });
  }

  function refresh(touched: readonly string[] = []): { installed: string[]; recheck: string[] } {
    const before = new Set(layer.services.map(({ name }) => name));
    const services: InstalledService[] = [];
    const nextReasons = new Map<string, UninstalledReason>();
    for (const definition of installable()) {
      if (!enabled(definition)) {
        nextReasons.set(definition.name, 'disabled');
        failures.delete(definition.name);
        continue;
      }
      const prepared = prepareService(definition, credentials, limits(definition), secrets.list());
      if (prepared.kind === 'installed') services.push(prepared.service);
      else nextReasons.set(definition.name, prepared.kind === 'missing' ? 'missing' : 'config');
      // 配置有误：照没安装处理，提示一行（同一个原因只说一次）。改设置时保存之前检查过，到这里多半是启动以后才
      // 装好的插件的服务、或凭据文件在那之后读不了了
      if (prepared.kind === 'invalid') {
        serviceFailed(definition.name, prepared.problems, { logger, report, failures });
      } else failures.delete(definition.name);
    }
    // 没注册了的服务（插件卸载了）忘掉：装回来时还是配置有误，再说一次
    const declaredNames = new Set(declared.map(({ name }) => name));
    for (const name of failures.keys()) if (!declaredNames.has(name)) failures.delete(name);
    serve(services);

    const definitions = catalog.definitions(serving());
    const { env: values, failed } = toolEnv(definitions);
    toolFailed(definitions, failed);
    const usable = definitions.filter(({ name }) => !failed.has(name));
    const previous = current;
    try {
      const installed = installTools(usable, values);
      current = installed.tools;
      plain = withoutMonitors(current);
      dispatched = dispatchedOf();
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

  // 运行中重建：照运行中改了插件的项那一套装一遍
  if (lenient) refresh();

  const sharedMemory = new Map(catalog.sharedMemoryTools.map((tool) => [tool.name, tool]));
  /** 记忆的三个工具换成用合并后的那份记忆的会话的，别的原样 */
  const withSharedMemory = (tool: InstalledTool): InstalledTool => {
    const definition = sharedMemory.get(tool.definition.name);
    return definition ? { ...tool, definition } : tool;
  };

  // 照设置换的：同一份清单只换一次，给同一个数组。核心和 extras 的 attach 按清单是不是同一份决定要不要重算
  const variants = catalog.settingsVariants.map(({ when, definitions }) => {
    const replacements = new Map(definitions.map((definition) => [definition.name, definition]));
    const swapped = new WeakMap<readonly InstalledTool[], readonly InstalledTool[]>();
    return {
      when,
      swap(tools: readonly InstalledTool[]): readonly InstalledTool[] {
        let result = swapped.get(tools);
        if (!result) {
          result = tools.map((tool) => {
            const definition = replacements.get(tool.definition.name);
            return definition ? { ...tool, definition } : tool;
          });
          swapped.set(tools, result);
        }
        return result;
      },
    };
  });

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
      forReply: (conversation) => {
        const values = settings.values();
        const withheld = new Set(catalog.withheld(values, conversation));
        const counting = counts() !== undefined;
        const given = (name: string) => {
          const scope = catalog.telegramOnly.get(name);
          return (
            toolEnabled(name) &&
            !withheld.has(name) &&
            (counting || !catalog.counted.has(name)) &&
            (!scope || inTelegramScope(conversation, scope, values.LUOLI_TELEGRAM_OWNER))
          );
        };
        const unmonitored = !toolEnabled(tryMonitorName) && plain;
        const tools = variants.reduce(
          (list, { when, swap }) => (when(values) ? swap(list) : list),
          unmonitored || current,
        );
        return {
          // 插件的工具挂上设置项此刻的值：这次回复从头到尾用这一份
          tools: extras ? extras.attach(tools) : tools,
          disabled: catalog.entries.flatMap(({ name }) => (given(name) ? [] : [name])),
          messageIdTools: catalog.messageIdTools,
          arrange: (offered, { sharedMemory }) =>
            arrangeForDispatch(
              sharedMemory ? offered.map(withSharedMemory) : offered,
              dispatched[unmonitored ? 'unmonitored' : 'monitored'],
              () => canSendTo(conversation?.platform),
            ),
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
