import {
  createFileUploads,
  createMemoryFileStore,
  createMemoryStorage,
  createModel,
  createPromptFiles,
  createSecrets,
  installTools,
  type CaptionSettings,
  type FileStore,
  type InstalledTool,
  type Logger,
  type MemoryMergeSettings,
  type SourceList,
  type Storage,
} from '../core/index.js';
import { testPrompts } from '../core/test-prompts.js';
import { createApp } from './app.js';
import { newToken } from './auth/cli-token.js';
import { createAuth, type AuthEvent } from './auth/service.js';
import { createChats, type Chats } from './chat.js';
import { systemClock, type Clock } from './clock.js';
import type { Component, Offers, PendingComponent } from './components/component.js';
import { createComponentHost } from './components/host.js';
import { componentList } from './components/index.js';
import { createEvents, type Push } from './events.js';
import type { FeedsDb } from './feeds-db.js';
import type { HistoryIndex } from './history/indexer.js';
import { createHistoryCalls, createHistoryTools } from './history/tools.js';
import { createMemoryTools } from './memories/tools.js';
import { createReadFeedTool, createTryMonitorTool } from './monitors/tools.js';
import { canSendTo, createDeliveries, createWebDeliverer } from './send-files/deliver.js';
import { createSendFileTools } from './send-files/tools.js';
import { createOriginalImageTool } from './original-image.js';
import { createServiceLayer, type ServiceLayer } from './services/layer.js';
import type { PluginDeclaration } from './plugin-host/declaration.js';
import type { Requester } from '../net/index.js';
import type { Env } from '../shared/config.js';
import {
  createCredentialSecrets,
  trackCredentials,
  type CredentialSecrets,
} from './credentials.js';
import { createProbe } from './settings/probe.js';
import { createPluginToolExtras, type PluginToolExtras } from './plugin-tools.js';
import { countsFrom, type RequestCounts } from './request-counts.js';
import { createTimeZoneControl, followTimeZone } from './time-zone.js';
import { startOfDay } from './today.js';
import type { MonitorDoc } from './monitors/docs.js';
import { checkPlugins } from './plugins.js';
import { toolSwitchDefinitions } from './settings/plugin-settings.js';
import type { PluginSettingDefinition } from './settings/definitions.js';
import type { PluginStatuses } from './plugin-host/declaration.js';
import { createToolBox, createToolCatalog, type ToolBox, type ToolCatalog } from './toolbox.js';
import { createGistQueue } from './gists/queue.js';
import { createLive } from './live.js';
import { openLocationDb, type LocationDb } from './location/location-db.js';
import type { AddressSource } from './location/names.js';
import { observeStorage } from './observed-storage.js';
import { createPromptStore } from './prompts.js';
import { relayChanges } from './relay.js';
import { createSlots, modelFetchOf } from './slots.js';
import {
  createSessions,
  type SessionOptions,
  type SessionPlugins,
  type Sessions,
} from './sessions.js';
import { createStatus } from './status.js';
import { createTaskTools } from './tasks/tools.js';
import { toolSummaries } from './tool-summary.js';
import { announceSettings } from './settings/announce.js';
import { createConnectionTest, describeFailure } from './settings/connection.js';
import { createModelList } from './settings/model-list.js';
import { createEmbed, createEmbeddingTest } from './history/embedding.js';
import {
  captionSource,
  conversationSource,
  fileUploadsCache,
  mergeSource,
  modelCache,
  replyFormatOf,
  replyFormats,
  trackModelSecrets,
  workerSource,
  type Model,
  type ModelOptions,
} from './settings/runtime.js';
import type { LogSource } from './logs/read.js';
import type { PluginCommands } from './plugin-host/commands.js';
import type { HostExtensions } from './plugin-host/extensions.js';
import type { PluginRows } from './settings/plugins-view.js';
import type { SettingValues } from './settings/definitions.js';
import type { Settings } from './settings/settings.js';
import { createSourceLists } from './settings/source-lists.js';
import { createSourcePauses } from './settings/source-pauses.js';
import {
  describeServices,
  describeTools,
  modelSourcesStatus,
  monitorTaskCounts,
  settingsResponse,
  toolDescriptions,
  telegramNames,
  toolUsage,
} from './settings/view.js';
import type {
  LiveSnapshot,
  ServiceStatus,
  SettingsService,
  SettingsTool,
  StartupItem,
} from './types.js';
import { createViews } from './views.js';
import type { PublicUrl } from './public-url.js';
import { openWorkersDb, type WorkersDb } from './worker/workers-db.js';
import { lastSeqs, openWebState } from './web-state.js';
import { fixedSettings } from '../core/test-kit.js';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APICallError, simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { vi } from 'vitest';
import { createRequester } from '../net/index.js';
import { onClose, onlyLoopback } from '../net/test-server.js';
import { parseServerConfig } from './config.js';
import { openFeedsDb } from './feeds-db.js';
import { recording } from './services/test-services.js';
import { readSettingsFile } from './settings/file.js';
// 以下是还没迁成组件的各块自己用的，迁走一块就删它的那几行。第 2 批的几块分头迁，它们的几段不挨着，免得合并时冲突
// 记忆
import { createMemoryMerging, mergeNotifier } from './memories/merge.js';
import { createMemoryService } from './memories/service.js';
import { followMemoryOwner } from './memories/shared.js';
// 任务
import { canDispatch } from './settings/runtime.js';
import { createTaskService } from './tasks/service.js';
// 请求记录
import { openRequestLogging, type RequestLogging } from '../shared/request-log.js';
import { followRequestLog } from './settings/runtime.js';
// 位置
import { qweatherCity } from './location/city.js';
import { createLocationService } from './location/service.js';
// 联系人名单
import { createContacts } from './contacts/service.js';
// 图片描述
import { createCaptioner, type Captioner } from '../core/index.js';
import { backfillCaptions, followCaptionSwitch } from './captions.js';
import { createViewedImages } from './original-image.js';
// worker、标题摘要
import { createGists, type Gists } from './gists/service.js';
import { createSavedFiles } from './send-files/saved-files.js';
import { captionQueueOf } from './slots.js';
import { createWorkers } from './worker/service.js';

// 测试用：把服务的网页部分（存储包一层、已读、数据、事件、接口）装起来，不起端口

export const testPort = 7310;
export const testHost = `127.0.0.1:${testPort}`;

export type LogEntry = { level: string; msg: string; fields: Record<string, unknown> };

export function recordingLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const record = (level: string) => (fields: object, msg: string) => {
    entries.push({ level, msg, fields: fields as Record<string, unknown> });
  };
  return {
    logger: { info: record('info'), warn: record('warn'), error: record('error') },
    entries,
  };
}

export const testStatus: ServiceStatus = {
  startedAt: '2026-11-08T00:00:00.000Z',
  uptimeSeconds: 42,
  telegram: { enabled: true, connected: false },
  assistant: { name: '洛璃', wakeWords: ['nori'] },
  web: { author: 'Alice' },
};

/**
 * 测试用的编号来源（ADR-0019 的随机编号换成可控的）：任务和记忆各数各的，互不影响。
 * 任务的第 n 个是 `a` 加 5 位的 n（a00001、a00002…），记忆的第 n 条是 `b` 加 5 位的 n（全部会话一起数）。
 * 一个存储用一个，任务按 id 先后建时，id 为 n 的任务的编号就是 #a0000n，建记忆不影响它
 */
export function testRefs(): (kind: 'task' | 'memory') => string {
  let tasks = 0;
  let memories = 0;
  const pad = (n: number) => String(n).padStart(5, '0');
  return (kind) => (kind === 'memory' ? `b${pad(++memories)}` : `a${pad(++tasks)}`);
}

/** 内存存储，编号用 testRefs（id 为 n 的任务的编号是 a 加 5 位的 n，第 n 条记忆是 b 加 5 位的 n） */
export function testStorage(): Storage {
  return createMemoryStorage({ newRef: testRefs() });
}

/**
 * 一份存储，另能让下一次回复停在读历史之前：stall 之后开始的那次回复停在预留序号那里，到 open 为止。这期间写进去的它都
 * 读得到
 */
export function stallingStorage(storage: Storage = testStorage()) {
  let waiting: { reached: boolean; opened: Promise<void> } | undefined;
  return {
    storage: {
      ...storage,
      async openConversation(id: string) {
        const store = await storage.openConversation(id);
        return {
          ...store,
          async reserve() {
            const current = waiting;
            waiting = undefined;
            if (current) {
              current.reached = true;
              await current.opened;
            }
            return store.reserve();
          },
        };
      },
    } satisfies Storage,
    stall() {
      const { promise, open } = gate();
      const current = { reached: false, opened: promise };
      waiting = current;
      return { reached: () => current.reached, open };
    },
  };
}

