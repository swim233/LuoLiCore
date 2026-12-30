import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  builtinPromptsDir,
  createCaptioner,
  createFileUploads,
  createModel,
  createPromptFiles,
  createSecrets,
  openFileStore,
  openSqliteStorage,
  type Logger,
  type RecentReply,
  type Storage,
} from '../core/index.js';
import { createRequester, type Requester } from '../net/index.js';
import { dataPluginsDirOf } from '../shared/config.js';
import { createLogger, logFile } from '../shared/logger.js';
import { openRequestLogging, type RequestLogging } from '../shared/request-log.js';
import { openTelegramDb, type TelegramDb } from '../telegram/telegram-db.js';
import { createApp } from './app.js';
import { newToken, writeCliToken } from './auth/cli-token.js';
import { createLoginNotifier } from './auth/notify.js';
import { createAuth } from './auth/service.js';
import { createContacts } from './contacts/service.js';
import { backfillCaptions, followCaptionSwitch } from './captions.js';
import { createChats, type Chats } from './chat.js';
import { systemClock } from './clock.js';
import { createComponentHost } from './components/host.js';
import { componentList } from './components/index.js';
import { loadServerConfig, migrateSettingsFile } from './config.js';
import { createCredentialSecrets, trackCredentials } from './credentials.js';
import { createEvents, type Events } from './events.js';
import { createGistQueue } from './gists/queue.js';
import { createGists, type Gists } from './gists/service.js';
import { hostname, listen, type Listener } from './listen.js';
import { createLive } from './live.js';
import { qweatherCity } from './location/city.js';
import { openLocationDb, type LocationDb } from './location/location-db.js';
import { createLocationService } from './location/service.js';
import { historyToolNames, locationToolNames } from './tool-names.js';
import { openFeedsDb, type FeedsDb } from './feeds-db.js';
import { createMemoryMerging, mergeNotifier, startMemoryMergeSchedule } from './memories/merge.js';
import { startBackupPruning } from './memories/prune.js';
import { createMemoryService } from './memories/service.js';
import { followMemoryOwner, joinMemoriesAtStart } from './memories/shared.js';
import { memorySharing, type ConversationPlace } from './conversation-place.js';
import { observeStorage } from './observed-storage.js';
import { createViewedImages, type OriginalImageDeps } from './original-image.js';
import { createEmbed, createEmbeddingTest, embeddingConfigOf } from './history/embedding.js';
import { openHistoryIndex, type HistoryIndex } from './history/indexer.js';
import { createHistoryCalls, markHistoryGroup, type HistoryToolDeps } from './history/tools.js';
import { isBuilt, notBuiltText, webDist } from './pages.js';
import { installPluginHooks, prepareDataPluginsDir } from './plugin-host/hooks.js';
import type { CoreAccess, TelegramAccess } from './plugin-host/core-modules.js';
import { createPluginHost } from './plugin-host/host.js';
import { listPluginDirs } from './plugin-host/modules.js';
import { createToolkit } from './plugin-host/toolkit.js';
import { watchPlugins } from './plugin-host/watch.js';
import { createPromptStore } from './prompts.js';
import { relayChanges } from './relay.js';
import { createDeliveries, createWebDeliverer } from './send-files/deliver.js';
import { createSavedFiles } from './send-files/saved-files.js';
import type { SendFilesDeps } from './send-files/tools.js';
import { createServiceLayer, type ServiceLayer } from './services/layer.js';
import { createSessions, type Sessions } from './sessions.js';
import { announceSettings } from './settings/announce.js';
import { toolSwitchDefinitions } from './settings/plugin-settings.js';
import { createConnectionTest, describeFailure } from './settings/connection.js';
import { createModelList } from './settings/model-list.js';
import { createProbe } from './settings/probe.js';
import { problemText } from './settings/definitions.js';
import { createSourceLists } from './settings/source-lists.js';
import { saveSourceNames } from './settings/source-names.js';
import { createSourcePauses } from './settings/source-pauses.js';
import { keptKeyNotices } from './settings/layout.js';
import { urlSecretsOf } from './settings/mask-url.js';
import type { DefineResult } from './settings/settings.js';
import {
  canDispatch,
  captionSource,
  conversationSource,
  fileUploadsCache,
  followRequestLog,
  mergeEnabled,
  mergeSource,
  workerSource,
  modelCache,
  replyFormats,
  replyToolsFrom,
  gistSource,
  trackModelSecrets,
  type UnavailableTools,
} from './settings/runtime.js';
import {
  describeServices,
  describeTools,
  monitorTaskCounts,
  modelSourcesStatus,
  modelSourcesView,
  settingItems,
  settingsResponse,
  toolDescriptions,
  telegramNames,
  toolUsage,
} from './settings/view.js';
import { pluginRows } from './settings/plugins-view.js';
import { createStatus } from './status.js';
import { createTaskService } from './tasks/service.js';
import { startTelegramFrontend } from './telegram.js';
import { createToolCatalog, type ToolCatalog } from './toolbox.js';
import { createTimeZoneControl, followTimeZone, serverTimeZone } from './time-zone.js';
import { startOfDay } from './today.js';
import { createViews } from './views.js';
import { lastSeqs, openWebState, type WebState } from './web-state.js';
import { createWorkers } from './worker/service.js';
import { openWorkersDb, type WorkersDb } from './worker/workers-db.js';

// 洛璃服务（ADR-0009）：一个进程里有核心的各个会话、Telegram 前端（设了 token 时）与网页服务

// 插件（ADR-0030）：cordis 的插件，从仓库的 plugins/ 按目录找，按设置里每个插件的「已安装」安装，运行中能安装、
// 卸载、按新的配置重新安装（见 plugin-host/）。核心服务自己的工具先定下来：插件的工具不能和它们重名，它们的开关
// 一开始就在设置的那张表里（读文档、调服务、试跑监听、查动态四个要等有插件注册了服务才出现）
const coreCatalog = createToolCatalog({
  plugins: [],
  layer: () => services.layer,
  tasks: () => taskService,
  memories: () => memoryService,
  sendFiles: () => sendFiles,
  images: () => originalImages,
  history: () => historyTools,
  workers: () => workers,
  location: () => location,
  checkDoc: false,
});
if (!coreCatalog.ok) {
  console.error(coreCatalog.error);
  process.exit(1);
}
const coreToolNames = coreCatalog.catalog
  .definitions({
    services: [],
    call: () => Promise.reject(new Error('不会调用')),
    check: () => {},
    readDoc: () => Promise.reject(new Error('不会调用')),
  })
  .map(({ name }) => name)
  .concat(coreCatalog.catalog.workerTools.map(({ definition }) => definition.name));

// 系统时区（ADR-0034）：启动时进程的时区，在照设置改之前记下（设置里的时区清空时恢复成它）
const timeZone = createTimeZoneControl();

// 日志要等设置合并好才建（每行带模型地址、要抹的秘密）：在那之前要记的（插件的宿主找插件时记的等）先排着，
// 建好以后补记
const earlyLogs: Array<(logger: Logger) => void> = [];

/** 仓库的 plugins/：一个插件一个目录 */
const repoPluginsDir = fileURLToPath(new URL('../../plugins/', import.meta.url));
/**
 * 数据目录的 plugins/（ADR-0030）：数据库所在目录下（LUOLI_DB 是启动项，这时就定了），一个插件一个目录。没有就建
 * （连同一份 type: module 的 package.json）；建不了时没有数据目录的插件（记日志；数据库多半也打不开，后面会报）
 */
