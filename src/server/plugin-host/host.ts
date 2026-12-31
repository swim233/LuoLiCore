import { existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { Context, Logger as CordisLogger, Service, type Fiber } from 'cordis';
import {
  installTools,
  ToolDefinitionError,
  ToolError,
  type Logger,
  type ToolDefinition,
  type ToolQuota,
} from '../../core/index.js';
import type {
  PluginCommand,
  ServiceDefinition,
  ToolPlacement,
  ToolProbeRun,
} from '../../plugin-api.js';
import type { Requester } from '../../net/index.js';
import { monitorDocClash } from '../monitors/docs.js';
import { createToolQuota } from '../plugin-tools.js';
import { checkPlugins } from '../plugins.js';
import type { PluginSettingDefinition } from '../settings/definitions.js';
import { pluginSettingDefinitions, toolEnabledFrom } from '../settings/plugin-settings.js';
import type { Settings, SettingsApplier, UpdateProblem } from '../settings/settings.js';
import { createCommandTable, findAfterSettling, type PluginCommands } from './commands.js';
import {
  coreModuleNames,
  registerCoreModules,
  type CoreAccess,
  type TelegramAccess,
} from './core-modules.js';
import { configFrom } from './config-schema.js';
import { createExtensions, type HostExtensions } from './extensions.js';
import { declarePlugin, type PluginDeclaration, type PluginStatuses } from './declaration.js';
import {
  defaultImporter,
  findEntry,
  importPlugin,
  listPluginDirs,
  oneLine,
  type Importer,
  type PluginModule,
} from './modules.js';
import type { RequestCounts } from '../request-counts.js';

// 插件的宿主（ADR-0030）：核心服务起一个 cordis 的 Context，挂上给插件用的几样（工具、服务、计数、设置项的状态、指令），
// 从仓库的 plugins/ 和数据目录的 plugins/ 按目录找插件（只读静态导出，不跑 apply），按每个插件的「已安装」安装、
// 卸载，设置改了按新的配置重新安装（失败时装回原来的配置，由设置把文件和内存改回去），数据目录的插件改了文件时
// 重新加载（见 reloadDir）。插件注册的东西记在这里，由 plugins() 整理成
// 内部的声明（declaration.ts），交给工具箱、设置、面板的接口去算。
// 一个插件出错只影响它自己：找插件时导入失败、Config 推不出项、名字不合规或和别的项重名的不进表；apply 抛错、注册
// 时冲突、超时（1 分钟）的装不上，已注册的撤掉

/** 等 promise 做完，最多 ms 毫秒：到时给 timedOut（promise 照旧在跑，只是不再等它） */
async function waitAtMost<T, U>(promise: Promise<T>, ms: number, timedOut: U): Promise<T | U> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<U>((resolve) => {
        timer = setTimeout(() => resolve(timedOut), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** 一个插件的「已安装」：LUOLI_PLUGIN_ 接插件名转大写 */
export function installedSettingName(plugin: string): string {
  return `LUOLI_PLUGIN_${plugin.toUpperCase()}`;
}

/**
 * 核心服务挂在 ctx 上的几样（插件的 inject 只能写这些）：注册用的五样、回复前的钩子和定时器（见 extensions.ts），和
 * 核心服务的八个模块（见 core-modules.ts）
 */
const hostServices: readonly string[] = [
  'tools',
  'services',
  'quotas',
  'statuses',
  'commands',
  'hooks',
  'timer',
  ...coreModuleNames,
];

/** 一个插件安装（apply）最多多久；超过算安装失败，已注册的撤掉 */
const applyTimeoutMs = 60_000;

/** 启动时最多等插件安装多久就开始收请求；没装好的装好以后再出现 */
export const startWaitMs = 10_000;

/** 卸载、重新安装时等进行中的工具调用、指令、钩子、事件和定时器的回调做完最多多久 */
export const drainMs = 30_000;

/**
 * 退出时卸载全部插件另用的两个上限，比运行中的短：等正在执行的工具、指令、回调，再等 cordis 撤销（插件自己的清理在这里面）。到
 * 上限不再等，照常往下退出。各插件同时卸载，所以合计 30 秒，就是 deploy/luoli.service 停止时限里「卸载插件」那一段：改了这里的，
 * 要同步改那里
 */
const exitDrainMs = 25_000;
const exitRevokeMs = 5_000;

/** 设置项的状态最多多少个字符（按码点数） */
const maxStatusChars = 100;

/** 给插件的配置：Config 里每一项此刻的值（未设置的凭据不给） */
type PluginConfig = Record<string, string | number | boolean>;

/** 插件从哪来：仓库的 plugins/（默认安装）、数据目录的 plugins/（默认不装，能重新加载） */
export type PluginSource = 'repo' | 'data';
type Source = PluginSource;

/** 找到的一个插件 */
type Entry = { name: string; dir: string; source: Source; module: PluginModule };

/** 一次安装：一个 fiber 和交给它的配置。dead：已经撤掉（超时、卸载），它后来注册、撤销的都不算 */
type Install = {
  plugin: string;
  fiber: Fiber;
  config: PluginConfig;
  /** 插件的 inject（核心服务的模块只给写了的插件用） */
  inject: readonly string[];
  /**
   * cordis 开始撤掉它了（卸载、重新加载时等进行中的调用做完以后，装不上时马上）：从这时起经核心服务的模块的调用
   * 抛错。dead 早一步（卸载一开始就置上），这之间还在执行的调用照常能用模块
   */
  disposed: boolean;
  dead: boolean;
  /** apply 做完过（第一次安装成了）：从这以后才算正在运行，它的工具才交给工具箱；重新安装期间照旧算 */
  ready: boolean;
  /** 正在安装、按新的配置重新安装时，等它做完（这期间调它的工具的，等装好再转给新的一份） */
  settling?: Promise<unknown>;
};

type ToolRecord = {
  install: Install;
  /** 交给工具箱的那一份：execute 包了一层（记进行中的调用；撤掉以后转给同名的新的那一份） */
  definition: ToolDefinition;
  probe?: ToolProbeRun;
  /** 哪些会话有它、要不要消息编号 */
  placement: ToolPlacement;
  live: boolean;
  inflight: number;
  idle: Array<() => void>;
};
type ServiceRecord = { install: Install; definition: ServiceDefinition };
type QuotaRecord = { install: Install; tool: string; setting: string; title: string };
type StatusRecord = { install: Install; setting: string; text: string };

/** 安装的结果：失败时 reason 是给人看的一句原因，timedOut 是超时 */
type InstallOutcome = { ok: true } | { ok: false; reason: string; timedOut: boolean };

/**
 * 一个插件此刻的状态（设置的接口里的「插件」，ADR-0030）：运行中（apply 做完、没在重新安装）、安装中（正在安装、
 * 按新的配置重新安装、重新加载）、未安装（「已安装」关着，或开着但还没装）、加载失败（导入失败、导出不对、
 * 和别的插件冲突等，没进表）、安装失败（「已安装」开着，上一次安装失败、超时）
 */
export type PluginStatus =
  'running' | 'installing' | 'not-installed' | 'load-failed' | 'install-failed';

/** 一个插件此刻的情况（见 PluginHost 的 states） */
export type PluginState = {
  /** 插件名；加载失败、读不到插件名的是目录名 */
  name: string;
  /** 来源和目录名，如 repo/fetch、data/demo：加载失败的插件可能和别的插件同名，靠它区分 */
  id: string;
  source: PluginSource;
  status: PluginStatus;
  /** 加载失败、安装失败的原因：同终端那一行冒号后面的部分（超时是「安装超时（1 分钟）」） */
  reason?: string;
  /** Config 顶层的 .meta() 里的 title、description；没写的不给，加载失败的没有 */
  title?: string;
  description?: string;
  /** Config 推出的凭据、设置项的名字（照声明的次序）；加载失败的是空的 */
  settings: string[];
  /** 正在运行时：它此刻注册着的工具、服务（名字），生效的指令（名字和说明），inject 里写的核心服务的模块 */
  registered?: {
    tools: string[];
    services: string[];
    commands: Array<{ name: string; description: string }>;
    modules: string[];
  };
};

export type PluginHost = {
  /** cordis 的根 Context */
  readonly root: Context;
  /**
   * 找插件：导入仓库 plugins/、数据目录 plugins/ 下的每个插件（不跑 apply），从 Config 推出它的项。导入失败、导出
   * 不对、Config 推不出项、名字不合规、和前面的插件或核心服务的项重名的不进表，各给一行（「插件 {名字} 加载失败：
   * {原因}」）
   */
  discover(): Promise<string[]>;
  /** 找到的插件名：仓库的在前、数据目录的在后，各自照插件名排 */
  names(): string[];
  /**
   * 插件的项的定义（并进设置的那张表）：每个找到的插件的「已安装」和 Config 推出的凭据、设置项，正在运行的插件
   * 的服务的三项。插件的工具的开关另由工具的 catalog 推
   */
  settingDefinitions(): PluginSettingDefinition[];
  /** 正在运行的插件（apply 做完、没撤掉），照 names() 的次序 */
  running(): string[];
  /** 正在运行的插件整理成的声明，照 names() 的次序（交给工具箱等） */
  plugins(): PluginDeclaration[];
  /**
   * 启动：「已安装」开着的插件同时安装，最多等 startWaitMs。这期间没装上的各给一行（返回）；之后才没装上的直接
   * 经 report 打出
   */
  start(): Promise<string[]>;
  /** 交给设置的 addApplier：改了「已安装」就安装、卸载，改了 Config 里的项就按新的配置重新安装 */
  readonly applier: SettingsApplier;
  /** 插件的设置项此刻的状态（插件经 ctx.statuses 报的） */
  readonly statuses: PluginStatuses;
  /** 插件注册的指令（Telegram、CLI 用，见 commands.ts） */
  readonly commands: PluginCommands;
  /**
   * 每个插件此刻的情况（设置的接口用）：找到的和加载失败的，照插件的次序（仓库的在前、数据目录的在后，各自照插件名，
   * 同名的照目录名）
   */
  states(): PluginState[];
  /** 加载失败的插件名（读不到插件名的是目录名） */
  loadFailed(): string[];
  /** 回复前的钩子、事件、定时器（见 extensions.ts）：会话管理、任务服务、退出时用 */
  readonly extensions: HostExtensions;
  /**
   * 重新加载数据目录里的一个插件目录（文件变了、新放进来、删掉了；见 watch.ts）：重新导入、更新设置的表，开着的
   * 按新的代码重新安装。改到一半的、新的装不上的，留着原来的那一份
   */
  reloadDir(dir: string): Promise<void>;
  /** 插件注册的东西变了（安装、卸载、重新安装）：合在一起通知一次 */
  onChange(listener: () => void | Promise<void>): () => void;
  /**
   * 有插件进入「安装中」（开始安装、按新的配置重新安装、重新加载）：合在一起通知一次，到时已经都装完了就不通知（装完的
   * 由 onChange 通知）。只给面板看状态用：这时不重建工具箱（插件撤到一半，工具不全）。listener 出错只记日志
   */
  onInstalling(listener: () => void): () => void;
  /** 等已经排上的安装、卸载和通知都做完（测试用） */
  settled(): Promise<void>;
  /** 退出：卸载全部插件 */
  dispose(): Promise<void>;
};

export function createPluginHost({
  dirs,
  dataRoot,
  reloading = (task) => task(() => {}),
  settings,
  feeds,
  logger,
  report,
  redact = (text) => text,
  coreToolNames,
  importer = defaultImporter,
  timing = {},
  core,
  telegram = () => undefined,
  createRequester,
}: {
  /** 仓库的插件目录（仓库的 plugins/ 下的各个插件目录，见 listPluginDirs），照这个次序找 */
  dirs: readonly string[];
  /** 数据目录的插件根目录（数据库目录下的 plugins/）；不给时没有数据目录的插件 */
  dataRoot?: string;
  /**
   * 重新加载时在设置的修改那一串里做（不和一次修改交错，见 Settings 的 exclusive）；task 拿到的 redefine 照宿主
   * 此刻的插件换设置的表（「已安装」、Config 推出的项进表、出表）。不给时不排、不换（测试）
   */
  reloading?: <T>(task: (redefine: () => void) => Promise<T>) => Promise<T>;
  /** 当前的设置（建宿主时还没有：discover 不用它） */
  settings: () => Settings;
  /** 计数记在这里（同服务的请求数） */
  feeds: () => RequestCounts;
  logger: Logger;
  /** 打到 stderr 的一行 */
  report: (line: string) => void;
  /**
   * 抹掉密钥（同打到终端的那一份）：安装失败、加载失败的原因给面板（读设置的接口、settings 事件、改设置的返回）之前
   * 先过它。插件抛的错里可能带着它自己的凭据。不给时原样
   */
  redact?: (text: string) => string;
  /** 核心服务自己的工具名（插件的工具不能和它们重名） */
  coreToolNames: readonly string[];
  importer?: Importer;
  /** 几个时限；测试里换短的 */
  timing?: {
    applyMs?: number;
    startWaitMs?: number;
    drainMs?: number;
    exitDrainMs?: number;
    exitRevokeMs?: number;
    commandMs?: number;
    hookMs?: number;
  };
  /**
   * 核心服务的模块底下的存储、任务、记忆：准备好时兑现（核心服务启动时比插件安装晚，插件这之前调用的等它）。
   * 不给时用到它们的模块调用抛错（测试）
   */
  core?: Promise<CoreAccess>;
  /** Telegram 前端（ctx.telegram 用）；没启动时 undefined */
  telegram?: () => TelegramAccess | undefined;
  /** ctx.http 建请求器的办法；默认是安全请求的 createRequester（测试里换） */
  createRequester?: () => Requester;
}): PluginHost {
  const applyMs = timing.applyMs ?? applyTimeoutMs;
  const waitMs = timing.startWaitMs ?? startWaitMs;
  const runningLimits = { drainMs: timing.drainMs ?? drainMs, revokeMs: applyMs };
  const exitLimits = {
    drainMs: timing.exitDrainMs ?? exitDrainMs,
    revokeMs: timing.exitRevokeMs ?? exitRevokeMs,
  };
  const root = new Context();
  const entries = new Map<string, Entry>();
  const installs = new Map<string, Install>();
  const fiberInstall = new WeakMap<Fiber, Install>();
  const tools: ToolRecord[] = [];
  const services: ServiceRecord[] = [];
  const quotas: QuotaRecord[] = [];
  const statusRecords: StatusRecord[] = [];
  const statuses = new Map<string, string>();
  const listeners = new Set<() => void | Promise<void>>();
  /** 正在按新的代码重新加载的插件：这期间调它的工具的，等做完再转给新的一份 */
  const pending = new Map<string, Promise<void>>();
  /** 加载失败的插件目录（启动时找到的、运行中放进数据目录的）：目录 → 名字（读不到时是目录名）、来源、原因 */
  const loadFailures = new Map<string, { name: string; source: Source; reason: string }>();
  /** 上一次安装失败、超时的原因（按插件名；装上了就去掉） */
  const installFailures = new Map<string, string>();
  /** 数据目录的插件导入时的版本号（每次导入一个新的，整个插件目录重新求值） */
  let version = 0;
  /** 开始退出了：不再重新加载 */
  let closed = false;

  // cordis 自己的日志（插件 apply 出错等）记进核心服务的日志
  root.logger.exporter({
    colors: false,
    export(message) {
      const text = oneLine(CordisLogger.format(this, message));
      const fields = { plugin: message.name, text };
      if (message.type === 'error') logger.error(fields, 'plugins.log');
      else if (message.type === 'warn') logger.warn(fields, 'plugins.log');
      else logger.info(fields, 'plugins.log');
    },
  });

  // ─── 通知：注册的东西变了 ───
  let scheduled: NodeJS.Timeout | undefined;
  let chain: Promise<void> = Promise.resolve();
  function changed(): void {
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = undefined;
      chain = chain.then(async () => {
        for (const listener of listeners) {
          try {
            await listener();
          } catch (error) {
            logger.error({ error: oneLine(error) }, 'plugins.listener_failed');
          }
        }
      });
    }, 0);
  }

  // ─── 通知：有插件进入「安装中」 ───
  const installingListeners = new Set<() => void>();
  let installingScheduled: NodeJS.Timeout | undefined;
  function installing(): void {
    if (installingScheduled || closed) return;
    installingScheduled = setTimeout(() => {
      installingScheduled = undefined;
      if (!names().some((name) => statusOf(name).status === 'installing')) return;
      for (const listener of installingListeners) {
        try {
          listener();
        } catch (error) {
          logger.error({ error: oneLine(error) }, 'plugins.listener_failed');
        }
      }
    }, 0);
  }

  /** 调用方的 ctx 属于哪一次安装（插件自己再装的子插件也算它的）；不是插件时抛错 */
  function installOf(ctx: Context): Install {
    let fiber: Fiber | undefined = ctx.fiber;
    while (fiber) {
      const found = fiberInstall.get(fiber);
      if (found) return found;
      const parent: Context | undefined = fiber.parent;
      if (!parent || parent.fiber === fiber) break;
      fiber = parent.fiber;
    }
    throw new Error('仅插件可以注册');
  }

  /** 这一次安装此刻注册着的（撤掉了的不算） */
  const alive = (install: Install) => !install.dead && installs.get(install.plugin) === install;

  /** 插件注册的指令：apply 做完过的才能用；插件正在安装、重新安装、重新加载时等它做完 */
  const commandTable = createCommandTable<Install>({
    logger,
    report,
    active: alive,
    usable: (install) => alive(install) && install.ready,
    settlingOf: (plugin) => installs.get(plugin)?.settling ?? pending.get(plugin),
    order: () => names(),
    ...(timing.commandMs !== undefined ? { timeoutMs: timing.commandMs } : {}),
  });

  /** 一个插件此刻的声明；extra 是要试着加上的（注册前检查用） */
  function viewOf(
    name: string,
    extra: Partial<Pick<PluginDeclaration, 'tools' | 'services'>> = {},
  ): PluginDeclaration {
    const { declaration } = entries.get(name)!.module;
    const own = <T extends { install: Install }>(records: readonly T[]) =>
      records.filter((record) => record.install.plugin === name && alive(record.install));
    const ownTools = own(tools).filter((record) => record.live);
    return declarePlugin({
      name,
      ...(declaration.title !== undefined ? { title: declaration.title } : {}),
      ...(declaration.summary !== undefined ? { summary: declaration.summary } : {}),
      tools: [...ownTools.map((record) => record.definition), ...(extra.tools ?? [])],
      services: [...own(services).map((record) => record.definition), ...(extra.services ?? [])],
      credentials: declaration.credentials,
      settings: declaration.settings,
      probes: ownTools.flatMap((record) =>
        record.probe ? [{ tool: record.definition.name, run: record.probe }] : [],
      ),
      quotas: own(quotas).map(({ tool, setting, title }) => ({ tool, setting, title })),
      telegramOnly: ownTools.flatMap(({ definition, placement: { telegramOnly: scope } }) =>
        scope ? [{ tool: definition.name, scope }] : [],
      ),
      messageIds: ownTools.flatMap(({ definition, placement }) =>
        placement.messageIds ? [definition.name] : [],
      ),
    });
  }

  /**
   * checkPlugins 查出的问题里属于这个插件的，用逗号连成一句（前面已经写了是哪个插件，不再带「插件定义有误」和
   * 插件名）；它自己没有问题时（如服务的声明有误）照原文
   */
  function problemsOf(
    name: string,
    result: Extract<ReturnType<typeof checkPlugins>, { ok: false }>,
  ): string {
    const own = result.problems.find((entry) => entry.plugin === name);
    return own ? own.problems.join('，') : result.error;
  }

  /** 正在运行的插件名（apply 做完过，没撤掉），照 names() 的次序 */
  const running = () =>
    names().filter((name) => {
      const record = installs.get(name);
      return record !== undefined && alive(record) && record.ready;
    });

  /** 装着（含正在 apply）的插件名，照 names() 的次序 */
  const installed = () => names().filter((name) => installs.has(name));

  /** 加上 extra 以后，装着的插件的声明放在一起还对不对（照 checkPlugins）；不对时抛错 */
  function assertDeclarations(
    name: string,
    extra: Partial<Pick<PluginDeclaration, 'tools' | 'services'>>,
  ): void {
    const others = installed().filter((other) => other !== name);
    const result = checkPlugins([...others.map((other) => viewOf(other)), viewOf(name, extra)]);
    if (!result.ok) throw new Error(problemsOf(name, result));
  }

  /**
   * 登记一样注册的东西：撤销时从列表里拿掉（已经拿掉了就不管）。正在安装、重新安装的插件注册、撤销时不通知：
   * 装好、装不上时另外通知一次（不然工具箱会照装到一半的样子重建）
   */
  function track<T extends { install: Install }>(list: T[], record: T): () => void {
    const notify = () => {
      if (record.install.settling === undefined) changed();
    };
    list.push(record);
    notify();
    return () => {
      const index = list.indexOf(record);
      if (index < 0) return;
      list.splice(index, 1);
      notify();
    };
  }

  // ─── 挂在 ctx 上的几样 ───
  class ToolsService extends Service {
    constructor(ctx: Context) {
      super(ctx, 'tools');
    }
    register(
      tool: ToolDefinition,
      { probe, ...placement }: ToolPlacement & { probe?: ToolProbeRun } = {},
    ): () => void {
      const caller = this.ctx;
      const install = installOf(caller);
      if (coreToolNames.includes(tool.name)) {
        throw new Error(`工具 ${tool.name} 与核心服务的工具冲突`);
      }
      const taken = tools.find(
        (record) => record.live && alive(record.install) && record.definition.name === tool.name,
      );
      if (taken) throw new Error(`工具 ${tool.name} 与插件 ${taken.install.plugin} 冲突`);
      try {
        installTools([tool], {});
      } catch (error) {
        if (error instanceof ToolDefinitionError) throw new Error(error.message, { cause: error });
        throw error;
      }
      const record: ToolRecord = {
        install,
        definition: tool,
        ...(probe ? { probe } : {}),
        placement,
        live: true,
        inflight: 0,
        idle: [],
      };
      record.definition = {
        ...tool,
        execute: async (input, ctx) => {
          if (!record.live || !alive(install)) {
            // 这次回复开始时取的那一份已经撤掉：转给同名的新的那一份；这个插件正在安装、重新安装时等它做完再找
            // （最多 applyMs，由安装自己的时限管）；没有了就不执行
            const now = await findAfterSettling(
              () =>
                tools.find(
                  (other) =>
                    other.live && alive(other.install) && other.definition.name === tool.name,
                ),
              () => installs.get(install.plugin)?.settling ?? pending.get(install.plugin),
            );
            if (!now) throw new ToolError('工具已卸载，操作未执行');
            return now.definition.execute(input, ctx);
          }
          record.inflight++;
          try {
            return await tool.execute(input, ctx);
          } finally {
            record.inflight--;
            if (record.inflight === 0) for (const resolve of record.idle.splice(0)) resolve();
          }
        },
      };
      assertDeclarations(install.plugin, { tools: [record.definition] });
      return caller.effect(() => {
        const untrack = track(tools, record);
        return () => {
          record.live = false;
          untrack();
        };
      }, `tools.register(${tool.name})`);
    }
  }

  class ServicesService extends Service {
    constructor(ctx: Context) {
      super(ctx, 'services');
    }
    register(service: ServiceDefinition): () => void {
      const caller = this.ctx;
      const install = installOf(caller);
      const clash = monitorDocClash([service]);
      if (clash) throw new Error(clash);
      assertDeclarations(install.plugin, { services: [service] });
      const record: ServiceRecord = { install, definition: service };
      return caller.effect(() => track(services, record), `services.register(${service.name})`);
    }
  }

  class QuotasService extends Service {
    constructor(ctx: Context) {
      super(ctx, 'quotas');
    }
    register(tool: string, options: { setting: string; title: string }): ToolQuota {
      const caller = this.ctx;
      const install = installOf(caller);
      const own = tools.some(
        (record) => record.install === install && record.live && record.definition.name === tool,
      );
      if (!own) throw new Error(`计数的工具 ${tool} 不是本插件注册的工具`);
      if (quotas.some((record) => record.install === install && record.tool === tool)) {
        throw new Error(`工具 ${tool} 的计数重复`);
      }
      const declared = entries
        .get(install.plugin)!
        .module.declaration.settings.find((setting) => setting.name === options.setting);
      if (declared?.kind !== 'int') {
        throw new Error(`计数的上限 ${options.setting} 不是本插件 Config 里的整数项`);
      }
      if (typeof options.title !== 'string' || !options.title.trim()) {
        throw new Error(`工具 ${tool} 的计数未填写名称`);
      }
      const record: QuotaRecord = { install, tool, setting: options.setting, title: options.title };
      caller.effect(() => track(quotas, record), `quotas.register(${tool})`);
      return createToolQuota({
        tool,
        setting: options.setting,
        fallback: declared.default,
        settings: settings(),
        feeds: feeds(),
      });
    }
  }

  class StatusesService extends Service {
    constructor(ctx: Context) {
      super(ctx, 'statuses');
    }
    set(setting: string, text: string): void {
      const caller = this.ctx;
      const install = installOf(caller);
      const own = entries
        .get(install.plugin)!
        .module.declaration.settings.some((declared) => declared.name === setting);
      const line =
        typeof text === 'string'
          ? [...text.replace(/\s+/g, ' ').trim()].slice(0, maxStatusChars).join('')
          : '';
      if (!own || !line) {
        logger.warn({ plugin: install.plugin, setting: String(setting) }, 'plugins.status_dropped');
        return;
      }
      const record: StatusRecord = { install, setting, text: line };
      caller.effect(() => {
        statusRecords.push(record);
        refreshStatuses();
        return () => {
          const index = statusRecords.indexOf(record);
          if (index >= 0) statusRecords.splice(index, 1);
          refreshStatuses();
        };
      }, `statuses.set(${setting})`);
    }
    notice(text: string): void {
      const install = installOf(this.ctx);
      const line = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
      if (!line) return;
      report(line);
      logger.info({ plugin: install.plugin, notice: line }, 'plugins.notice');
    }
  }

  class CommandsService extends Service {
    constructor(ctx: Context) {
      super(ctx, 'commands');
    }
    register(name: string, command: PluginCommand): () => void {
      const caller = this.ctx;
      const record = commandTable.prepare(installOf(caller), name, command);
      // 和内置的、别的插件的重名：只有这一条不生效（已经打了一行）
      if (!record) return () => {};
      return caller.effect(() => {
        const untrack = track(commandTable.records, record);
        commandTable.claim(record);
        return () => {
          record.live = false;
          untrack();
        };
      }, `commands.register(${name})`);
    }
  }

  /** 状态：每个设置项取最后报的那一条（撤掉了的不算） */
  function refreshStatuses(): void {
    statuses.clear();
    for (const record of statusRecords) {
      if (alive(record.install)) statuses.set(record.setting, record.text);
    }
  }

  new ToolsService(root);
  new ServicesService(root);
  new QuotasService(root);
  new StatusesService(root);
  new CommandsService(root);
  registerCoreModules(root, {
    callerOf: (ctx) => {
      let install: Install;
      try {
        install = installOf(ctx);
      } catch {
        throw new Error('仅插件可以调用核心服务的模块');
      }
      // 卸载、重新加载时等着做完的调用照常能用模块：按 cordis 真的撤掉它算，不按卸载开始算
      const { config } = install;
      return {
        plugin: install.plugin,
        inject: install.inject,
        alive: () => !install.disposed,
        // 按新的配置重新安装时用的还是这一条记录，换的是配置
        installed: () => alive(install) && install.config === config,
      };
    },
    ...(core ? { core } : {}),
    telegram,
    settings,
    ...(createRequester ? { createRequester } : {}),
    logger,
  });
  const extensions = createExtensions<Install>({
    root,
    ownerOf: installOf,
    pluginOf: (install) => install.plugin,
    active: alive,
    ready: (install) => alive(install) && install.ready,
    enabled: (install) => {
      const own = tools.filter((record) => record.install === install && record.live);
      const isOn = toolEnabledFrom(settings());
      return own.length === 0 || own.some((record) => isOn(record.definition.name));
    },
    order: () => names(),
    ...(core ? { core } : {}),
    ...(timing.hookMs !== undefined ? { hookMs: timing.hookMs } : {}),
    logger,
  });

  // ─── 找插件 ───

  /** 说起一个插件目录时写成「上一层/目录名」（如 plugins/fetch），不写整条路径 */
  const shownDir = (dir: string) => `${basename(dirname(dir))}/${basename(dir)}`;

  /** 找到的插件名：仓库的在前、数据目录的在后，各自照插件名排 */
  function names(): string[] {
    const of = (source: Source) =>
      [...entries.values()]
        .filter((entry) => entry.source === source)
        .map(({ name }) => name)
        .sort();
    return [...of('repo'), ...of('data')];
  }

  /** 导入一个插件目录（数据目录的带一个新的版本号）；出错时给出一句原因 */
  async function load(
    dir: string,
    source: Source,
  ): Promise<{ ok: true; module: PluginModule } | { ok: false; error: string }> {
    const entry = findEntry(dir);
    if (!entry) return { ok: false, error: '未找到入口文件' };
    return importPlugin(entry, {
      importer,
      known: hostServices,
      ...(source === 'data' ? { version: ++version } : {}),
    });
  }

  /**
   * 放进表里对不对：插件名和别的目录里的插件重复（先找到的算数，仓库的先找）、名字的规矩、凭据和设置项的声明、
   * 和别的插件、核心服务的项重名。不对时给出原因
   */
  function conflictOf(module: PluginModule, dir: string): string | undefined {
    const other = entries.get(module.name);
    if (other && other.dir !== dir) {
      const where = other.source === 'repo' ? '仓库' : '数据目录';
      return `插件名与${where}中 ${shownDir(other.dir)} 的插件冲突`;
    }
    const declarations = [...entries.values()]
      .filter((entry) => entry.dir !== dir && entry.name !== module.name)
      .map((entry) => declared(entry.module));
    const checked = checkPlugins([...declarations, declared(module)]);
    return checked.ok ? undefined : problemsOf(module.name, checked);
  }

  async function discover(): Promise<string[]> {
    const lines: string[] = [];
    const fail = (label: string, error: string, dir: string, source: Source) => {
      lines.push(`插件 ${label} 加载失败：${error}`);
      logger.error({ plugin: label, error }, 'plugins.load_failed');
      loadFailures.set(dir, { name: label, source, reason: error });
    };
    const found: Array<[string, Source]> = [
      ...dirs.map((dir): [string, Source] => [dir, 'repo']),
      ...(dataRoot ? listPluginDirs(dataRoot) : []).map((dir): [string, Source] => [dir, 'data']),
    ];
    for (const [pluginDir, source] of found) {
      const imported = await load(pluginDir, source);
      if (!imported.ok) {
        fail(basename(pluginDir), imported.error, pluginDir, source);
        continue;
      }
      const { module } = imported;
      const problem = conflictOf(module, pluginDir);
      if (problem) {
        fail(module.name, problem, pluginDir, source);
        continue;
      }
      entries.set(module.name, { name: module.name, dir: pluginDir, source, module });
    }
    logger.info({ plugins: names() }, 'plugins.discovered');
    return lines;
  }

  /** 只有 Config 推出的项的声明（找插件时查） */
  function declared(module: PluginModule): PluginDeclaration {
    return declarePlugin({
      name: module.name,
      credentials: module.declaration.credentials,
      settings: module.declaration.settings,
    });
  }

  // ─── 安装、卸载 ───

  function configOf(name: string): PluginConfig {
    const current = settings();
    return configFrom(entries.get(name)!.module.declaration.keys, (key) =>
      current.pluginValue(key),
    );
  }

  const isInstalled = (name: string) => settings().pluginValue(installedSettingName(name)) === true;

  /**
   * 等一次安装进行中的工具调用、指令、钩子、事件和定时器的回调做完（合计最多 limitMs）：卸载、重新安装之前先等，再让
   * cordis 撤销。cordis 撤销时插件登记的各样东西同时撤（关请求器等），不等完会把进行中的调用打断
   */
  async function drain(install: Install, limitMs = runningLimits.drainMs): Promise<void> {
    const busy = [
      ...tools.filter((record) => record.install === install && record.inflight > 0),
      ...commandTable.busy(install),
      ...extensions.busy(install),
    ];
    if (busy.length === 0) return;
    const idle = Promise.all(
      busy.map(
        (record) =>
          new Promise<void>((resolve) => {
            record.idle.push(resolve);
          }),
      ),
    );
    await waitAtMost(idle, limitMs, undefined);
  }

  /** 一次安装不再算数：它注册的东西马上不算，状态、通知跟着变（quiet 时不通知） */
  function retire(install: Install, { quiet = false } = {}): void {
    install.dead = true;
    if (installs.get(install.plugin) === install) installs.delete(install.plugin);
    refreshStatuses();
    if (!quiet) changed();
  }

  /** 让 cordis 撤掉一次安装（从这时起经核心服务的模块的调用抛错）；撤销出错只记日志 */
  function disposeFiber(install: Install): Promise<void> {
    install.disposed = true;
    return install.fiber.dispose().catch((error: unknown) => {
      logger.warn({ plugin: install.plugin, error: oneLine(error) }, 'plugins.dispose_failed');
    });
  }

  /** 撤掉一次安装：它注册的东西马上不算，cordis 那边的撤销不等（apply 卡住时 fiber 撤不掉） */
  function abandon(install: Install): void {
    if (install.dead) return;
    retire(install);
    void disposeFiber(install);
  }

  /** 等一次安装的 apply 做完：最多 applyMs */
  function settle(install: Install): Promise<InstallOutcome> {
    return waitAtMost(
      Promise.resolve(install.fiber).then(
        (): InstallOutcome => ({ ok: true }),
        (error: unknown): InstallOutcome => ({
          ok: false,
          reason: oneLine(error),
          timedOut: false,
        }),
      ),
      applyMs,
      { ok: false, reason: '安装超时（1 分钟）', timedOut: true },
    );
  }

  /** 按 config 安装一个插件（跑 apply），最多等 applyMs；装不上时撤掉 */
  async function install(name: string, config: PluginConfig): Promise<InstallOutcome> {
    const { module } = entries.get(name)!;
    let fiber: Fiber;
    try {
      fiber = root.use(module.component as never, config as never) as Fiber;
    } catch (error) {
      return { ok: false, reason: oneLine(error), timedOut: false };
    }
    const record: Install = {
      plugin: name,
      fiber,
      config,
      inject: module.component.inject ?? [],
      disposed: false,
      dead: false,
      ready: false,
    };
    installs.set(name, record);
    installing();
    fiberInstall.set(fiber, record);
    const settling = settle(record);
    record.settling = settling;
    const outcome = await settling;
    delete record.settling;
    if (outcome.ok) installFailures.delete(name);
    else installFailures.set(name, outcome.reason);
    if (!outcome.ok) abandon(record);
    else if (!record.dead) {
      record.ready = true;
      changed();
    }
    return outcome;
  }

  /**
   * 卸载：它注册的东西马上不算（再调它的工具以「工具已卸载」结束），等进行中的工具调用做完（最多 drainMs），再等
   * cordis 撤销（最多 revokeMs）。退出时用另外的两个上限
   */
  async function uninstall(
    name: string,
    { quiet = false, limits = runningLimits } = {},
  ): Promise<void> {
    const record = installs.get(name);
    if (!record) return;
    retire(record, { quiet });
    await drain(record, limits.drainMs);
    await waitAtMost(disposeFiber(record), limits.revokeMs, undefined);
  }

  /**
   * 按新的配置重新安装（cordis 的 update：撤销再跑 apply；插件接了 internal/update 时就地换）。装不上时撤掉这一份，
   * 按原来的配置重新安装
   */
  async function reinstall(name: string, config: PluginConfig): Promise<InstallOutcome> {
    const record = installs.get(name)!;
    const previous = record.config;
    // 进行中的调用做完再撤（这期间再调照旧给它）
    await drain(record);
    // update 一开始就撤掉原来注册的：在这之前标成正在重新安装（撤销、重新注册时不通知，调它的工具的等装好）
    let finish = () => {};
    record.settling = new Promise<void>((resolve) => (finish = resolve));
    installing();
    let outcome: InstallOutcome;
    try {
      // 配置不合 Config 时 cordis 直接拒绝，插件照原来的配置运行着
      record.fiber.update(config as never);
      record.config = config;
      outcome = await settle(record);
    } catch (error) {
      outcome = { ok: false, reason: oneLine(error), timedOut: false };
      delete record.settling;
      finish();
      return outcome;
    }
    delete record.settling;
    finish();
    if (outcome.ok) {
      changed();
      return outcome;
    }
    abandon(record);
    const restored = await install(name, previous);
    if (!restored.ok) failed(name, restored);
    return outcome;
  }

  /** 安装失败、超时：日志一行 */
  function logInstallFailure(name: string, outcome: Extract<InstallOutcome, { ok: false }>): void {
    logger.error(
      outcome.timedOut ? { plugin: name, timedOut: true } : { plugin: name, error: outcome.reason },
      'plugins.install_failed',
    );
  }

  /** 安装失败、超时时打到 stderr 的一行 */
  function installFailureText(
    name: string,
    outcome: Extract<InstallOutcome, { ok: false }>,
  ): string {
    return outcome.timedOut
      ? `插件 ${name} 安装超时（1 分钟）`
      : `插件 ${name} 安装失败：${outcome.reason}`;
  }

  /** 安装失败、超时（不是经设置的接口触发的，没有别处告诉人）：日志与 stderr 各一行 */
  function failed(name: string, outcome: Extract<InstallOutcome, { ok: false }>): void {
    logInstallFailure(name, outcome);
    report(installFailureText(name, outcome));
  }

  // 设置的修改、启动时的安装排成一串里的修改：同一个插件不同时安装、卸载
  let work: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = work.then(task);
    work = run.catch(() => {});
    return run;
  }

  async function start(): Promise<string[]> {
    const lines: Array<{ name: string; line: string }> = [];
    let waiting = true;
    const all = Promise.all(
      names()
        .filter(isInstalled)
        .map(async (name) => {
          const outcome = await install(name, configOf(name));
          if (outcome.ok) {
            logger.info({ plugin: name }, 'plugins.installed');
            return;
          }
          logInstallFailure(name, outcome);
          const line = installFailureText(name, outcome);
          if (waiting) lines.push({ name, line });
          else report(line);
        }),
    );
    await waitAtMost(all, waitMs, undefined);
    waiting = false;
    work = work.then(() => all);
    return lines.sort((a, b) => a.name.localeCompare(b.name)).map(({ line }) => line);
  }

  /** 改设置没成功时写在那一项上的原因 */
  const rollbackProblem = (name: string, reason: string): UpdateProblem => ({
    name,
    problem: { code: 'config', text: `插件设置更新失败，已回滚：${redact(reason)}` },
  });

  const applier: SettingsApplier = (change) =>
    serial(async () => {
      const keys = [...change.changed, ...change.restored];
      // 这一次动过的插件：出错时倒着改回去
      const done: Array<() => Promise<void>> = [];
      const undo = async () => {
        for (const step of done.reverse()) await step();
      };
      for (const name of names()) {
        const installedKey = installedSettingName(name);
        const current = installs.get(name);
        if (keys.includes(installedKey)) {
          const want = isInstalled(name);
          if (want && !current) {
            const outcome = await install(name, configOf(name));
            if (!outcome.ok) {
              // 经设置的接口打开的：原因回给面板，只记日志
              logInstallFailure(name, outcome);
              await undo();
              return [rollbackProblem(installedKey, outcome.reason)];
            }
            logger.info({ plugin: name }, 'plugins.installed');
            done.push(() => uninstall(name));
            continue;
          }
          if (!want && current) {
            const previous = current.config;
            await uninstall(name);
            logger.info({ plugin: name }, 'plugins.uninstalled');
            done.push(async () => {
              const outcome = await install(name, previous);
              if (!outcome.ok) failed(name, outcome);
            });
            continue;
          }
          // 「已安装」生效的值没变（如文件里没写、这次送开）：照下面看这次有没有动它的配置项
        }
        const own = entries.get(name)!.module.declaration.keys;
        const touched = keys.filter((key) => own.includes(key));
        if (touched.length === 0) continue;
        if (!current) {
          // 「已安装」开着、但没在运行（启动时、回滚时装不上）：照新的配置安装一次，装不上同样回滚
          if (!isInstalled(name)) continue;
          const outcome = await install(name, configOf(name));
          if (!outcome.ok) {
            logInstallFailure(name, outcome);
            await undo();
            return [rollbackProblem(touched[0]!, outcome.reason)];
          }
          logger.info({ plugin: name }, 'plugins.installed');
          done.push(() => uninstall(name));
          continue;
        }
        const previous = current.config;
        const outcome = await reinstall(name, configOf(name));
        if (!outcome.ok) {
          logger.warn(
            outcome.timedOut
              ? { plugin: name, timedOut: true }
              : { plugin: name, error: outcome.reason },
            'plugins.update_failed',
          );
          await undo();
          return [rollbackProblem(touched[0]!, outcome.reason)];
        }
        logger.info({ plugin: name }, 'plugins.updated');
        done.push(async () => {
          const back = await reinstall(name, previous);
          if (!back.ok) failed(name, back);
        });
      }
      return [];
    });

  // ─── 重新加载（数据目录的插件） ───

  /** 删掉的插件目录：卸载、出表（设置文件里它那一块原样留着） */
  async function remove(entry: Entry, redefine: () => void): Promise<void> {
    await uninstall(entry.name);
    entries.delete(entry.name);
    installFailures.delete(entry.name);
    redefine();
    changed();
    logger.info({ plugin: entry.name }, 'plugins.removed');
  }

  async function reloadNow(dir: string, redefine: () => void): Promise<void> {
    let before = [...entries.values()].find((entry) => entry.dir === dir);
    // 改到一半的：留着原来的那一份；原来没有（新放进来的）就是加载失败
    const keepOld = (reason: string, name = before?.name ?? basename(dir)) => {
      if (before) {
        report(`插件 ${name} 重新加载失败，已保留原版本：${reason}`);
        logger.warn({ plugin: name, error: reason }, 'plugins.reload_failed');
      } else {
        report(`插件 ${name} 加载失败：${reason}`);
        logger.error({ plugin: name, error: reason }, 'plugins.load_failed');
        // 面板的插件清单里多一个加载失败的
        loadFailures.set(dir, { name, source: 'data', reason });
        changed();
      }
    };
    // 原来加载失败的目录：这次删掉了、加载成了，都不再算（加载又失败的在 keepOld 里记上新的原因）
    if (loadFailures.delete(dir)) changed();
    if (!existsSync(dir) || !findEntry(dir)) {
      if (before) await remove(before, redefine);
      return;
    }
    const loaded = await load(dir, 'data');
    if (!loaded.ok) return keepOld(loaded.error);
    const next = loaded.module;
    const problem = conflictOf(next, dir);
    if (problem) return keepOld(problem, next.name);
    // 插件名换了：照删掉原来的、新放进来一个处理
    if (before && before.name !== next.name) {
      await remove(before, redefine);
      before = undefined;
    }
    const { name } = next;
    const previous = before;
    const record = installs.get(name);
    entries.set(name, { name, dir, source: 'data', module: next });
    // Config 多了、少了的项进表、出表（值不丢）
    redefine();
    const restore = () => {
      if (previous) entries.set(name, previous);
      else entries.delete(name);
      redefine();
    };

    if (!record) {
      // 没在运行：「已安装」关着的只更新它的项
      if (!isInstalled(name)) {
        logger.info({ plugin: name }, previous ? 'plugins.reloaded' : 'plugins.added');
        changed();
        return;
      }
      // 开着却没在运行（原来装不上的；新放进来、设置文件里写着开的）：照新的代码装一次
      const outcome = await install(name, configOf(name));
      if (outcome.ok) {
        logger.info({ plugin: name }, 'plugins.installed');
        return;
      }
      if (previous) {
        restore();
        keepOld(outcome.reason);
      } else failed(name, outcome);
      changed();
      return;
    }

    // 在运行：按新的代码重新安装。先等进行中的调用（见 uninstall）；这期间调它的工具的，等做完再转给新的一份
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    pending.set(name, done);
    installing();
    // 撤销原来那一份注册的东西时不通知（工具箱不照装到一半的样子重建），做完一起通知
    record.settling = done;
    try {
      const config = record.config;
      await uninstall(name, { quiet: true });
      const outcome = await install(name, configOf(name));
      if (outcome.ok) {
        logger.info({ plugin: name }, 'plugins.reloaded');
        return;
      }
      // 新的装不上：换回原来的代码，按原来的配置重新装上
      restore();
      const back = await install(name, config);
      if (!back.ok) failed(name, back);
      keepOld(outcome.reason);
      changed();
    } finally {
      pending.delete(name);
      finish();
    }
  }

  /** 一个找到的插件此刻的状态（见 PluginStatus） */
  function statusOf(name: string): { status: PluginStatus; reason?: string } {
    const record = installs.get(name);
    if (pending.has(name)) return { status: 'installing' };
    if (record && alive(record)) {
      return { status: record.ready && !record.settling ? 'running' : 'installing' };
    }
    const failure = installFailures.get(name);
    if (isInstalled(name) && failure !== undefined) {
      return { status: 'install-failed', reason: failure };
    }
    return { status: 'not-installed' };
  }

  /** 见 PluginHost 的 states */
  function states(): PluginState[] {
    const commands = commandTable.commands.list();
    const found = [...entries.values()].map((entry): PluginState => {
      const { name, dir, source, module } = entry;
      const { declaration } = module;
      const { status, reason } = statusOf(name);
      const view = status === 'running' ? viewOf(name) : undefined;
      return {
        name,
        id: `${source}/${basename(dir)}`,
        source,
        status,
        ...(reason === undefined ? {} : { reason: redact(reason) }),
        ...(declaration.title !== undefined ? { title: declaration.title } : {}),
        ...(declaration.summary !== undefined ? { description: declaration.summary } : {}),
        settings: [...declaration.keys],
        ...(view
          ? {
              registered: {
                tools: view.tools.map((tool) => tool.name),
                services: view.services.map((service) => service.name),
                commands: commands
                  .filter((command) => command.plugin === name)
                  .map(({ name: command, description }) => ({ name: command, description })),
                modules: (module.component.inject ?? []).filter((item) =>
                  (coreModuleNames as readonly string[]).includes(item),
                ),
              },
            }
          : {}),
      };
    });
    const failed = [...loadFailures].map(([dir, { name, source, reason }]): PluginState => ({
      name,
      id: `${source}/${basename(dir)}`,
      source,
      status: 'load-failed',
      reason: redact(reason),
      settings: [],
    }));
    const rank = (state: PluginState) => (state.source === 'repo' ? 0 : 1);
    return [...found, ...failed].sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  }

  /** 见 PluginHost 的 reloadDir：排在设置的修改那一串里，再排进宿主自己的那一串 */
  const reloadDir = (dir: string): Promise<void> =>
    reloading((redefine) => serial(async () => (closed ? undefined : reloadNow(dir, redefine))));

  return {
    root,
    discover,
    names,
    settingDefinitions() {
      return names().flatMap((name) => {
        const { declaration } = entries.get(name)!.module;
        const installedSwitch: PluginSettingDefinition = {
          name: installedSettingName(name),
          group: 'tools',
          kind: 'switch',
          // 仓库的插件默认安装，数据目录的默认不装
          default: entries.get(name)!.source === 'repo',
          title: '已安装',
          owner: { plugin: name, role: 'installed' },
        };
        const record = installs.get(name);
        const view = declarePlugin({
          name,
          credentials: declaration.credentials,
          settings: declaration.settings,
          services:
            record && alive(record)
              ? services
                  .filter((service) => service.install === record)
                  .map((service) => service.definition)
              : [],
        });
        return [installedSwitch, ...pluginSettingDefinitions([view])];
      });
    },
    running,
    plugins: () => running().map((name) => viewOf(name)),
    start,
    applier,
    reloadDir,
    statuses,
    commands: commandTable.commands,
    states,
    loadFailed: () => [...loadFailures.values()].map(({ name }) => name),
    extensions,
    onInstalling(listener) {
      installingListeners.add(listener);
      return () => installingListeners.delete(listener);
    },
    onChange(listener) {
      listeners.add(listener);
      // 登记得晚（插件已经开始安装）时补一次通知，不漏掉登记之前装好的
      changed();
      return () => listeners.delete(listener);
    },
    async settled() {
      for (;;) {
        await work;
        if (scheduled) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          continue;
        }
        const tail = chain;
        await tail;
        if (tail === chain && !scheduled) return;
      }
    },
    async dispose() {
      // 不再重新加载；正在重新加载的做完再卸载（不然它会在卸载以后再装上）。正在执行的指令中止
      closed = true;
      commandTable.commands.close();
      extensions.close();
      await work;
      // 各插件同时卸载，不一个一个等：合计最多 exitDrainMs 加 exitRevokeMs
      await Promise.all(installed().map((name) => uninstall(name, { limits: exitLimits })));
      if (scheduled) clearTimeout(scheduled);
      scheduled = undefined;
      if (installingScheduled) clearTimeout(installingScheduled);
      installingScheduled = undefined;
      await chain;
    },
  };
}