/** 没有进行中的回复的现场 */
export const emptyLive: LiveSnapshot = { seq: 0, replies: [] };

/** 没有设置时助手的名字（通行密钥的选项里的站点名称） */
export const testAssistantName = '洛璃';

/** 直接用 createApp 的测试里网页会话的发言人名称（通行密钥的选项里的账号名） */
export const testWebName = 'Alice';

/**
 * 登录（ADR-0034），给直接用 createApp 的测试：内存里的 web.db、现生成的 CLI 令牌。headers 是带着这个令牌的
 * Authorization
 */
export async function testAuth(logger: Logger) {
  const webState = await openWebState(':memory:', async () => []);
  const cliToken = newToken();
  const auth = createAuth({
    store: webState.auth,
    cliToken,
    logger,
    assistantName: () => testAssistantName,
    webName: () => testWebName,
  });
  return { auth, cliToken, webState, headers: { authorization: `Bearer ${cliToken}` } };
}

/** 空的数据（内存存储里没有会话），给只测页面、访问控制、SSE 连接的测试用 */
export function emptyViews() {
  return createViews({
    storage: createMemoryStorage(),
    fileStore: createMemoryFileStore(),
    webState: {
      readSeq: () => 0,
      advanceRead: () => 0,
      title: () => undefined,
      setTitle() {},
      avatar: () => undefined,
      avatars: () => [],
      putAvatar() {},
      close() {},
    },
    redact: (text) => text,
  });
}

/**
 * 装一套：storage 是核心的存储（默认内存），observed 是包过一层的（写入经过它才有事件）；
 * 已读位置存在内存里的 web.db，第一次打开时照常用现有会话初始化；「此刻」与服务的状态照服务里的
 * 接法装上（status 给了就用它代替）。给了 model 时再装上会话管理（回复由「此刻」旁听）、网页会话的
 * 对话接口与任务服务（网页会话的到点入口、取消任务的接口），接法与 main.ts 相同；taskTools 时
 * 任务工具接在 tools 后面。给了 monitors（服务层与 feeds.db）时任务服务带上监听的引擎；服务层里有服务时
 * 任务工具还能建、改监听任务，最后多试跑监听、查动态两个工具。memoryTools 时记忆的三个工具接在最后（照
 * 服务的次序）；记忆的服务和记忆的接口总是有（经包过的存储），返回的 memories 就是它，它的「现在」取 clock
 * （没给时取 now）。定时器不自己开始（测试里调
 * tasks.start()）。request 默认带上本机的 Host 和这次的 CLI 令牌（ADR-0034），bare 只带 Host。
 * plugins（ADR-0023，要同时给 settings）：照服务的接法由工具箱装上插件的服务和工具（服务层在这里建，凭据记进
 * 要抹掉的秘密），保存前一个服务的凭据一起检查，改了插件的项以后重新算安装情况；这时工具清单全由工具箱给
 * （tools、taskTools、memoryTools、monitors 不再用），每次回复经设置来源取此刻的清单和开关关着的工具。
 * 插件的声明先经 testPlugins 定下全部可能出现的工具（设置要照它的 settings 合并：每个工具的开关在里面）
 */