const dataPluginsDir = resolve(dataPluginsDirOf(process.env));
const dataPluginsReady = (() => {
  try {
    prepareDataPluginsDir(dataPluginsDir);
    return true;
  } catch (error) {
    earlyLogs.push((l) => l.error({ error: (error as Error).message }, 'plugins.data_dir_failed'));
    return false;
  }
})();
// 插件引的 @luoli/plugin-api、zod、cordis 照这里的解析：和核心服务用的是同一份（见 plugin-host/hooks.ts）。数据目录
// 的插件改了文件以后带新的版本号重新导入，它引自己目录里的文件也跟着换。找插件、盯目录都用这里给的路径；路径里有
// 符号链接时，钩子照给的路径和真实路径都认
installPluginHooks({
  roots: [repoPluginsDir, dataPluginsDir],
  bare: {
    '@luoli/plugin-api': { specifier: '../plugin-api.js', parentURL: import.meta.url },
    zod: { specifier: 'zod', parentURL: import.meta.url },
    cordis: { specifier: 'cordis', parentURL: import.meta.url },
  },
});

const ready: { logger?: Logger } = {};
const pluginLogger: Logger = {
  info: (fields, msg) =>
    ready.logger ? ready.logger.info(fields, msg) : earlyLogs.push((l) => l.info(fields, msg)),
  warn: (fields, msg) =>
    ready.logger ? ready.logger.warn(fields, msg) : earlyLogs.push((l) => l.warn(fields, msg)),
  error: (fields, msg) =>
    ready.logger ? ready.logger.error(fields, msg) : earlyLogs.push((l) => l.error(fields, msg)),
};

// 挂到 ctx 上的核心服务模块（ADR-0030）底下的存储、任务、记忆比插件安装晚准备好：准备好时兑现（插件这之前调用的
// 等它）。Telegram 的连上以后才有
let coreReady!: (access: CoreAccess) => void;
const coreAccess = new Promise<CoreAccess>((resolve) => (coreReady = resolve));
const pluginTelegram: { bot?: TelegramAccess } = {};

// 插件的宿主：先找插件（导入模块、从 Config 推出插件的项，不跑 apply）。加载失败的不进表，各一行，和安装失败的
// 一起在开始收请求之前打出
const host = createPluginHost({
  dirs: listPluginDirs(repoPluginsDir),
  ...(dataPluginsReady ? { dataRoot: dataPluginsDir } : {}),
  // 数据目录的插件重新加载：排在设置的修改那一串里，换表照宿主此刻的插件和此刻的工具（见 definitionsWith）
  reloading: (task) =>
    settings.exclusive((define) =>
      task(() => {
        const { dropped, claimed } = define(definitionsWith(toolkit.catalog()));
        reportDropped(dropped);
        if (claimed.length > 0) {
          void migrateSettingsFile(settings).then((line) => console.error(line));
        }
      }),
    ),
  settings: () => settings,
  feeds: () => feeds,
  logger: pluginLogger,
  report: (line) => console.error(redact(line)),
  // 安装失败、加载失败的原因给面板之前同样抹掉（redact 在下面才建好，用到时再取）
  redact: (text) => redact(text),
  coreToolNames,
  core: coreAccess,
  telegram: () => pluginTelegram.bot,
});
const loadLines = await host.discover();

// 配置：设置（ADR-0016）由默认值、环境变量、设置文件三层合并（插件的项、工具的开关也是），启动项只来自
// 环境变量。有误时一次列全、不带任何值，退出。设置文件里插件的项在各自的块里（ADR-0030），没找到的插件的块
// 原样留着。插件的项先只有「已安装」和 Config 推出的；插件的工具的开关、服务的三项等插件安装、注册以后再并进来
const parsed = loadServerConfig(process.env, {
  pluginSettings: [
    ...host.settingDefinitions(),
    ...toolSwitchDefinitions(coreCatalog.catalog.switches),
  ],
  plugins: host.names(),
  loadFailed: host.loadFailed(),
  rollbackFailed: (error) =>
    logger.error({ error: redact((error as Error).message) }, 'settings.rollback_write_failed'),
  logger: () => logger,
});
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(1);
}
const { config, settings, startup } = parsed;
// 核心服务的时区（ADR-0034）：设置里有时，在任何用到时间的东西（任务、监听、Telegram、插件）开始之前设好
timeZone.apply(settings.values().LUOLI_TIMEZONE);
const startedAt = new Date();
// 要抹掉的秘密只记在这一处（ADR-0016）：Bot token，Bot API 地址里的凭据，加上这次运行里见过的每一把 API key 和
// 模型地址里的凭据（ADR-0034；启动时设置文件里、环境变量里的，运行中每次改成的、测试连接时送来的），只增不减。写日志之前、发给面板和 CLI 的出错文字、
// 请求记录里的错误体、测试连接的失败原因、打到终端的话都按它此刻记着的抹
const secrets = createSecrets([config.telegram?.token, ...urlSecretsOf(config.telegram?.apiUrl)]);
trackModelSecrets(settings, secrets);
// 插件的凭据（ADR-0023）同样只增不减：启动时的、运行中改成的（写设置文件之前就记）、换掉的旧值、由文件读来的
// 内容、由凭据算出的主机名。服务层交出去的文字照全部抹；够长的另记进上面那一份，日志、出错文字里也抹
const credentialSecrets = createCredentialSecrets((value) => secrets.add(value));
trackCredentials(settings, credentialSecrets);
const redact = secrets.redact;
// 日志每行带的 host 跟着当前的模型地址
const logger = createLogger({
  baseURL: () => settings.modelSources().sources[0].baseURL,
  redact,
});
ready.logger = logger;
for (const write of earlyLogs.splice(0)) write(logger);
// 组件（ADR-0049）：清单在 components/index.ts。底座的东西在下面建好一样交出一样（provide），这次没有的也说一声
// （without）；组件等它要的都到齐了自己启动，不看这里的先后
const components = createComponentHost({
  components: componentList,
  logger,
  report: (line) => console.error(redact(line)),
});
components.provide('clock', systemClock);
// 失败以后暂停着的模型来源（所有会话、各种用途共用）；变了就推给面板
const sourcePauses = createSourcePauses({
  settings,
  onChange: () =>
    events?.broadcast('model-sources', modelSourcesStatus(settings.modelSources(), sourcePauses)),
  logger,
});

if (!config.telegram) console.error('没有设置 LUOLI_TELEGRAM_TOKEN，不启动 Telegram');