export async function testService({
  storage = testStorage(),
  fileStore = createMemoryFileStore(),
  dist = '/nonexistent-luoli-dist',
  heartbeat,
  backlogLimit,
  timeZone = 'Asia/Singapore',
  now,
  status,
  telegram,
  delayMs,
  model,
  sources,
  tools = [],
  maxRetries = 0,
  author = 'Alice',
  secrets = [],
  taskTools = false,
  memoryTools = false,
  sendFiles,
  originalImages = false,
  clock,
  monitors,
  settings,
  prompts,
  plugins,
  avatarClock,
  commands,
  logs,
  extensions,
  captions = false,
  webDbPath = ':memory:',
  gists: gistModel,
  titles: titleModel,
  components: list = componentList,
  auth: authOptions = {},
  history,
  workersDb = openWorkersDb(':memory:'),
  workerFilesDir = '/dev/null/worker-files',
  locationDb = openLocationDb(':memory:'),
  address = async () => undefined,
}: {
  storage?: Storage;
  fileStore?: FileStore;
  dist?: string;
  heartbeat?: number;
  backlogLimit?: number;
  /** 数据统计、工具今天的用量按哪个时区算：给名字时固定是它，给函数时每次现取（如 serverTimeZone：照服务，跟着进程的时区） */
  timeZone?: string | (() => string);
  now?: () => Date;
  status?: () => ServiceStatus;
  /** 启动了 Telegram 时它的唤醒词（给了设置时以设置里的为准）；不给时当作没启动 */
  telegram?: { wakeWords: readonly string[] };
  /** 逐字片段攒多久 */
  delayMs?: number;
  /** 给了才装会话管理与对话接口 */
  model?: ReturnType<SessionOptions['settings']>['model'];
  /** 会话、worker 用这几家模型来源，代替 model 和设置里的 */
  sources?: SourceList;
  tools?: readonly InstalledTool[];
  maxRetries?: number;
  /** 网页会话里发言人的名字 */
  author?: string;
  /** 要从错误文字里抹掉的秘密（服务里是 API key 与 Telegram token） */
  secrets?: string[];
  /** 装上任务工具（接在 tools 后面） */
  taskTools?: boolean;
  /** 装上记忆的三个工具（ADR-0019，接在记忆的工具前面那些后面） */
  memoryTools?: boolean;
  /**
   * 发送文件（ADR-0024）：给了时装上两个工具（接在最后；给了 plugins 时工具清单里本来就有），下载用这个请求器；
   * 投递方照服务的接法登记了网页会话的（存进 fileStore），别的平台的由测试经返回的 deliveries 登记
   */
  sendFiles?: { requester: Requester };
  /** 装上查看原图（接在最后；给了 plugins 时工具清单里本来就有）：照服务的接法找图、读原图 */
  originalImages?: boolean;
  /**
   * 检索、读取历史消息：给了时照服务的接法读这个索引（index 是 search.db 上建的索引）。没给 plugins 时给了才装上两个
   * 工具（接在记忆的工具后面）；给了 plugins 时工具清单里本来就有，没给 index（包括没给 history）时照 search.db 打不开
   * 处理：这次运行不给这两个工具
   */
  history?: { index?: HistoryIndex };
  /** 派出的 worker 的 workers.db，默认在内存里；返回的 workers 是那一层，测试里调 workers.start() */
  workersDb?: WorkersDb;
  /** worker 存的文件放在哪里；没给时存不进去（保存失败） */
  workerFilesDir?: string;
  /** 位置（ADR-0041）的 location.db，默认在内存里；返回的 location 是那一层，测试里调 location.start() */
  locationDb?: LocationDb;
  /** 查坐标附近的道路（服务里来自插件），默认查不到 */
  address?: AddressSource;
  /** 任务服务、worker、位置那几层的时钟（测试里用假的） */
  clock?: Clock;
  /** 监听（ADR-0014）：服务层与 feeds.db */
  monitors?: { layer: ServiceLayer; feeds: FeedsDb };
  /**
   * 设置（ADR-0016），照服务的接法：给了时有设置的接口（读、改、测试连接），改了推 settings 事件（名称变了
   * 另推 status）；助手名称、发言人名称取它当时的值（author 不再用）；设置里的 API key 记进要抹掉的
   * 秘密（和 secrets 同一份）。给了 model 或 endpoint 时会话的回复类设置也从它取（经设置来源，maxRetries
   * 不再用）。
   * endpoint 是假的模型服务（fetch）：给了时模型对象照服务的接法从模型来源取，用 createModel 建（没变时
   * 不重建），测试连接也发给它；没给时模型对象总是 model，测试连接不能用。requestLog 给了时照服务的接法打开
   * 请求记录（开关、保留天数取设置，跟着设置切换），回复的请求经它那一层。startup、tools、
   * services、requestsToday 是 GET 里只读的几样，默认空的
   */
  /**
   * 提示词（ADR-0016），照服务的接法：给了时会话的提示词从这几个目录读（每次回复、摘要开始时重读，覆盖目录里的
   * 盖过内置目录里的），有提示词的接口（读、存、恢复），存了推 prompts 事件；不给时提示词是测试用的固定副本、
   * 人设是「你是测试助手」，没有提示词的接口
   */
  prompts?: { dir: string; overrideDir: string; personaPath?: string };
  /** 头像的服务、白名单外的人和群的「现在」（测试里用假的）；不给时是真的时间 */
  avatarClock?: () => Date;
  /** 插件的指令（ADR-0030）：给了时有指令的接口（CLI 用），和别的接口一样看「正在退出」 */
  commands?: PluginCommands;
  /** 读日志的接口读哪个文件；不给时没有这个接口 */
  logs?: LogSource;
  /**
   * 图片的描述（核心的 captions.ts）：给了 model 或 settings.endpoint 时照服务的接法建一个描述的队列，接到会话管理上；
   * 给了 settings 时开关、模型、重试次数从设置取（同 main.ts），开关从关拨到开时补写一遍；没给 settings 时一直开着、
   * 模型是 model、重试次数是 maxRetries。默认不建（别的测试里发的图不另请求模型）。返回的 captioner、
   * backfillCaptions（照启动时的做法补写全部会话）给测试用
   */
  captions?: boolean;
  /**
   * 插件的回复前的钩子、事件（ADR-0030）：照服务的接法接到会话管理和任务服务上。是取值函数（宿主比测试服务建得晚），
   * 用到时才取，取到 undefined 时什么都不做
   */
  extensions?: () => HostExtensions | undefined;
  /**
   * 生成任务的标题、worker 的标题和摘要用的模型（和回复的分开，两边的请求各数各的），要同时给 model：给了时照服务的接法
   * 接上，不重试，等着再试的时间照 clock；启动时的补由测试调返回的 gists.start()。默认不接
   */
  gists?: Model;
  /** 生成会话标题用的模型（和回复的分开），要同时给 model；不重试。不给时不启用标题那个组件 */
  titles?: Model;
  /** 组件的清单，默认和服务用同一份；测试里换掉其中一个（如启动失败的）。检索历史消息的照 history 给的索引，换掉时才真的启动 */
  components?: ReadonlyArray<Component | PendingComponent>;
  /** web.db 的路径；默认在内存里（要另开一个连接模拟别的进程时给临时文件） */
  webDbPath?: string;
  /**
   * 登录（ADR-0034）：公网地址、登录的「现在」（测试里用假时钟）、SSE 重查的间隔、登录通知的口子。request 默认带着
   * 这次的 CLI 令牌，bare 什么凭证都不带
   */
  auth?: {
    publicUrl?: PublicUrl;
    now?: () => Date;
    recheckMs?: number;
    notify?: (event: AuthEvent) => void;
  };
  /** 插件（见上）：testPlugins 的结果、启动时的环境变量、服务层用的 feeds.db 和请求器、服务层的「现在」 */
  plugins?: {
    prepared: TestPlugins;
    env: Env;
    feeds: FeedsDb;
    requester: Requester;
    now?: () => Date;
  };
  settings?: {
    current: Settings;
    startup?: StartupItem[];
    tools?: SettingsTool[];
    services?: SettingsService[];
    endpoint?: typeof globalThis.fetch;
    requestLog?: { path: string };
    /** 测试凭据的时限（默认 30 秒） */
    probeTimeoutMs?: number;
    /** 插件的设置项的状态（插件经 ctx.statuses 报的，ADR-0030） */
    statuses?: PluginStatuses;
    /**
     * 插件、留着的设置（ADR-0030，见 pluginRows）：给了时 GET、settings 事件里有这两样，能删留着的设置（照服务的接法）
     */
    plugins?: () => PluginRows;
    /** 订阅「有插件进入安装中」（宿主的 onInstalling，ADR-0030）：给了时那一刻推一次 settings 事件 */
    installing?: (listener: () => void) => () => void;
  };
} = {}) {
  const { logger, entries } = recordingLogger();
  // 要抹掉的秘密：照服务的接法只有一份，设置里的 API key 也记进去
  const secretSet = createSecrets(secrets);
  if (settings) trackModelSecrets(settings.current, secretSet);
  const redact = secretSet.redact;
  const slots = createSlots();
  const requestCounts = countsFrom(slots.requestCounts.current);
  const replyActive = (replyId: string) => slots.replyActive.current()?.(replyId) ?? false;
  const owner = () => settings?.current.values().LUOLI_TELEGRAM_OWNER;
  // 给了假时钟用它，没给时用 now（都没给时是真的时间）
  const nowOf = clock ? () => clock.now() : (now ?? (() => new Date()));
  /** 会话、任务、worker 都要有模型才建 */
  const withModel = model !== undefined || settings?.endpoint !== undefined;

  // 这次不启动的组件：没有给它要的东西。迁成组件以后也照这张表，不真的启动
  const absent = new Set<string>([
    // 由测试自己用 startTelegramFrontend 接上
    'telegram',
    ...(monitors || plugins ? [] : ['feeds']),
    ...(settings?.requestLog ? [] : ['requests']),
    ...(withModel ? [] : ['tasks', 'workers']),
    ...(withModel && gistModel ? [] : ['gists']),
  ]);
  /** 工具箱、组件启动时打到 stderr 的话 */
  const reports: string[] = [];
  // 组件：照服务的接法，和服务用同一份清单；底座的东西在下面建好一样交出一样
  const components = createComponentHost({
    // 索引由测试给：检索历史的不启动真的，把给的那一个照还没迁的交出去
    components: list.map((component) =>
      component === historyComponent || absent.has(component.name)
        ? { ...component, start: undefined }
        : component,
    ),
    logger,
    report: (line) => reports.push(redact(line)),
  });
  for (const name of absent) components.without(name as keyof Offers);
  const given = (name: string) => components.get(name as keyof Offers);
  components.provide('clock', { ...(clock ?? systemClock), now: avatarClock ?? nowOf });
  components.provide('paths', {
    search: ':memory:',
    requests: settings?.requestLog?.path ?? ':memory:',
  });
  components.provide('settings', settings?.current ?? noSettings);
  components.provide('redact', redact);
  components.provide('slots', slots);
  components.provide('replyActive', replyActive);
  const observed = observeStorage(storage, (change) =>
    components.bus.emit('storage:changed', change),
  );
  components.provide('storage', observed);
  components.provide('fileStore', fileStore);
  const webState = await openWebState(webDbPath, (platform) => lastSeqs(storage, platform));
  components.provide('webState', webState);
  const promptSource = prompts
    ? createPromptFiles({ ...prompts, logger })
    : testPrompts('你是测试助手');
  components.provide('prompts', promptSource);
  const gistQueue = createGistQueue();
  components.provide('gistQueue', gistQueue);
  if (titleModel) {
    components.provide('gistSettings', () => ({ model: titleModel, maxRetries: 0 }));
  } else components.without('gistSettings');
  // 推给面板的实时事件在下面建，用到时才取
  const push: Push = (event, data) => events.broadcast(event, data);
  components.provide('push', push);
  // 发送文件：投递方照服务的接法登记网页会话的；请求器在工具执行时才取
  const deliveries = createDeliveries();
  deliveries.register('web', createWebDeliverer({ fileStore }));
  components.provide('deliveries', deliveries);
  const requester = sendFiles?.requester ?? plugins?.requester;
  if (requester) components.provide('requester', requester);
  else components.without('requester');

  // 检索、读取历史消息：照服务的接法，一次回复调用了几次记在这一份里
  const index = history?.index;
  const historyGiven = index && {
    index,
    tools: { storage, index, calls: createHistoryCalls(replyActive) },
  };
  if (list.includes(historyComponent)) {
    if (historyGiven) components.provide('history', historyGiven);
    else components.without('history');
  }
  if (index) {
    components.bus.on('storage:changed', index.onChange);
    components.bus.on('settings:changed', ({ names }) => {
      if (names.some((name) => name.startsWith('LUOLI_EMBEDDING_'))) index.vectors.configChanged();
    });
  }

  // 模型：照服务的接法，每次请求时看请求记录那一层在不在
  const endpoint = settings?.endpoint;
  const recordedFetch = endpoint && modelFetchOf(slots, endpoint);
  const models =
    recordedFetch &&
    modelCache((options: ModelOptions): Model => createModel({ ...options, fetch: recordedFetch }));
  // 通过 Files API 发送图片：照服务的接法，开关开着时上传到同一个假的模型服务
  const uploadsOf =
    recordedFetch &&
    fileUploadsCache((options) =>
      createFileUploads({ ...options, storage: observed, fetch: recordedFetch, logger }),
    );
  // 用哪几家模型来源、失败了的暂停：照服务的接法，暂停的时间照 clock
  const sourcePauses =
    settings &&
    createSourcePauses({
      settings: settings.current,
      onChange: () =>
        push('model-sources', modelSourcesStatus(settings.current.modelSources(), sourcePauses)),
      logger,
      ...(clock ? { clock } : {}),
    });
  const sourcesFor =
    settings &&
    createSourceLists({
      settings: settings.current,
      modelOf: models ?? (() => model!),
      uploadsOf,
      pauses: sourcePauses,
    });
  // 图片描述：没给 captions 时当作开关关着
  const captionSettings: () => CaptionSettings =
    captions && settings
      ? captionSource(settings.current, sourcesFor!)
      : () => ({ enabled: captions, model: model!, maxRetries });
  components.provide('captionSettings', captionSettings);
  // 合并往事：模型取设置（给了 settings.endpoint 时）或 model。没给模型时合并以失败结束
  const mergeSettings: () => MemoryMergeSettings =
    settings && withModel
      ? mergeSource(settings.current, sourcesFor!)
      : () => {
          if (!model) throw new Error('测试没有给模型');
          return {
            model,
            maxRetries,
            timeouts: { firstChunkMs: 60_000, chunkMs: 30_000, toolMs: 60_000 },
          };
        };
  components.provide('mergeSettings', mergeSettings);

  // 插件的服务层：照服务的接法，插件的服务由工具箱装
  let credentialSecrets: CredentialSecrets | undefined;
  if (plugins) {
    if (!settings) throw new Error('给了 plugins 时要同时给 settings');
    credentialSecrets = createCredentialSecrets((value) => secretSet.add(value));
    trackCredentials(settings.current, credentialSecrets);
    monitors = {
      layer: createServiceLayer({
        feeds: requestCounts,
        requester: plugins.requester,
        logger,
        secrets: credentialSecrets.list,
        ...(plugins.now ? { now: plugins.now } : {}),
      }),
      feeds: plugins.feeds,
    };
  }
  let sessions: Sessions | undefined;

  // 以下各块和 main.ts 的同名、同先后，照它的写法接上；测试给的库由测试自己关

  // ─── 监听的库 ───
  if (monitors) {
    const { defer } = components.toolsFor('feeds');
    defer(slots.requestCounts.register(monitors.feeds));
    components.provide('feeds', monitors.feeds);
  }

  // ─── 任务 ───
  if (!absent.has('tasks')) {
    const { bus, quiesce, defer } = components.toolsFor('tasks');
    const service = createTaskService({
      storage: observed,
      open: (conversationId) => sessions!.open(conversationId),
      onEvent: (task, event) => bus.emit('task:event', { task, event }),
      logger,
      clock,
      ...(monitors
        ? {
            monitors: {
              ...monitors,
              notify: ({ id, conversationId }) =>
                bus.emit('task:changed', { conversationId, taskId: id }),
              ...(settings
                ? {
                    dispatching: canDispatch(
                      settings.current,
                      () => components.get('workers') !== undefined,
                    ),
                  }
                : {}),
            },
          }
        : {}),
    });
    components.provide('tasks', service);
    defer(slots.views.monitors.register(service));
    defer(slots.entrances.connect(service));
    defer(slots.timeZoneChanged.register(service.timeZoneChanged));
    bus.on('services:changed', ({ recheck }) => service.servicesChanged(recheck));
    quiesce(() => service.stop());
  }

  // ─── 记忆 ───
  {
    const { quiesce, defer } = components.toolsFor('memories');
    const service = createMemoryService({
      storage: observed,
      logger,
      now: nowOf,
      active: replyActive,
      owner,
      groups: () => settings?.current.values().LUOLI_TELEGRAM_CHATS ?? [],
    });
    const merging = createMemoryMerging({
      storage: observed,
      service,
      prompts: promptSource,
      settings: mergeSettings,
      fileStore,
      logger,
      notify: mergeNotifier(push),
      now: nowOf,
      enabled: () => settings?.current.values().LUOLI_MEMORY ?? true,
    });
    components.provide('memories', { ...service, merging });
    defer(slots.relatedMemories.register(() => service.shared.fromGroups()));
    if (settings) {
      await followMemoryOwner({ settings: settings.current, shared: service.shared, logger });
    }
    quiesce(() => merging.close());
  }

  // ─── 底座：工具箱 ───
  components.bus.on('task:event', ({ task, event }) => extensions?.()?.eventWritten(task, event));
  // 插件：照服务的接法由工具箱装
  let toolbox: ToolBox | undefined;
  let toolExtras: PluginToolExtras | undefined;
  if (plugins) {
    const { layer } = monitors!;
    plugins.prepared.bind({ layer, given });
    toolExtras = createPluginToolExtras({
      plugins: plugins.prepared.list,
      settings: settings!.current,
      feeds: requestCounts,
      ...(plugins.now ? { now: plugins.now } : {}),
    });
    const built = createToolBox({
      plugins: plugins.prepared.list,
      catalog: plugins.prepared.catalog,
      settings: settings!.current,
      extras: toolExtras,
      env: plugins.env,
      layer,
      secrets: credentialSecrets!,
      logger,
      report: (line) => reports.push(line),
      counts: slots.requestCounts.current,
      canSendTo: (platform) => canSendTo(deliveries, platform),
    });
    if (!built.ok) throw new Error(built.error);
    toolbox = built.toolbox;
    settings!.current.addCheck(toolbox.check);
  }
  // 照服务的装配：服务层里有服务时才能建、试跑监听任务
  const serving = monitors && monitors.layer.services.length > 0 ? monitors.layer : undefined;
  const tasksOf = () => components.get('tasks')!;
  const serviceTools = [
    ...(taskTools
      ? [
          ...createTaskTools(tasksOf, serving ? { monitors: { services: serving.services } } : {}),
          ...(serving
            ? [
                createTryMonitorTool({
                  layer: serving,
                  checkConversation: (id) => tasksOf().allows(id),
                }),
                createReadFeedTool({ tasks: tasksOf }),
              ]
            : []),
        ]
      : []),
    ...(memoryTools ? createMemoryTools(() => components.get('memories')!) : []),
    ...(historyGiven ? createHistoryTools(() => historyGiven.tools) : []),
    ...(sendFiles ? createSendFileTools(() => components.get('sendFiles')!) : []),
    ...(originalImages
      ? [createOriginalImageTool(() => components.get('captions')!.originals)]
      : []),
  ];
  const installed = toolbox
    ? toolbox.catalog.tools
    : serviceTools.length > 0
      ? [...tools, ...installTools(serviceTools, {}).tools]
      : tools;
  const summarize = toolSummaries(installed);
  /** 工具目录：没给 plugins 时照没有插件的，用到时才定 */
  let withoutPlugins: ToolCatalog | undefined;
  const toolCatalog = () => toolbox?.catalog ?? (withoutPlugins ??= catalogOf([], { given }));

  // ─── 位置 ───
  {
    const { bus, defer } = components.toolsFor('location');
    const service = createLocationService({
      db: locationDb,
      notify: () => push('location', {}),
      askPhone: (id) => events.askLocation({ id }),
      city: monitors ? qweatherCity(monitors.layer) : () => undefined,
      address,
      owner,
      toolEnabled: (tool) => toolbox?.toolEnabled(tool) ?? true,
      storage,
      logger,
      clock,
    });
    defer(() => service.stop());
    components.provide('location', service);
    defer(
      slots.replyTail.location.register({
        tail: ({ place }, tools) => place && service.tail(place, tools),
        estimate: ({ place }, tools) => place && service.estimate(place, tools),
      }),
    );
    bus.on('reply:end', ({ conversationId }) => service.replyEnded(conversationId));
  }

  // ─── 请求记录 ───
  /** 给测试用：组件自己不把它交给别的组件 */
  let requestLogging: RequestLogging | undefined;
  if (settings?.requestLog) {
    const { defer } = components.toolsFor('requests');
    const values = settings.current.values();
    const logging = openRequestLogging({
      path: settings.requestLog.path,
      state: { enabled: values.LUOLI_REQUEST_LOG, retentionDays: values.LUOLI_REQUEST_LOG_DAYS },
      fileStore,
      logger,
      secrets: secretSet,
      fetch: settings.endpoint,
    });
    requestLogging = logging;
    defer(() => logging.close());
    defer(followRequestLog(settings.current, logging));
    defer(slots.modelFetch.register(logging.fetch));
    components.provide('requests', undefined);
  }

  // ─── 发送文件 ───
  components.provide('sendFiles', {
    get requester() {
      if (!requester) throw new Error('测试没有给 sendFiles');
      return requester;
    },
    deliveries,
    platformOf: async (conversationId) =>
      (await storage.overview(conversationId, { textChars: 0 }))?.platform,
    get saved() {
      return slots.savedFiles.current();
    },
  });

  // ─── 底座：网页面板的数据、会话管理、网页对话 ───
  const zone = typeof timeZone === 'string' ? () => timeZone : timeZone;
  const views = createViews({
    storage,
    fileStore,
    webState,
    timeZone: zone,
    now,
    summarize,
    slots,
    redact,
  });
  // events 的 hello 要用 live，live 推事件要用 events：互相在用到时才取
  const lastReply = await storage.lastReply();
  const events = createEvents({
    hello: () => ({
      ...statusOf(),
      live: live.snapshot(),
      workers: slots.views.workers.current()?.running() ?? [],
    }),
    logger,
    heartbeat,
    backlogLimit,
  });
  const live = createLive({
    broadcast: (event) => push('live', event),
    logger,
    lastReply,
    delayMs,
    summarize,
    redact,
    titleOf: (task) => slots.views.gists.current()?.titleOf(task),
  });
  // 网页会话的发言人：给了设置时取它当时的值
  const webAuthor = settings ? () => settings.current.values().LUOLI_WEB_NAME : () => author;
  // 启动了 Telegram 时的唤醒词：给了设置时取它当时的值
  const wakeWords = settings
    ? () => settings.current.values().LUOLI_WAKE_WORDS
    : () => telegram?.wakeWords ?? [];
  const service = createStatus({
    startedAt: new Date('2026-11-08T00:00:00.000Z'),
    name: settings ? () => settings.current.values().LUOLI_NAME : () => '洛璃',
    webAuthor,
    telegram: telegram && { wakeWords },
    lastReply: () => live.lastReply,
  });
  const statusOf = status ?? service.status;
  const relay = relayChanges({ views, events, bus: components.bus, logger });
  // worker 和会话用同一个设置来源、提示词，都没给模型时没有
  let workerSettings: ReturnType<typeof workerSource> | undefined;
  let chats: Chats | undefined;
  if (withModel) {
    const singleSource = settings
      ? conversationSource(
          settings.current,
          sourcesFor!,
          toolbox
            ? toolbox.forReply
            : (conversation) => ({
                tools: installed,
                disabled: toolCatalog().withheld(settings.current.values(), conversation),
              }),
        )
      : fixedSettings({ model: model!, maxRetries });
    const conversationSettings: typeof singleSource = sources
      ? (conversation) => ({ ...singleSource(conversation), sources })
      : singleSource;
    workerSettings =
      settings && !sources ? workerSource(singleSource, sourcesFor!) : conversationSettings;
    sessions = createSessions({
      settings: conversationSettings,
      prompts: promptSource,
      tools: installed,
      storage: observed,
      fileStore,
      logger,
      // 回复的排版说明照服务的接法按平台给（ADR-0020）；没给设置时富文本当作开着（设置的默认值）
      replyFormat: settings
        ? replyFormats(settings.current)
        : (platform: string) => replyFormatOf(platform, true),
      ...(extensions
        ? {
            plugins: {
              beforeReply: async (request) => (await extensions()?.beforeReply(request)) ?? {},
              messageAdded: (conversationId, message) =>
                extensions()?.messageAdded(conversationId, message),
              conversationOpened: (conversationId) =>
                extensions()?.conversationOpened(conversationId),
            } satisfies SessionPlugins,
          }
        : {}),
      slots,
      bus: components.bus,
    });
    sessions.onReply(live.listener);
    if (extensions) sessions.onReply((reply) => extensions()?.replyListener(reply));
    chats = createChats({
      sessions,
      storage: observed,
      fileStore,
      webState,
      live,
      webAuthor,
      logger,
      notify: relay.onChange,
      summarize,
      redact,
    });
    const webChats = chats;
    slots.entrances.register('web', {
      deliver: (due) => webChats.due(due),
      accepts: () => true,
    });
  }

  // ─── 联系人名单 ───
  {
    const { defer } = components.toolsFor('contacts');
    const service = createContacts({
      store: webState.contacts,
      avatars: () => components.get('avatars'),
      logger,
      // 时钟同头像
      ...(avatarClock ? { now: avatarClock } : {}),
    });
    components.provide('contacts', service);
    defer(slots.views.contacts.register(service));
  }

  // ─── 图片描述 ───
  /** 给测试用：组件自己不把它们交给别的组件 */
  let captioner: Captioner | undefined;
  let backfillAll: (() => Promise<void>) | undefined;
  {
    const { bus, drain, defer } = components.toolsFor('captions');
    if (captions && withModel) {
      const queue = createCaptioner({
        storage: observed,
        fileStore,
        prompts: promptSource,
        settings: captionSettings,
        logger,
        onSettled: (url) => bus.emit('image:settled', { url }),
      });
      captioner = queue;
      drain(() => queue.close());
      defer(slots.captionQueue.register(queue));
      const backfill = (reason: 'startup' | 'switch') =>
        backfillCaptions({ storage: observed, captioner: queue, logger, reason });
      backfillAll = () => backfill('startup');
      if (settings) defer(followCaptionSwitch(settings.current, () => backfill('switch')));
    }
    components.provide('captions', {
      originals: { storage, fileStore, viewed: createViewedImages(replyActive) },
    });
  }

  // ─── worker、标题摘要 ───
  if (sessions && workerSettings) {
    const worker = components.toolsFor('workers');
    let gists: Gists | undefined;
    if (gistModel) {
      const { bus, drain, defer } = components.toolsFor('gists');
      const service = createGists({
        store: webState.gists,
        storage: observed,
        workersDb,
        prompts: promptSource,
        settings: () => ({ model: gistModel, maxRetries: 0 }),
        queue: gistQueue,
        logger,
        taskTitled: (task) => bus.emit('task:changed', task),
        previewChanged: (conversationId) => bus.emit('conversation:changed', { conversationId }),
        workerChanged: (ref) => workers.panel.titled(ref),
        clock,
      });
      gists = service;
      components.provide('gists', service);
      defer(slots.views.gists.register(service));
      bus.on('storage:changed', (change) => {
        if (change.type === 'task') service.taskChanged(change.taskId);
      });
      drain(() => service.close());
    }
    const savedFiles = createSavedFiles({
      dir: workerFilesDir,
      db: workersDb,
      logger,
      ...(clock ? { now: () => clock.now() } : {}),
    });
    worker.defer(slots.savedFiles.register(savedFiles));
    const workers = createWorkers({
      storage: observed,
      db: workersDb,
      tasks: tasksOf,
      prompts: promptSource,
      settings: workerSettings,
      fileStore,
      captions: captionQueueOf(slots),
      saved: savedFiles,
      sendFiles: () => components.get('sendFiles')!,
      toolCatalog,
      redact,
      summarize,
      broadcast: (row) => push('worker', row),
      gists,
      logger,
      clock,
    });
    components.provide('workers', workers);
    worker.defer(
      slots.replyTail.workers.register({
        tail: ({ conversationId }, tools) => workers.session.tail(conversationId, tools),
      }),
    );
    worker.defer(slots.replyUsage.register(workers.session.usage));
    worker.defer(slots.replyActive.register(workers.active));
    worker.defer(slots.views.workers.register(workers.panel));
    worker.defer(sessions.onReply(workers.replyListener));
    if (settings) {
      worker.defer(settings.current.subscribe(() => void workers.settingsChanged()));
    }
    worker.quiesce(() => workers.close());
    worker.drain(async (sessionsClosed) => {
      await sessionsClosed;
      await workers.settled();
    });
  }

  // 时区（ADR-0034）：给了设置时照服务的接法，此刻进程的时区记作系统时区，照设置设一次；改了以后周期任务重算下次
  // 触发（有任务服务时），再推一次今天的汇总和任务
  const timeZoneControl = settings ? createTimeZoneControl() : undefined;
  if (settings && timeZoneControl) {
    timeZoneControl.apply(settings.current.values().LUOLI_TIMEZONE);
    followTimeZone({
      settings: settings.current,
      control: timeZoneControl,
      logger,
      changed: () => {
        const recalculated = slots.timeZoneChanged.current()?.() ?? Promise.resolve();
        void recalculated.then(() => relay.timeZoneChanged());
      },
    });
  }
  // 核心服务正在退出（PATCH /api/settings 回 503）：测试里用 closing() 拨
  let leaving = false;
  // 白名单里 id 的名称：照服务的接法从（没包过的）存储里读
  const names = () => telegramNames(storage, logger);
  // 工具、服务此刻的情况：给了 plugins 时照工具箱现算，没给时是 settings 里给的（默认空的）
  const toolRows = (): SettingsTool[] =>
    toolbox
      ? describeTools({
          catalog: toolbox.catalog,
          installed: toolbox.installed(),
          skipped: toolbox.skippedTools(),
          enabled: toolbox.toolEnabled,
        })
      : [...(settings?.tools ?? [])];
  const serviceRows = (): SettingsService[] =>
    toolbox && monitors
      ? describeServices({
          plugins: plugins!.prepared.list,
          installed: monitors.layer.services,
          credentials: toolbox.credentials,
          limits: toolbox.limits,
          enabled: toolbox.enabled,
          requestsToday: (name) => monitors!.layer.requestsToday(name),
        })
      : [...(settings?.services ?? [])];
  if (settings && toolbox) {
    // 照服务的接法：改了插件的项，工具箱重新算，监听的引擎把刚装上的服务的来源马上查一次
    const box = toolbox;
    settings.current.subscribe(({ changed, restored }) => {
      const keys = [...changed, ...restored];
      const touched = keys.map((key) => settings.current.catalog.pluginOf(key));
      if (!touched.some((definition) => definition && definition.owner.role !== 'tool')) return;
      const { installed: added, recheck } = box.refresh(keys);
      if (added.length > 0 || recheck.length > 0) {
        components.bus.emit('services:changed', { recheck });
      }
    });
  }
  // 照服务的接法：设置改了，经总线通知组件
  settings?.current.subscribe(({ changed, restored }) =>
    components.bus.emit('settings:changed', { names: [...changed, ...restored] }),
  );
  if (settings) {
    announceSettings({
      settings: settings.current,
      events,
      status: statusOf,
      names,
      telegram: telegram !== undefined,
      ...(toolbox ? { tools: toolRows, services: serviceRows } : {}),
      ...(settings.statuses ? { statuses: settings.statuses } : {}),
      ...(settings.plugins ? { plugins: settings.plugins } : {}),
      ...(settings.installing ? { installing: settings.installing } : {}),
      sourcePauses,
      logger,
    });
  }
  // 登录（ADR-0034）：照服务的接法，CLI 令牌是现生成的
  const cliToken = newToken();
  const auth = createAuth({
    store: webState.auth,
    cliToken,
    logger,
    // 通行密钥的选项里的站点名称：有设置时照服务的接法取 LUOLI_NAME
    assistantName: () => settings?.current.values().LUOLI_NAME ?? testAssistantName,
    // 通行密钥的账号名：网页会话的发言人名称，同网页会话
    webName: webAuthor,
    ...(authOptions.now ? { now: authOptions.now } : {}),
    ...(authOptions.recheckMs !== undefined ? { recheckMs: authOptions.recheckMs } : {}),
    ...(authOptions.notify ? { notify: authOptions.notify } : {}),
  });
  const app = createApp({
    port: testPort,
    ...(authOptions.publicUrl ? { publicUrl: authOptions.publicUrl } : {}),
    auth,
    dist,
    events,
    views,
    status: statusOf,
    logger,
    chats,
    fileStore,
    settings: settings && {
      read: () =>
        settingsResponse({
          settings: settings.current,
          startup: settings.startup ?? [],
          tools: toolRows,
          toolGroups: toolbox?.catalog.groupsNow() ?? [],
          services: serviceRows,
          names,
          ...(toolbox && toolExtras
            ? {
                usage: () =>
                  toolUsage({
                    storage,
                    since: startOfDay(
                      (plugins?.now ?? now ?? (() => new Date()))(),
                      zone(),
                    ).since.toISOString(),
                    tools: toolbox!.catalog.entries.map(({ name }) => name),
                    quotaRow: toolExtras!.quotaRow,
                    logger,
                  }),
                descriptions: async () =>
                  toolDescriptions({
                    reply: toolbox!.forReply({ platform: 'web' }),
                    installed: toolbox!.installed(),
                    catalog: toolbox!.catalog,
                    ...((await components.get('memories')!.shared.state()).joined
                      ? { shared: toolbox!.catalog.sharedMemoryTools }
                      : {}),
                  }),
                monitorTasks: () => monitorTaskCounts(storage, logger),
              }
            : {}),
          ...(settings.statuses ? { statuses: settings.statuses } : {}),
          ...(settings.plugins ? { plugins: settings.plugins } : {}),
          systemTimeZone: timeZoneControl!.system,
          sourcePauses,
        }),
      names,
      ...(settings.statuses ? { statuses: settings.statuses } : {}),
      current: settings.current,
      ...(settings.plugins ? { plugins: settings.plugins } : {}),
      // 测试连接不经请求记录
      test: createConnectionTest({
        secrets: secretSet,
        createModel: (options) => {
          if (!endpoint) throw new Error('测试里没有给假的模型服务（settings.endpoint）');
          return createModel({ ...options, fetch: endpoint });
        },
      }),
      // 获取模型列表用真的 fetch：假的模型服务只认聊天接口
      listModels: createModelList({ secrets: secretSet }),
      sourcePauses,
      // 检索历史消息：照服务的接法，索引的状态、向量服务的测试连接（假的向量服务是本地的 HTTP 服务，用全局的 fetch）
      history: {
        status: () => {
          const now = components.get('history')?.index.vectors.status();
          return now ? { available: true, ...now } : { available: false };
        },
        test: createEmbeddingTest({
          secrets: secretSet,
          embed: createEmbed(),
          describe: describeFailure,
        }),
        tested: () => components.get('history')?.index.vectors.retryNow(),
      },
      // 测试凭据（ADR-0023）：给了 plugins 时照服务的接法装上
      ...(plugins && toolbox && monitors && credentialSecrets
        ? {
            probe: createProbe({
              plugins: plugins.prepared.list,
              tools: toolbox.catalog.entries.map(({ name }) => name),
              settings: settings.current,
              env: plugins.env,
              layer: monitors.layer,
              secrets: credentialSecrets,
              logger,
              ...(toolExtras ? { extras: toolExtras } : {}),
              ...(settings.probeTimeoutMs !== undefined
                ? { timeoutMs: settings.probeTimeoutMs }
                : {}),
            }),
          }
        : {}),
      closing: () => leaving,
    },
    prompts: prompts && {
      store: createPromptStore(prompts),
      notify: (item) => events.broadcast('prompts', item),
      closing: () => leaving,
    },
    ...(logs ? { logs } : {}),
    ...(commands
      ? {
          commands: {
            commands,
            closing: () => leaving,
            platformOf: async (conversationId: string) =>
              (await storage.overview(conversationId, { textChars: 0 }))?.platform,
          },
        }
      : {}),
    components: {
      list,
      given,
      settings: settings?.current ?? noSettings,
      closing: () => leaving,
    },
    chatHeartbeat: heartbeat,
  });
  // 照服务的接法，组件启动好了再收请求
  await components.settled();
  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: { host: testHost, authorization: `Bearer ${cliToken}`, ...init.headers },
    });
  const bare = (path: string, init: RequestInit = {}, env?: unknown) =>
    app.request(path, { ...init, headers: { host: testHost, ...init.headers } }, env);
  return {
    app,
    events,
    views,
    relay,
    storage,
    observed,
    fileStore,
    webState,
    live,
    status: service,
    sessions,
    chats,
    tasks: components.get('tasks'),
    /** 记忆的服务（经包过的存储） */
    memories: components.get('memories')!,
    /** 合并往事（面板手动合并的接口用的那一个；测试结束时不用关） */
    merging: components.get('memories')!.merging,
    /** 组件的宿主：停组件、看谁没启动 */
    components,
    /** 头像的服务（Telegram 前端经 startTelegramFrontend 的 avatars 接上）；头像启动失败的测试里没有 */
    avatars: components.get('avatars')!,
    /** 白名单外的人和群（Telegram 前端经 startTelegramFrontend 的 contacts 接上） */
    contacts: components.get('contacts')!,
    /** 发送文件的投递方（登记了网页会话的；测试可以再登记别的平台的） */
    deliveries,
    /** 给了 plugins 时的工具箱和服务层 */
    toolbox,
    layer: monitors?.layer,
    /** 工具箱（给了 plugins 时）、组件启动时打到 stderr 的话 */
    reports,
    entries,
    /** 发一个请求：带上本机的 Host 和这次的 CLI 令牌 */
    request,
    /** 发一个请求：只带本机的 Host，不带凭证（测登录）；env 给 app.request 的第三个参数（模拟对端的地址） */
    bare,
    /** 这次的 CLI 令牌 */
    cliToken,
    /** 登录的那一套 */
    auth,
    /** 要抹掉的秘密（和服务里一样只有一份） */
    secrets: secretSet,
    /** 给了 settings.requestLog 时的请求记录（测试结束时关掉） */
    requestLogging,
    /** 给了 settings 时，各用途此刻排好的几家模型来源 */
    sourcesFor,
    /** 给了 captions 时的描述的队列（测试结束时关掉） */
    captioner,
    /** 做 worker 的那一层（有会话管理时）；start 由测试调 */
    workers: components.get('workers'),
    /** 给了 gists 时的那一层；start 由测试调，测试结束时关掉 */
    gists: components.get('gists'),
    /** 位置的那一层；start 由测试调 */
    location: components.get('location')!,
    /** 给了 captions 时：照启动时的做法补写全部会话当前段里缺描述的图 */
    backfillCaptions: backfillAll,
    /** 当作核心服务开始退出了（设置的修改、提示词的保存、记忆和位置的写入回 503） */
    closing: () => {
      leaving = true;
    },
  };
}