// 人设与内置提示文件：启动时读一遍并检查，有错就退出；之后每次回复、每次摘要开始时重读。
// 所有会话共用这一个来源
// 在面板中改过的内置提示词（含没设 LUOLI_PROMPT 时的人设）在覆盖目录里，盖过仓库里的（ADR-0016）
const prompts = createPromptFiles({
  personaPath: config.promptPath,
  overrideDir: config.promptsDir,
  logger,
});
// 提示词的读、存、恢复（接口用）：哪一份生效照核心的，存了下一次回复、摘要就重读到
const promptStore = createPromptStore({
  dir: builtinPromptsDir,
  overrideDir: config.promptsDir,
  personaPath: config.promptPath,
});
try {
  await prompts.load();
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
components.provide('prompts', prompts);

// 服务层与 feeds.db：总是有（ADR-0014）。feeds.db 记每天的请求数和监听的来源、动态、谁在盯，打不开时
// 退出；请求经防内网的安全请求。安装着的服务由工具箱换（见下文）：一个服务都没安装时服务层里没有服务，
// 没有读文档、调服务、试跑监听、查动态四个工具，也建不了监听任务；以前建的监听任务留着，照「服务未安装」
// 的查不到处理
let feeds: FeedsDb;
try {
  mkdirSync(dirname(config.feedsDbPath), { recursive: true });
  feeds = openFeedsDb(config.feedsDbPath);
} catch (error) {
  console.error(`打开 feeds.db 失败（${config.feedsDbPath}）：${(error as Error).message}`);
  process.exit(1);
}
// 派出的 worker 的 workers.db：同样总是有，打不开时退出
let workersDb: WorkersDb;
try {
  mkdirSync(dirname(config.workersDbPath), { recursive: true });
  workersDb = openWorkersDb(config.workersDbPath);
} catch (error) {
  console.error(`打开 workers.db 失败（${config.workersDbPath}）：${(error as Error).message}`);
  process.exit(1);
}
const requester: Requester = createRequester();
const services: { layer: ServiceLayer; feeds: FeedsDb; requester: Requester } = {
  layer: createServiceLayer({ feeds, requester, logger, secrets: credentialSecrets.list }),
  feeds,
  requester,
};

// 哪些会话该用合并后的那份记忆（ADR-0042）、哪些会话给位置（ADR-0041）照此刻设置里的 owner
const memoryOwner = () => settings.values().LUOLI_TELEGRAM_OWNER;

// 数据库、任务、记忆在插件安装之前准备好（ADR-0030）：插件的 apply 里就能经 ctx 读写会话、建任务、记记忆，不用等
let storage: Storage;
try {
  mkdirSync(dirname(config.dbPath), { recursive: true });
  storage = openSqliteStorage(config.dbPath, { sharesMemory: memorySharing(memoryOwner) });
} catch (error) {
  console.error(`打开数据库失败（${config.dbPath}）：${(error as Error).message}`);
  process.exit(1);
}
saveSourceNames({ settings, storage, logger });

// 检索历史消息的索引（search.db）：消息写入、编辑时经下面那一层的通知同步，启动以后在后台对账。打不开时照常
// 启动，这次运行没有索引。语义检索的向量照此刻的设置里的向量服务在后台算（地址、模型没填时未启用）
const embed = createEmbed();
const opened = openHistoryIndex({
  path: config.searchDbPath,
  storage,
  logger,
  embedding: { config: () => embeddingConfigOf(settings.values()), embed, redact },
});
const history: HistoryIndex | undefined = opened.ok ? opened.index : undefined;
if (!opened.ok) {
  console.error(
    `打开 search.db 失败（${config.searchDbPath}）：${opened.error}。本次运行不提供历史消息的检索`,
  );
}

// 网页面板自己的状态（下面打开）、把存储的写入推给面板的那一层（下面建）：都在插件安装以后才有。这之前的写入
// 不推（还没有面板连着）
let webState: WebState | undefined;
const panel: { relay?: ReturnType<typeof relayChanges>; gists?: Gists } = {};
// 包过一层的存储：写入以后经 relay 推给面板，同时交给检索历史消息的索引；任务新建、改动时看要不要生成标题。Telegram
// 前端、会话管理、任务、记忆都用这一份
const observed = observeStorage(storage, (change) => {
  panel.relay?.onChange(change);
  history?.onChange(change);
  if (change.type === 'task') panel.gists?.taskChanged(change.taskId);
});
components.provide('storage', observed);

// 会话管理要等工具箱（插件装好以后）才建：任务服务写事件时等它
let sessionsReady!: (sessions: Sessions) => void;
const sessionsBuilt = new Promise<Sessions>((resolve) => (sessionsReady = resolve));

// 任务（ADR-0010）：建、列出、改、取消，定时器。事件写进会话管理里的会话，任务的写入经包过的存储推给面板。
// 到点交给会话所在平台的前端（网页会话在下面登记，Telegram 在它连上以后登记）；定时器在网页服务
// 开好以后才开始。监听的引擎（ADR-0014）总是有：来源、动态存在 feeds.db，每次检查以后把监听任务的新样子
// 推给面板；没有监听任务时它什么都不做
const taskService = createTaskService({
  storage: observed,
  open: async (conversationId) => (await sessionsBuilt).open(conversationId),
  openReady: sessionsBuilt,
  // 任务、监听的事件写进会话以后通知插件（ADR-0030）
  onEvent: (task, event) => host.extensions.eventWritten(task, event),
  logger,
  monitors: {
    layer: services.layer,
    feeds: services.feeds,
    notify: (task) =>
      panel.relay?.onChange({
        type: 'task',
        conversationId: task.conversationId,
        taskId: task.id,
      }),
    dispatching: canDispatch(settings),
  },
});

// 记忆（ADR-0019）：洛璃的三个工具和面板的接口都经过它，规矩（上限、重复、留底、撤销）在它里面。
// 写入经包过的存储，记忆变了推 memory 事件
// 一次回复改动几条、看几张原图、检索几次：连它派的 worker 一起算，都结束了才不再记（下面两处同）
const replyActive = (replyId: string) => workers.active(replyId);
const memoryService = createMemoryService({
  storage: observed,
  logger,
  active: replyActive,
  owner: memoryOwner,
  groups: () => settings.values().LUOLI_TELEGRAM_CHATS,
});
// owner 清空、换了人时，原来的私聊不再用合并后的那份记忆；没有运行时改的，现在对一遍（插件、前端都还没有起来）
await followMemoryOwner({ settings, shared: memoryService.shared, logger });
// 装上以后第一次启动：几个会话的记忆自动合并成一份（ADR-0042）。这时插件、接口、前端都没有起来，没有别的会动记忆
await joinMemoriesAtStart({ settings, shared: memoryService.shared, logger });

// 插件经 ctx 用的存储、任务、记忆（ADR-0030）。web.db 里的标题在网页状态打开以后才有
coreReady({
  storage: observed,
  tasks: taskService,
  memories: memoryService,
  webTitle: (conversationId) => webState?.title(conversationId),
});

// 插件：「已安装」开着的同时安装（跑 apply），最多等 10 秒就往下走，没装好的装好以后再出现。加载失败、这期间
// 安装失败的一次列全
const startLines = await host.start();
for (const line of [...loadLines, ...startLines]) console.error(redact(line));

/**
 * 插件注册的东西变了以后，照宿主此刻的插件和工具的 catalog 重新定插件的项（「已安装」、Config 推出的、服务的
 * 三项、工具的开关），设置文件里的值跟着转（见 settings 的 define）。新进表的项的值不合规的当作没写，各说一次；
 * 从最外层认领了老的写法的项时照新的写法重写一次设置文件
 */
const droppedReported = new Set<string>();
const definitionsWith = (catalog: ToolCatalog) => [
  ...host.settingDefinitions(),
  ...toolSwitchDefinitions(catalog.switches),
];
function reportDropped(dropped: DefineResult['dropped']): void {
  for (const { source, name, problem } of dropped) {
    if (droppedReported.has(`${source}:${name}`)) continue;
    droppedReported.add(`${source}:${name}`);
    console.error(
      source === 'file'
        ? `设置文件中的 ${name} ${problemText(problem)}，已忽略`
        : `环境变量 ${name} ${problemText(problem)}，已忽略`,
    );
    logger.warn({ source, name, code: problem.code }, 'settings.dropped');
  }
}
async function syncSettings(catalog: ToolCatalog): Promise<void> {
  const { dropped, claimed } = await settings.define(definitionsWith(catalog));
  reportDropped(dropped);
  if (claimed.length === 0) return;
  if (settingsReady) console.error(await migrateSettingsFile(settings));
  else claimedAtStart = true;
}
// 启动时的那一次迁移在下面统一做（老的写法，或者启动时认领了最外层的项）；这之后才在认领时重写
let settingsReady = false;
let claimedAtStart = false;

// 工具箱（ADR-0014、ADR-0023）：照合并好的设置装上插件注册的服务（开关关着的、缺凭据的、凭据齐了检查不过的
// 不装，各提示一行）和工具：插件的工具（缺凭据的不装，各提示一行）、读文档与调服务（安装着服务时）、
// 任务工具（ADR-0010）、试跑监听与查动态（安装着服务时，ADR-0014）、记忆的三个工具（ADR-0019）、发送文件的
// 两个工具（ADR-0024），按这个顺序。运行中改了插件的项以后照当时的设置重新算（见下文），每次回复、摘要开始时经
// 设置来源取此刻的清单；开关关着的工具、记忆的开关关着时的三个工具这次回复不给（见 conversationSource）。
// 任务服务、记忆的服务要等包过一层的存储建好才有（见下文），工具执行时才取它。
// 插件运行中会变（ADR-0030）：工具箱跟着宿主重建（见 plugin-host/toolkit.ts）。插件的工具执行时拿到的设置项此刻
// 的值和每天的计数（ADR-0023；计数和服务的请求数同记在 feeds.db）也跟着重建。启动时这一次查元文档（不管有没有
// 服务）
const toolkit = createToolkit({
  settings,
  env: process.env,
  layer: services.layer,
  secrets: credentialSecrets,
  feeds,
  logger,
  report: (line) => console.error(redact(line)),
  tasks: () => taskService,
  memories: () => memoryService,
  sendFiles: () => sendFiles,
  images: () => originalImages,
  history: () => historyTools,
  workers: () => workers,
  location: () => location,
  define: (catalog) => syncSettings(catalog),
});
const firstBuild = await toolkit.rebuild(host.plugins(), { strict: true });
if (!firstBuild.ok) {
  console.error(redact(firstBuild.error));
  process.exit(1);
}
// 保存之前一个服务的凭据一起检查（ADR-0023）：检查不过整个修改不存。存了以后插件按新的配置重新安装、打开
// 「已安装」时安装（ADR-0030）：装不上就把设置改回去
settings.addCheck(toolkit.check);
settings.addApplier(host.applier);
// 设置文件里原样留着的、老的写法（插件都安装好以后才说得准）
for (const line of [
  ...parsed.notices,
  ...keptKeyNotices(settings.kept(), host.running(), (name) => !!settings.catalog.get(name)),
]) {
  console.error(line);
}
if (parsed.migrate || claimedAtStart) console.error(await migrateSettingsFile(settings));
settingsReady = true;

// 数据目录的插件：文件变了就重新加载那一个插件（仓库的不盯，改了要重启）
const pluginWatcher = dataPluginsReady
  ? watchPlugins({ root: dataPluginsDir, reload: host.reloadDir, logger })
  : undefined;

// 设置的接口里列出的工具和服务（开关、装没装上、缺哪些凭据、今天的请求数），每次取此刻的
const toolRows = () =>
  describeTools({
    catalog: toolkit.catalog(),
    installed: toolkit.toolbox().installed(),
    skipped: toolkit.toolbox().skippedTools(),
    enabled: toolkit.toolbox().toolEnabled,
  });
// 插件和设置文件里留着的（ADR-0030）：每次取此刻的
const pluginsNow = () => pluginRows({ host, settings });
const serviceRows = () =>
  describeServices({
    plugins: toolkit.plugins(),
    installed: services.layer.services,
    credentials: toolkit.toolbox().credentials,
    limits: toolkit.toolbox().limits,
    enabled: toolkit.toolbox().enabled,
    requestsToday: (name) => services.layer.requestsToday(name),
  });

const fileStore = openFileStore(config.filesDir);
components.provide('fileStore', fileStore);

// 发送文件的两个工具（ADR-0024）：下载经上面那个请求器（跟随跳转），投递按会话所在的平台交给登记的投递方。
// 网页会话的存进文件存储，在这里登记；Telegram 的在连上以后登记（没启动时 Telegram 会话里两个工具
// 以内部错误结束），文件不存；CLI 会话两个工具一开始就报错。worker 存的文件在 worker-files/，凭编号发
const deliveries = createDeliveries();
deliveries.register('web', createWebDeliverer({ fileStore }));
const savedFiles = createSavedFiles({ dir: config.workerFilesDir, db: workersDb, logger });
const sendFiles: SendFilesDeps = {
  requester,
  deliveries,
  platformOf: async (conversationId) =>
    (await storage.overview(conversationId, { textChars: 0 }))?.platform,
  saved: savedFiles,
};

// 查看原图：按编号在会话里找图、读原图；一次回复看过几张记在这一份里（工具清单重建了也接着用）
const originalImages: OriginalImageDeps = {
  storage,
  fileStore,
  viewed: createViewedImages(replyActive),
};

// 检索、读取历史消息：读检索表（search.db 打不开时没有，这次运行不给这两个工具，见下面的设置来源）；一次回复调用了
// 几次记在这一份里
const historyTools: HistoryToolDeps = {
  storage,
  index: history,
  calls: createHistoryCalls(replyActive),
};

// 请求记录：每次发给模型的请求原样记下（ADR-0008）；启动时打不开就退出。运行中跟着设置开、关、改保留
// 天数（ADR-0016）：要打开时先打开再存设置，打不开就不存
let requestLogging: RequestLogging;
try {
  const values = settings.values();
  requestLogging = openRequestLogging({
    path: config.requestsDbPath,
    state: { enabled: values.LUOLI_REQUEST_LOG, retentionDays: values.LUOLI_REQUEST_LOG_DAYS },
    fileStore,
    logger,
    secrets,
  });
} catch (error) {
  console.error(redact((error as Error).message));
  storage.close();
  process.exit(1);
}
followRequestLog(settings, requestLogging);

// 网页面板自己的状态（已读位置），只在开网页服务时打开。第一次建立时，现有会话以当时最后一条
// 消息为已读，升到网页会话也算未读的那一版时，现有的网页会话也这样；打不开时退出
if (config.web) {
  const { dbPath } = config.web;
  try {
    mkdirSync(dirname(dbPath), { recursive: true });
    webState = await openWebState(dbPath, (platform) => lastSeqs(storage, platform));
  } catch (error) {
    console.error(`打开网页状态库失败（${dbPath}）：${(error as Error).message}`);
    await requestLogging.close();
    storage.close();
    process.exit(1);
  }
  components.provide('webState', webState);
} else {
  components.without('webState');
}
// 位置的 location.db（ADR-0041）：手机上报从网页的接口进来，也只在开网页服务时打开；打不开时退出
let locationDb: LocationDb | undefined;
if (config.web) {
  const { locationDbPath } = config.web;
  try {
    mkdirSync(dirname(locationDbPath), { recursive: true });
    locationDb = openLocationDb(locationDbPath);
  } catch (error) {
    console.error(`打开 location.db 失败（${locationDbPath}）：${(error as Error).message}`);
    webState?.close();
    await requestLogging.close();
    storage.close();
    process.exit(1);
  }
}

// Telegram 前端的 telegram.db：没下载到、等着补的图片，存过的贴纸。没启动 Telegram 时不打开；打不开时退出
let telegramDb: TelegramDb | undefined;
if (config.telegram) {
  const { telegramDbPath } = config;
  try {
    mkdirSync(dirname(telegramDbPath), { recursive: true });
    telegramDb = openTelegramDb(telegramDbPath);
  } catch (error) {
    console.error(`打开 telegram.db 失败（${telegramDbPath}）：${(error as Error).message}`);
    console.error(
      '可将该文件（连同 -wal、-shm）移至他处后重新启动，不影响历史消息：其中仅有等待重新下载的图片和贴纸的下载记录',
    );
    locationDb?.close();
    webState?.close();
    await requestLogging.close();
    storage.close();
    process.exit(1);
  }
}

// Telegram 前端，连上以后才有（见下面的 connectTelegram）；connecting 中止还没连上的，connected 在有了结果以后兑现
let telegram: Awaited<ReturnType<typeof startTelegramFrontend>> | undefined;
const connecting = new AbortController();
let connected: Promise<void> | undefined;

// 上次回复：启动时从数据库取，之后每次回复正常完成时更新
let lastReply: RecentReply | undefined;
try {
  lastReply = await storage.lastReply();
} catch (error) {
  logger.error({ error: (error as Error).message }, 'service.last_reply_failed');
}

// 「此刻」：旁听会话管理里的每次回复，转成 live 事件；记着进行中回复的现场
// 工具调用给界面看的一句话（工具定义里的摘要），整理消息与推实时事件时用
// 照这次运行里见过的全部工具（ADR-0030）：卸载、停用的工具，历史里它的调用照旧显示
const { summarize } = toolkit;

const live = createLive({
  broadcast: (event) => events?.broadcast('live', event),
  logger,
  lastReply,
  redact,
  summarize,
  titleOf: (task) => panel.gists?.titleOf(task),
});

// 服务的状态：GET /api/health、SSE 的 hello 与 status 事件。两个名字、唤醒词运行中能改，每次取当时的
const status = createStatus({
  startedAt,
  name: () => settings.values().LUOLI_NAME,
  webAuthor: () => (config.web ? settings.values().LUOLI_WEB_NAME : ''),
  telegram: config.telegram && { wakeWords: () => settings.values().LUOLI_WAKE_WORDS },
  lastReply: () => live.lastReply,
});

// 网页服务的数据与实时事件。写入经过包了一层的存储时，变化转成 SSE 事件推给面板；
// 连上时先发状态与现场
const events = config.web
  ? createEvents({
      hello: () => ({
        ...status.status(),
        live: live.snapshot(),
        workers: workers.panel.running(),
      }),
      logger,
    })
  : undefined;
// 位置：收下手机上报的点，管标记的地点和上报的间隔，在用户自己的会话里告诉她用户在哪
const location =
  locationDb &&
  createLocationService({
    db: locationDb,
    notify: () => events?.broadcast('location', {}),
    askPhone: (id) => events?.askLocation({ id }) ?? false,
    city: qweatherCity(services.layer),
    address: (at, signal) => host.extensions.address(at, signal),
    owner: memoryOwner,
    storage,
    logger,
  });
// 白名单里 id 的名称：Telegram 会话的标题，用到时现读
const names = () => telegramNames(storage, logger);
// 改了插件的项（ADR-0023）：工具箱照当时的设置重新算服务和工具的安装情况，监听的引擎把刚装上的服务的
// 来源马上查一次；只改了工具的开关时不用重算（开关在每次回复开始时现取）。要登记在推 settings 事件之前
// （事件里带的工具、服务的情况要是新的）
// 改了「已安装」、Config 里的项时插件已经重新安装过（见 settings.addApplier），工具箱等它通知以后重建（见下文）
// 向量服务的设置改了：在路上的请求作废，照新的配置立刻重来（只改了查询前缀时什么都不做）
settings.subscribe(({ changed, restored }) => {
  if ([...changed, ...restored].some((name) => name.startsWith('LUOLI_EMBEDDING_'))) {
    history?.vectors.configChanged();
  }
});
settings.subscribe(({ changed, restored }) => {
  const keys = [...changed, ...restored];
  const touched = keys.map((name) => settings.catalog.pluginOf(name));
  if (
    !touched.some(
      (definition) =>
        definition && definition.owner.role !== 'tool' && definition.owner.role !== 'installed',
    )
  ) {
    return;
  }
  try {
    const { installed, recheck } = toolkit.toolbox().refresh(keys);
    if (installed.length > 0 || recheck.length > 0) {
      taskService
        .servicesChanged(recheck)
        .catch((error: unknown) =>
          logger.error({ error: (error as Error).message }, 'monitor.services_changed_failed'),
        );
    }
  } catch (error) {
    logger.error({ error: redact((error as Error).message) }, 'tools.refresh_failed');
  }
});
// 设置改了（PATCH /api/settings）：推 settings 事件，名称、唤醒词（启动了 Telegram 时）变了另推 status；
// 动了插件的项时事件另带工具、服务此刻的情况
if (events) {
  announceSettings({
    settings,
    events,
    status: status.status,
    names,
    telegram: config.telegram !== undefined,
    tools: toolRows,
    services: serviceRows,
    statuses: host.statuses,
    plugins: pluginsNow,
    installing: host.onInstalling,
    sourcePauses,
    logger,
  });
}
// 插件注册的东西变了（ADR-0030：安装、卸载、按新的配置重新安装，启动时晚装好的）：工具箱重建；有服务新装上时
// 监听的引擎马上查一次；推一次 settings 事件（各项、工具、服务都是新的）
host.onChange(async () => {
  // 插件的指令可能变了：Telegram 的指令菜单 1 秒内没再变就重新登记（和上次一样时不登记）
  telegram?.commandsChanged();
  const result = await toolkit.rebuild(host.plugins(), { strict: false });
  if (!result.ok) {
    logger.error({ error: redact(result.error) }, 'plugins.rebuild_failed');
    return;
  }
  if (result.installed.length > 0) {
    taskService
      .servicesChanged([])
      .catch((error: unknown) =>
        logger.error({ error: (error as Error).message }, 'monitor.services_changed_failed'),
      );
  }
  events?.broadcast('settings', {
    items: settingItems(settings, await names(), host.statuses),
    modelSources: modelSourcesView(settings.modelSources(), sourcePauses),
    tools: toolRows(),
    services: serviceRows(),
    ...pluginsNow(),
  });
});
// Telegram 白名单外的人和群（ADR-0043）：只在开着网页服务时记，没开时没有地方看
const contacts =
  webState &&
  createContacts({
    store: webState.contacts,
    avatars: () => components.get('avatars'),
    logger,
  });
const views =
  webState &&
  createViews({
    storage,
    fileStore,
    webState,
    summarize,
    // 监听任务的描述、检查的状态（任务服务建好以后才用到）
    monitorView: (task) => taskService.monitorView(task),
    ...(contacts ? { contacts } : {}),
    // 看图层的描述：描述的队列在下面建好，用到时才取
    captions: { lookup: (urls) => captioner.lookup(urls) },
    // 历史里分派 worker 的调用带着它派出的那个（worker 那一层在下面建好，用到时才取）
    workersOf: (replyId) => workers.panel.ofReply(replyId),
    gists: {
      taskTitle: (task) => panel.gists?.taskTitle(task),
      workerTitle: (ref) => panel.gists?.workerTitle(ref),
    },
    redact,
  });
if (views) components.provide('views', views);
else components.without('views');
const relay =
  views && events ? relayChanges({ views, events, bus: components.bus, logger }) : undefined;
panel.relay = relay;
// 改了时区（ADR-0034）：修改生效时设进程的时区、记一行日志，再让任务服务在它那一串里重算周期任务的下次到点，之后推一次
// 今天的汇总和任务
followTimeZone({
  settings,
  control: timeZone,
  logger,
  changed: () => {
    void taskService.timeZoneChanged().then(() => relay?.timeZoneChanged());
  },
});

// 会话管理：所有会话对象都从这里取，同一个会话只有一个。回复类的设置经设置来源交给核心：一次回复、
// 一次摘要开始时取当时的一份（连同此刻的工具清单，ADR-0023），分段的四项用到时现取（ADR-0016）。模型
// 对象按地址、key、模型缓存，变了才重建；provider 的 fetch 是请求记录那固定的一层，每次请求时看请求记录
// 此刻开没开。
// 回复的排版说明按会话所在的平台给，Telegram 的富文本开关同样用到时现取（ADR-0020）
const modelOf = modelCache((options) => createModel({ ...options, fetch: requestLogging.fetch }));
// 通过 Files API 发送图片（核心的 file-refs.ts）：来源的开关开着时按它的接口、保留时间建上传，回复和写描述共用；文件 id
// 记在主库里。上传的请求不进请求记录（不在一次请求的说明里，请求体也不是文字）
const uploadsOf = fileUploadsCache((options) =>
  createFileUploads({ ...options, storage: observed, fetch: requestLogging.fetch, logger }),
);
// 每次模型调用用哪几家来源、先后怎么排；哪一家失败了要暂停，所有会话、各种用途共用
const sourcesFor = createSourceLists({ settings, modelOf, uploadsOf, pauses: sourcePauses });
// 图片的描述（核心的 captions.ts）：一个进程一个队列，所有会话共用。用哪几家来源、开关、重试
// 次数用到时现取；描述存在主库里（经包过的存储：模型调用记在要这张图的会话下，推给面板）
const captioner = createCaptioner({
  storage: observed,
  fileStore,
  prompts,
  settings: captionSource(settings, sourcesFor),
  logger,
  // 一张图离开了队列（写好、写不出，或没有结果）：推它此刻的描述给面板（看图层开着时当场换上）
  onSettled: (url) => relay?.onDescription(url),
});
const backfill = (reason: 'startup' | 'switch') =>
  backfillCaptions({ storage: observed, captioner, logger, reason });
// 图像描述生成从关拨到开：照启动时的做法补写一遍
followCaptionSwitch(settings, () => backfill('switch'));
// 合并往事：一个会话同时只有一次（定时的和面板的「合并往事」共用）。每次合并开始时取设置、读提示词；模型调用、工具调用记在那个会话下（经包过的存储，推给面板）。开始、结束推
// merge_start、merge_end（面板据此显示「合并中…」）。合并后的那份的整理（ADR-0042）也在这里，开始、结束推 memory_sharing
const memoryMerging = createMemoryMerging({
  storage: observed,
  service: memoryService,
  prompts,
  settings: mergeSource(settings, sourcesFor),
  fileStore,
  logger,
  notify: mergeNotifier(events),
  enabled: () => settings.values().LUOLI_MEMORY,
});
const toolsForReply = (conversation?: ConversationPlace) =>
  toolkit.toolbox().forReply(conversation);
// 不管开关都不给的：search.db 打不开时检索、读取历史消息；位置的几个工具只在用户自己的会话里给
const unavailableTools: UnavailableTools = (conversation) => [
  ...(history ? [] : historyToolNames),
  ...(location?.withheld(conversation) ?? locationToolNames),
];
const conversationSettings = conversationSource(
  settings,
  sourcesFor,
  toolsForReply,
  unavailableTools,
);
const replyTools = replyToolsFrom(settings, toolsForReply, unavailableTools);
// 概括（核心的 gist.ts）：会话的标题（标题那个组件）、任务的标题、worker 的标题和摘要，合用一个队。只在开着网页服务
// 时有（存在 web.db 里）；补上次没生成完的在网页服务开好以后（见下面的 gists.start）
const gistQueue = createGistQueue();
const gistSettings = gistSource(settings, sourcesFor);
components.provide('gistQueue', gistQueue);
components.provide('gistSettings', gistSettings);
const gists =
  webState && relay
    ? createGists({
        store: webState.gists,
        storage: observed,
        workersDb,
        prompts,
        settings: gistSettings,
        queue: gistQueue,
        logger,
        notify: relay.onChange,
        workerChanged: (ref) => workers.panel.titled(ref),
      })
    : undefined;
if (gists) panel.gists = gists;
// worker：和会话用同一个设置来源（模型来源照 worker 的排）、提示词、文件存储；记账经包过的存储，推给面板。转到后台的记在 workers.db，做完经任务服务
// 写事件、叫她来说。上次运行没做完的，网页服务开好以后才作废、叫她说一声（见下面的 workers.start）
const workers = createWorkers({
  storage: observed,
  db: workersDb,
  tasks: () => taskService,
  prompts,
  settings: workerSource(conversationSettings, sourcesFor),
  fileStore,
  captions: captioner,
  saved: savedFiles,
  sendFiles: () => sendFiles,
  redact,
  summarize,
  broadcast: (row) => events?.broadcast('worker', row),
  gists,
  logger,
});
const sessions = createSessions({
  settings: conversationSettings,
  replyFormat: replyFormats(settings),
  prompts,
  // 注意：这里给的是这次运行里见过的全部工具（取值函数，ADR-0030），只用来呈现历史里的工具调用、算显示名。核心在
  // 设置来源没给「这次用的工具清单」时会把它发给模型，所以上面的设置来源总是给清单（conversationSource 的 toolsOf
  // 是必填的）
  tools: toolkit.historyTools,
  storage: observed,
  fileStore,
  logger,
  // 回复前问插件，记了人发的消息、第一次打开会话时通知插件（ADR-0030）
  plugins: host.extensions,
  // 请求末尾说明有哪些 worker 在后台执行；做完来说的那次回复把它们花的算进去
  workers: workers.session,
  // 各会话记下的图、工具结果里的图放进描述的队列
  captions: captioner,
  // owner 自己的会话附上群聊的记忆里和他有关的几条
  relatedMemories: () => memoryService.shared.fromGroups(),
  // 用户自己的会话附上手机最近一次上报的位置
  location,
  bus: components.bus,
});
sessions.onReply(live.listener);
// 一次回复派出的 worker 要等它结束了才来说
sessions.onReply(workers.replyListener);
// 会话移出白名单时，那里在后台执行的 worker 停掉（设置改了就看一遍）
settings.subscribe(() => void workers.settingsChanged());
// 回复结束时通知插件
sessions.onReply(host.extensions.replyListener);
// 回复结束时丢掉她查历史位置时查到的地名
if (location) sessions.onReply(location.replyListener);
sessionsReady(sessions);

// 网页会话与 CLI 会话的对话：发消息、排队与补回复、重试（只有网页）、中止。只在开网页服务时有
const chats: Chats | undefined =
  config.web && webState && relay
    ? createChats({
        sessions,
        storage: observed,
        fileStore,
        webState,
        live,
        webAuthor: () => settings.values().LUOLI_WEB_NAME,
        logger,
        notify: relay.onChange,
        summarize,
        redact,
      })
    : undefined;
if (chats) {
  const webChats = chats;
  // 网页会话总是收到点
  taskService.setEntrance('web', { deliver: (due) => webChats.due(due), accepts: () => true });
}
// Telegram 的连上以后才登记，在那之前它的会话里到点的先放着
if (config.telegram) taskService.expectEntrance('telegram');

/** 启动失败时：关掉已经打开的，退出 */
async function fail(message: string, web?: { events: Events; listener: Listener }): Promise<never> {
  console.error(redact(message));
  await web?.events.close();
  await web?.listener.close();
  workers.close();
  // 和退出时一样分三段停组件（见 stop）
  await components.quiesce();
  const sessionsClosed = sessions.close(0);
  await Promise.all([sessionsClosed, components.drain(sessionsClosed)]);
  await workers.settled();
  await Promise.all([captioner.close(), gists?.close()]);
  await components.stop();
  webState?.close();
  location?.stop();
  locationDb?.close();
  telegramDb?.close();
  await closeServices();
  await requestLogging.close();
  storage.close();
  process.exit(1);
}

/** 关掉服务层用的请求器和 feeds.db、workers.db，连同 search.db（还没做完的对账、之后到来的同步都放弃） */
async function closeServices(): Promise<void> {
  await services.requester.close();
  services.feeds.close();
  workersDb.close();
  history?.close();
}

// 开始退出以后为 true（见 stop）；先在这里声明：网页服务开起来以后就可能有请求要读它
let stopping = false;

// 组件启动好了再收请求、连 Telegram；启动慢的不一直等，启动好以后再接上
await components.settled();

// 先开网页服务：端口被占用时，在连 Telegram 之前就退出
let web: { events: Events; listener: Listener; port: number } | undefined;
if (config.web && events && views && webState) {
  const { port, publicUrl, cliTokenPath } = config.web;
  if (!isBuilt(webDist)) {
    console.error(notBuiltText);
    logger.warn({ dist: webDist }, 'web.not_built');
  }
  // CLI 的令牌（ADR-0034）：每次启动换一个新的，开始监听以后写进数据目录（见下）
  const cliToken = newToken();
  // 登录（ADR-0034）：密码、登录、通行密钥在 web.db；登录通知经 Telegram 前端私聊发给设置里的那个用户（Telegram
  // 前端在下面才启动，用到时再取）
  const loginNotifier = createLoginNotifier({
    userId: () => settings.values().LUOLI_LOGIN_NOTIFY,
    telegram: () => pluginTelegram.bot,
    closing: () => stopping,
    logger,
  });
  const auth = createAuth({
    store: webState.auth,
    cliToken,
    logger,
    assistantName: () => settings.values().LUOLI_NAME,
    webName: () => settings.values().LUOLI_WEB_NAME,
    notify: loginNotifier.notify,
  });
  const app = createApp({
    port,
    publicUrl,
    auth,
    dist: webDist,
    events,
    views,
    status: status.status,
    logger,
    chats,
    tasks: taskService,
    workers: workers.panel,
    fileStore,
    settings: {
      read: () =>
        settingsResponse({
          settings,
          startup,
          tools: toolRows,
          toolGroups: markHistoryGroup(toolkit.catalog().groups, history !== undefined),
          services: serviceRows,
          names,
          // 工具今天的用量：调用表里今天的次数（只经核心存储的读取接口），每天的上限和今天的数
          usage: () =>
            toolUsage({
              storage,
              since: startOfDay(new Date(), serverTimeZone()).since.toISOString(),
              tools: toolkit.catalog().entries.map(({ name }) => name),
              quotaRow: toolkit.extras().quotaRow,
              logger,
            }),
          // 工具此刻发给模型的说明（照网页会话的给，那里发得了文件），服务有几个进行中的监听任务在用（只经核心存储的
          // 读取接口）
          descriptions: async () =>
            toolDescriptions({
              reply: replyTools({ platform: 'web' }),
              installed: toolkit.toolbox().installed(),
              catalog: toolkit.catalog().tools,
              ...((await memoryService.shared.state()).joined
                ? { shared: toolkit.catalog().sharedMemoryTools }
                : {}),
            }),
          monitorTasks: () => monitorTaskCounts(storage, logger),
          statuses: host.statuses,
          plugins: pluginsNow,
          systemTimeZone: timeZone.system,
          sourcePauses,
        }),
      names,
      statuses: host.statuses,
      current: settings,
      plugins: pluginsNow,
      // 测试连接不经请求记录，也不经核心
      test: createConnectionTest({ secrets, createModel }),
      // 获取模型列表同样不进请求记录
      listModels: createModelList({ secrets }),
      sourcePauses,
      // 检索历史消息：索引的状态（search.db 打不开时没有）、向量服务的测试连接（通了时后台的计算立刻重来）
      history: {
        status: () => {
          const now = history?.vectors.status();
          return now ? { available: true, ...now } : { available: false };
        },
        test: createEmbeddingTest({ secrets, embed, describe: describeFailure }),
        tested: () => history?.vectors.retryNow(),
      },
      // 测试凭据（ADR-0023）：服务照送来的凭据临时准备一个，经服务层请求它声明的测试接口；工具调它声明的 run
      // 插件会变（ADR-0030）：每次照此刻的插件建
      probe: (request) =>
        createProbe({
          plugins: toolkit.plugins(),
          tools: toolkit.catalog().entries.map(({ name }) => name),
          settings,
          env: process.env,
          layer: services.layer,
          secrets: credentialSecrets,
          logger,
          extras: toolkit.extras(),
        })(request),
      closing: () => stopping,
    },
    prompts: {
      store: promptStore,
      notify: (item) => events.broadcast('prompts', item),
      closing: () => stopping,
    },
    memories: {
      panel: memoryService.panel,
      merging: memoryMerging,
      sharing: memoryService.shared,
      enabled: () => settings.values().LUOLI_MEMORY,
      exists: (conversationId) => views.hasConversation(conversationId),
      closing: () => stopping,
    },
    ...(location ? { location: { service: location, closing: () => stopping } } : {}),
    logs: { file: logFile, redact },
    // 插件的指令（CLI 用）
    commands: {
      commands: host.commands,
      closing: () => stopping,
      platformOf: async (conversationId) =>
        (await storage.overview(conversationId, { textChars: 0 }))?.platform,
    },
  });
  try {
    web = { events, listener: await listen(app, port), port };
  } catch (error) {
    await fail((error as Error).message);
  }
  // 令牌文件在开始监听以后才写（权限 600）：端口被占用时（如又起了一个）不盖掉正在运行的那个的令牌。写不了时退出
  try {
    await writeCliToken(cliTokenPath, cliToken);
  } catch (error) {
    await fail(
      `写入 CLI 的令牌文件失败（${resolve(cliTokenPath)}）：${(error as Error).message}`,
      web,
    );
  }
  logger.info({ port }, 'web.start');
  // 位置满 30 天的点清一次，之后每天清一次；改过的上报间隔接着等它到时。放在连 Telegram 之前：连不上时那里会一直等
  location?.start();
}

// 占住端口了：组件里会改数据、会发请求的事从这时起才做
components.run();

// 先处理停机期间错过的、正好到点的任务，再盯着最近的下次到点；监听的引擎对账、开始查
taskService.start();

// 上次运行没做完的 worker 作废，连同做完了还没说的，叫她说一声；很久以前的记录清掉，之后每天清一次
void workers.start();

// 还在进行、还没有标题的任务，上次没生成完的 worker 的标题和摘要，在后台补上，不等
void gists?.start();

// 各会话当前段里还缺描述的图放进描述的队列（每次启动都查一遍），不等
void backfill('startup');

// 检索历史消息的索引和存储对一遍账（缺的补上、错的改掉、多余的删掉），在后台分批做，不等
void history?.reconcile();

// 记忆的留底满 30 天清掉（ADR-0019）：现在清一次，之后每 24 小时清一次；开关关着时照样清
const backupPruning = startBackupPruning({ storage, logger });

// 几个会话的记忆合并以后还没整理过的，请求一次模型整理重复的（ADR-0042），在后台做，不等
const tidied = memoryMerging.tidy().done;

// 定时合并往事：每天 04:00 一次；今天的 04:00 已过、今天还没做过时，启动以后补做一次（不挡启动），排在上面的整理后面。到点时看
// 记忆的总开关和定期合并的开关
const mergeSchedule = startMemoryMergeSchedule({
  storage: observed,
  merging: memoryMerging,
  enabled: mergeEnabled(settings),
  logger,
  after: tidied,
});

logger.info(
  {
    web: web ? { port: web.port } : false,
    telegram: config.telegram !== undefined,
    timeZone: serverTimeZone(),
  },
  'service.start',
);
if (web) console.log(`网页面板：http://${hostname}:${web.port}/`);
console.log('按 Ctrl+C 退出');
// 哪些组件没启动、为什么、影响什么，一次列全。不等它：启动慢的最多要一分钟才有结果
void components.started().then((lines) => {
  for (const line of lines) console.error(redact(line));
});

const stop = async (exitCode = 0) => {
  // 第二次按 Ctrl+C 时直接退出
  if (stopping) process.exit(1);
  stopping = true;
  console.log('正在退出……');
  // 还没连上 Telegram 的不再试
  connecting.abort();
  // 正在执行的插件指令中止，之后的不再执行；回复前不再问插件，插件的定时器不再触发、正在 sleep 的中止
  host.commands.close();
  host.extensions.close();
  // 后台执行的 worker 中止，下次启动时说作废；不再写它们的事件
  workers.close();
  // 群里的确认按钮不再收点击；已经点了、正在执行的做完，结果要写进会话，所以在下面关会话之前等它
  const confirmationsClosed = telegram?.closeConfirmations();
  // 先停掉定时器和监听的引擎：不再有新的到点、新的检查（进行中的请求中止，正在处理的那次做完）；
  // feeds.db、search.db 在后面关
  await taskService.stop();
  // 不再清留底（正在清的那一次做完）；不再定时合并往事，进行中的合并（定时的、手动的）中止
  await Promise.all([
    backupPruning.stop(),
    mergeSchedule.stop(),
    memoryMerging.close(),
    confirmationsClosed,
  ]);
  // 不再接新连接；开着的连接留到最后，期间面板还连着
  web?.listener.stopListening();
  // 网页会话不再接新消息，排队的补回复取消
  chats?.close();
  // 组件分三段停（ADR-0049）。第一段：不再接新的工作，手上正在做的那一件做完。要在 Telegram 收尾、关会话之前：头像清掉
  // 排队的（正在取的那一个等 Telegram 关掉连接池，见下）；会话管理一开始关就不再打开会话，这时要写进会话的得先写完
  await components.quiesce();
  // Telegram 收尾（不再开始新的一轮，进行中的回复照它的做法等完或中止），同时其余进行中的回复
  // 也等完或中止，再关闭各会话：两段宽限期一起等，最多 10 秒。描述的队列不再接新的，正在写的中止；标题和摘要也是。
  // 组件的第二段（等进行中的工作收尾）和它们同时，不另加一段宽限期
  const sessionsClosed = sessions.close();
  await Promise.all([
    connected?.then(() => telegram?.stop()),
    sessionsClosed,
    captioner.close(),
    gists?.close(),
    components.drain(sessionsClosed),
  ]);
  // 中止的 worker（后台的、跟着回复的）记完账
  await workers.settled();
  // 网页里中止的回复：abort 段写进响应再断开，网页显示「已中止」
  await chats?.settled();
  // 已经发生的写入，事件推完再断开面板
  await relay?.settled();
  await web?.events.close();
  await web?.listener.close();
  location?.stop();
  locationDb?.close();
  telegramDb?.close();
  // 插件：会话都关了，不会再有工具调用；不再重新加载，卸载全部插件（关掉它们的请求器等）
  pluginWatcher?.close();
  await host.dispose();
  // 组件的第三段：撤掉登记、关各自的库。放在这么后面，是因为在这之前还会用到它们：最后几条消息的事件、断开之前的请求要读
  // （如行里的头像），插件的回调要到卸载完才停。底座的库在它们之后关
  await components.stop();
  webState?.close();
  // 服务层：会话都关了，不会再有调用。search.db 一起关
  await closeServices();
  // 进行中的设置修改做完（可能正在开、关请求记录），再等已经开始的请求记录写完、关掉
  await settings.settled();
  await requestLogging.close();
  storage.close();
  logger.info({}, 'service.stop');
  process.exit(exitCode);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

/**
 * 在后台连 Telegram，别的都不等它：连不上时一直重试，终端只说一次。连上以后才接上到点的入口、插件的 ctx.telegram，放着的
 * worker 这时说。Telegram 说 token 不对时照正常退出收尾，退出码 1
 */
async function connectTelegram(telegramConfig: NonNullable<typeof config.telegram>): Promise<void> {
  const avatars = components.get('avatars');
  try {
    telegram = await startTelegramFrontend({
      config: telegramConfig,
      sessions,
      storage: observed,
      ...(telegramDb ? { db: telegramDb } : {}),
      fileStore,
      logger,
      live,
      status,
      events,
      tasks: taskService,
      deliveries,
      ...(avatars ? { avatars } : {}),
      ...(contacts ? { contacts } : {}),
      commands: host.commands,
      redact,
      signal: connecting.signal,
      onStartRetry: ({ attempt, reason }) => {
        if (attempt === 1) console.error(`无法连接 Telegram，正在后台重试（${reason}）`);
      },
    });
  } catch (error) {
    if (stopping) return;
    console.error(redact(`Telegram 启动失败：${(error as Error).message}`));
    // 不等它：退出时要等这里先有结果
    void stop(1);
    return;
  }
  // 插件经 ctx.telegram 发消息（ADR-0030）
  pluginTelegram.bot = telegram.bot;
  if (stopping) return;
  workers.entranceReady();
  console.log('Telegram bot 已启动');
}
if (config.telegram) connected = connectTelegram(config.telegram);