/** testPlugins 的结果：插件的声明、全部可能出现的工具、设置要并进去的插件的项（含工具的开关）、接上服务的口子 */
export type TestPlugins = {
  list: readonly PluginDeclaration[];
  catalog: ToolCatalog;
  /** 插件的项加每个工具的开关（parseServerConfig 的 pluginSettings） */
  settings: PluginSettingDefinition[];
  /** testService 建好服务层、组件以后接上（catalog 里的工具执行时才取它们） */
  bind(parts: { layer: ServiceLayer; given: (component: string) => unknown }): void;
};

/** 检索历史消息的组件 */
const historyComponent = componentList.find(({ name }) => name === 'history')!;

/** 测试没有给设置时交给组件、接口的：记忆的总开关开着，没有 owner 和白名单，别的都没有值 */
const noSettings: Pick<Settings, 'values' | 'addEffect'> = {
  values: () => ({ LUOLI_MEMORY: true, LUOLI_TELEGRAM_CHATS: [] }) as unknown as SettingValues,
  addEffect: () => () => {},
};

/** 照服务的接法定下全部可能出现的工具；声明有误、工具有误时抛错 */
function catalogOf(
  plugins: readonly PluginDeclaration[],
  parts: {
    layer?: () => ServiceLayer;
    given: (component: string) => unknown;
    monitorDoc?: MonitorDoc;
  },
): ToolCatalog {
  const built = createToolCatalog({
    plugins,
    components: componentList,
    layer: () => {
      throw new Error('测试没有给服务层');
    },
    ...parts,
  });
  if (!built.ok) throw new Error(built.error);
  return built.catalog;
}

/**
 * 照服务的接法先查插件的声明、定下全部可能出现的工具（ADR-0023）：设置照返回的 settings 合并（每个工具的开关
 * 在里面），再把结果交给 testService 的 plugins。声明有误、工具有误时抛错
 */
export function testPlugins(
  list: readonly PluginDeclaration[],
  { monitorDoc }: { monitorDoc?: MonitorDoc } = {},
): TestPlugins {
  const checked = checkPlugins(list);
  if (!checked.ok) throw new Error(checked.error);
  let parts: Parameters<TestPlugins['bind']>[0] | undefined;
  const bound = () => {
    if (!parts) throw new Error('插件还没有接上服务（testService 的 plugins）');
    return parts;
  };
  const catalog = catalogOf(list, {
    layer: () => bound().layer,
    given: (name) => parts?.given(name),
    ...(monitorDoc ? { monitorDoc } : {}),
  });
  return {
    list,
    catalog,
    settings: [...checked.settings, ...toolSwitchDefinitions(catalog.switches)],
    bind: (next) => {
      parts = next;
    },
  };
}

/**
 * 假时钟：now 只在 advance 时往前走；setTimeout 排的到时候（按到点的先后）在 advance 里执行。
 * 别的计时器（模型的流、「此刻」的合并）照常用真的
 */
export function fakeClock(start: Date | string) {
  let now = new Date(start).getTime();
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => new Date(now),
    setTimeout(run: () => void, ms: number): unknown {
      const id = nextId++;
      timers.set(id, { at: now + Math.max(0, ms), run });
      return id;
    },
    clearTimeout(handle: unknown): void {
      timers.delete(handle as number);
    },
    /** 往前走 ms 毫秒，途中到时候的计时器依次执行 */
    advance(ms: number): void {
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target);
        if (due.length === 0) break;
        const [id, timer] = due.reduce((a, b) => (b[1].at < a[1].at ? b : a));
        timers.delete(id);
        now = Math.max(now, timer.at);
        timer.run();
      }
      now = target;
    },
    /** 排着的计时器还要等多久（毫秒），按先后 */
    pending(): number[] {
      return [...timers.values()].map((timer) => timer.at - now).sort((a, b) => a - b);
    },
  };
}

// ─── 测试用的图片字节：只有文件头（宽高读得出），不是能解码的图 ─────────────

/** PNG：文件头加 IHDR（宽高），末尾的 tag 让内容各不相同 */
export function pngBytes(width: number, height: number, tag = ''): Uint8Array {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
  bytes.push(...[...'IHDR'].map((c) => c.charCodeAt(0)));
  for (const value of [width, height]) {
    bytes.push((value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
  }
  bytes.push(8, 6, 0, 0, 0, ...new TextEncoder().encode(tag));
  return Uint8Array.from(bytes);
}

/** JPEG 与 WebP：只有文件头 */
export function jpegBytes(tag = ''): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode(tag)]);
}
export function webpBytes(tag = ''): Uint8Array {
  const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
  return Uint8Array.from([
    ...ascii('RIFF'),
    0,
    0,
    0,
    0,
    ...ascii('WEBP'),
    ...new TextEncoder().encode(tag),
  ]);
}

/** GIF：frames 帧（每帧一个图像块，前面带一个图形控制扩展块），宽高 width × height */
export function gifBytes(frames: number, width = 4, height = 3): Uint8Array {
  const word = (value: number) => [value & 255, (value >>> 8) & 255];
  const bytes = [...[...'GIF89a'].map((c) => c.charCodeAt(0)), ...word(width), ...word(height)];
  // 没有全局颜色表
  bytes.push(0x00, 0, 0);
  for (let i = 0; i < frames; i++) {
    bytes.push(0x21, 0xf9, 0x04, 0x00, 10, 0, 0, 0x00);
    bytes.push(0x2c, ...word(0), ...word(0), ...word(width), ...word(height), 0x00);
    bytes.push(0x02, 0x02, 0x4c, 0x01, 0x00);
  }
  bytes.push(0x3b);
  return Uint8Array.from(bytes);
}

// ─── 各测试文件共用的小工具：等待、开关、读流 ──────────────────────────────

/** 等 ms 毫秒 */
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 等 check 成立（可以是 async 的）：每 5 毫秒看一次，最多等 timeoutMs 毫秒（默认 3 秒），到时还不成立就抛错；
 * check 抛错时马上停。就是 vi.waitUntil，换了默认的时限和间隔（它的默认是 1 秒、50 毫秒）
 */
export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
): Promise<void> {
  await vi.waitUntil(check, { timeout: timeoutMs, interval: 5 });
}

/** 一个开关：open() 之前 promise 一直不落定 */
export function gate(): { promise: Promise<void>; open: () => void } {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** 读完一个流（如一次回复），段按顺序 */
export async function readAll<T>(stream: ReadableStream<T>): Promise<T[]> {
  const chunks: T[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

// ─── 假模型：照脚本一段段输出 ──────────────────────────────────────────────

type StreamResult = Awaited<ReturnType<MockLanguageModelV4['doStream']>>;
/** 模型流里的一段 */
export type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
/** 脚本里的一段：流里的一段；pause 停这么久（毫秒）再接着；gate 等它放行（请求被中止时随之失败） */
export type ScriptItem = StreamPart | { pause: number } | { gate: Promise<void> };

/** 每次请求的用量：输入 10、输出 2 个 token，没有缓存、没有思考 */
const scriptUsage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};

/** 一次请求的最后一段：结束的原因和用量 */
export function finish(
  reason: 'stop' | 'tool-calls' = 'stop',
  usage: Extract<StreamPart, { type: 'finish' }>['usage'] = scriptUsage,
): StreamPart {
  return { type: 'finish', finishReason: { unified: reason, raw: undefined }, usage };
}

/** 一段文字：deltas 依次流出；pause 给了时每一小段之前先停这么久（毫秒） */
export function text(id: string, deltas: readonly string[], pause = 0): ScriptItem[] {
  return [
    { type: 'text-start', id },
    ...deltas.flatMap((delta): ScriptItem[] => [
      ...(pause ? [{ pause }] : []),
      { type: 'text-delta', id, delta },
    ]),
    { type: 'text-end', id },
  ];
}

/** 一段思考，写法同 text */
export function reasoning(id: string, deltas: readonly string[], pause = 0): ScriptItem[] {
  return [
    { type: 'reasoning-start', id },
    ...deltas.flatMap((delta): ScriptItem[] => [
      ...(pause ? [{ pause }] : []),
      { type: 'reasoning-delta', id, delta },
    ]),
    { type: 'reasoning-end', id },
  ];
}

/** 一次工具调用：与 openai-compatible 一样先流式给出参数，再给完整的调用 */
export function toolCall(toolName: string, input: unknown, id: string): ScriptItem[] {
  const json = JSON.stringify(input);
  return [
    { type: 'tool-input-start', id, toolName },
    { type: 'tool-input-delta', id, delta: json },
    { type: 'tool-input-end', id },
    { type: 'tool-call', toolCallId: id, toolName, input: json },
  ];
}

/** 一次请求的完整回答：一段文字（id 是 t）加结尾 */
export function answer(...deltas: string[]): ScriptItem[] {
  return [...text('t', deltas), finish()];
}

/**
 * 照脚本依次回应每次请求（回复、摘要等都算）：段的数组按顺序输出，读一段才给一段；Error 时这次请求失败。
 * 脚本用完了还有请求时抛错
 */
export function scripted(...steps: Array<ScriptItem[] | Error>): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => {
      const step = steps[index++];
      if (step === undefined) throw new Error('mock 模型没有更多脚本');
      if (step instanceof Error) throw step;
      const items = [...step];
      return {
        stream: new ReadableStream<StreamPart>(
          {
            async pull(controller) {
              for (let item = items.shift(); item !== undefined; item = items.shift()) {
                if ('pause' in item) await sleep(item.pause);
                else if ('gate' in item) await opened(item.gate, abortSignal);
                else {
                  controller.enqueue(item);
                  return;
                }
              }
              controller.close();
            },
          },
          { highWaterMark: 0 },
        ),
      };
    },
  });
}

/** 等 gate 放行；请求被中止时随之失败 */
function opened(gate: Promise<void>, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    void gate.then(resolve);
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** 模拟 HTTP 错误；retry-after-ms 为 0，SDK 重试时不等。说明默认是「HTTP 状态码」 */
export function httpError(statusCode: number, message = `HTTP ${statusCode}`): APICallError {
  return new APICallError({
    message,
    url: 'http://mock.test/v1/chat/completions',
    requestBodyValues: {},
    statusCode,
    responseHeaders: { 'retry-after-ms': '0' },
    responseBody: '{}',
  });
}

/**
 * 照用户消息调工具的假模型：最后一条用户消息里写着「调用 工具名 {参数}」时调那个工具（control.gate 给了时先等它
 * 放行），工具的结果回来以后、或者没写时回答「好」
 */
export function instructedModel(): {
  model: MockLanguageModelV4;
  control: { gate?: Promise<void> };
} {
  const control: { gate?: Promise<void> } = {};
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const last = prompt.at(-1);
      const said =
        last?.role === 'user'
          ? last.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
          : '';
      const match = /调用 (\w+) (\{.*\})/.exec(said);
      if (match) await control.gate;
      const chunks: StreamPart[] = match
        ? [
            {
              type: 'tool-call',
              toolCallId: `call-${++calls}`,
              toolName: match[1]!,
              input: match[2]!,
            },
            finish('tool-calls'),
          ]
        : [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '好' },
            { type: 'text-end', id: 't' },
            finish(),
          ];
      return { stream: simulateReadableStream({ chunks }) };
    },
  });
  return { model, control };
}

// ─── 读 SSE ────────────────────────────────────────────────────────────────

/**
 * 后台一直读一个 SSE 的流：按两个换行切成一块块（一个事件的原文），依次交给 onBlock；onText 收到读到的每一段原文
 * （含心跳的注释行）。读出错（测试结束时取消）就停。返回的函数说流结束了没有
 */
export function readSse(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onBlock: (block: string) => void,
  onText?: (text: string) => void,
): () => boolean {
  const decoder = new TextDecoder();
  let buffer = '';
  let ended = false;
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const piece = decoder.decode(value, { stream: true });
        onText?.(piece);
        buffer += piece;
        for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          onBlock(block);
        }
      }
    } catch {
      // 取消（测试结束时）
    } finally {
      ended = true;
    }
  })();
  return () => ended;
}

/** 对话接口、指令的流里一块的 JSON（data: 那一行）；心跳、收尾的 [DONE] 没有 */
export function dataOf<T>(block: string): T | undefined {
  const data = block.startsWith('data: ') ? block.slice(6) : '';
  return data && data !== '[DONE]' ? (JSON.parse(data) as T) : undefined;
}

/** 面板收到的一个事件 */
export type PanelEvent = { event: string; data: unknown };

/**
 * 连上 SSE（GET /api/events）的面板：后台一直读，收到的事件按顺序记进 received，收到第一个（hello）才返回。
 * onCleanup 登记测试结束时要做的（取消读取）。of(事件名) 是那种事件的 data，照收到的先后
 */
export async function openPanel(
  request: (path: string) => Response | Promise<Response>,
  onCleanup: (cleanup: () => Promise<void>) => void,
) {
  const response = await request('/api/events');
  const reader = response.body!.getReader();
  onCleanup(() => reader.cancel().catch(() => {}));
  const received: PanelEvent[] = [];
  const ended = readSse(reader, (block) => {
    const lines = block.split('\n');
    const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
    const data = lines
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6))
      .join('\n');
    if (event) received.push({ event, data: JSON.parse(data) });
  });
  await waitUntil(() => received.length > 0);
  return {
    received,
    of: <T = unknown>(event: string): T[] =>
      received.filter((item) => item.event === event).map((item) => item.data as T),
    get ended() {
      return ended();
    },
  };
}

// ─── 设置、插件的装配 ──────────────────────────────────────────────────────

/** 合并设置要的两项必填（模型的地址、名字） */
export const requiredEnv = {
  LUOLI_BASE_URL: 'https://api.example.com/v1',
  LUOLI_MODEL: 'some-model',
};

/**
 * 照启动时的做法解析配置：设置文件是 dir 下的 settings.json（file 给了时先写进去），环境变量是 requiredEnv 加
 * 设置文件的路径再加 env，系统用户名是 systemUser。配置有误时抛错。返回解析的结果，另加设置文件的路径、整份环境变量
 */
export function testConfig({
  dir,
  env = {},
  file,
  pluginSettings = [],
  systemUser = 'alice',
}: {
  dir: string;
  env?: Env;
  file?: Record<string, unknown>;
  pluginSettings?: readonly PluginSettingDefinition[];
  systemUser?: string;
}) {
  const path = join(dir, 'settings.json');
  if (file) writeFileSync(path, JSON.stringify(file));
  const fullEnv: Env = { ...requiredEnv, LUOLI_SETTINGS_FILE: path, ...env };
  const parsed = parseServerConfig(fullEnv, {
    systemUser: () => systemUser,
    pluginSettings,
    file: readSettingsFile(path),
  });
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed, path, env: fullEnv };
}

/**
 * 插件的服务要的两样：内存里的 feeds.db、只放行本机的请求器。测试结束时由 test-server 的 closeAll 关掉
 * （用它的测试文件要 afterEach(closeAll)）
 */
export function testPluginDeps(): { feeds: FeedsDb; requester: Requester } {
  const feeds = openFeedsDb(':memory:');
  const requester = createRequester({ isBlocked: onlyLoopback });
  onClose(async () => {
    await requester.close();
    feeds.close();
  });
  return { feeds, requester };
}

/**
 * 照工具箱的拼法装配插件和工具（不经插件的宿主）：先查插件的声明，再定下全部可能出现的工具（工具目录），再合并设置
 * （requiredEnv 加 env、设置文件的内容 file；插件的项和每个工具的开关都在里面），然后建服务层（testPluginDeps），由
 * 工具箱照合并以后的设置装上服务和工具。组件都没启动，它们的工具执行时抛错（given 给了时照它）；每天的次数照
 * counts，不给时记在 feeds.db。
 * 哪一步有误时只返回错误信息、提示行与日志；不然返回此刻的工具、服务、工具箱、工具目录、设置、提示行与日志
 */
export function assembleTools(
  pluginList: readonly PluginDeclaration[],
  env: Env = {},
  {
    file,
    monitorDoc,
    given = () => undefined,
    counts,
  }: {
    file?: Record<string, unknown>;
    monitorDoc?: MonitorDoc;
    given?: (component: string) => unknown;
    counts?: () => RequestCounts | undefined;
  } = {},
) {
  const { logger, entries, lines, report } = recording();
  const checked = checkPlugins(pluginList);
  if (!checked.ok) return { error: checked.error, entries, lines };
  const { feeds, requester } = testPluginDeps();
  const secrets = createCredentialSecrets();
  const layer = createServiceLayer({ feeds, requester, logger, secrets: secrets.list });
  const builtCatalog = createToolCatalog({
    plugins: pluginList,
    layer: () => layer,
    components: componentList,
    given,
    ...(monitorDoc ? { monitorDoc } : {}),
  });
  if (!builtCatalog.ok) return { error: builtCatalog.error, entries, lines };
  const { catalog } = builtCatalog;
  const fullEnv = { ...requiredEnv, ...env };
  const parsed = parseServerConfig(fullEnv, {
    systemUser: () => 'alice',
    pluginSettings: [...checked.settings, ...toolSwitchDefinitions(catalog.switches)],
    ...(file ? { file: { ok: true, content: file } } : {}),
  });
  if (!parsed.ok) return { error: parsed.error, entries, lines };
  const built = createToolBox({
    plugins: pluginList,
    catalog,
    settings: parsed.settings,
    env: fullEnv,
    layer,
    secrets,
    logger,
    report,
    counts: counts ?? (() => feeds),
    canSendTo: () => true,
  });
  if (!built.ok) return { error: built.error, entries, lines };
  const tools = built.toolbox.installed();
  return {
    names: tools.map((t) => t.definition.name),
    tools,
    services: layer.services.map((service) => service.name),
    skipped: built.toolbox.skippedTools(),
    layer: layer.services.length > 0 ? layer : undefined,
    toolbox: built.toolbox,
    catalog,
    settings: parsed.settings,
    entries,
    lines,
  };
}
