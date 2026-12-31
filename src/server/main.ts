import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  builtinPromptsDir,
  createFileUploads,
  createModel,
  createPromptFiles,
  createSecrets,
  openFileStore,
  openSqliteStorage,
  type Logger,
  type RecentReply,
} from '../core/index.js';
import { createRequester } from '../net/index.js';
import { dataPluginsDirOf } from '../shared/config.js';
import { createLogger, logFile } from '../shared/logger.js';
import { createApp } from './app.js';
import { newToken, writeCliToken } from './auth/cli-token.js';
import { createLoginNotifier } from './auth/notify.js';
import { createAuth } from './auth/service.js';
import { createChats, type Chats } from './chat.js';
import { systemClock } from './clock.js';
import type { Offers } from './components/component.js';
import { createComponentHost } from './components/host.js';
import { componentList } from './components/index.js';
import { loadServerConfig, migrateSettingsFile } from './config.js';
import { memorySharing } from './conversation-place.js';
import { createCredentialSecrets, trackCredentials } from './credentials.js';
import { createEvents, type Events, type Push } from './events.js';
import { createGistQueue } from './gists/queue.js';
import { createEmbed, createEmbeddingTest } from './history/embedding.js';
import { hostname, listen, type Listener } from './listen.js';
import { createLive } from './live.js';
import { observeStorage } from './observed-storage.js';
import { isBuilt, notBuiltText, webDist } from './pages.js';
import type { CoreAccess } from './plugin-host/core-modules.js';
import { installPluginHooks, prepareDataPluginsDir } from './plugin-host/hooks.js';
import { createPluginHost } from './plugin-host/host.js';
import { listPluginDirs } from './plugin-host/modules.js';
import { createToolkit } from './plugin-host/toolkit.js';
import { watchPlugins } from './plugin-host/watch.js';
import { createPromptStore } from './prompts.js';
import { relayChanges } from './relay.js';
import { countsFrom } from './request-counts.js';
import { canSendTo, createDeliveries, createWebDeliverer } from './send-files/deliver.js';
import { createServiceLayer } from './services/layer.js';
import { createSessions, type Sessions } from './sessions.js';
import { announceSettings } from './settings/announce.js';
import { createConnectionTest, describeFailure } from './settings/connection.js';
import { problemText } from './settings/definitions.js';
import { keptKeyNotices } from './settings/layout.js';
import { urlSecretsOf } from './settings/mask-url.js';
import { createModelList } from './settings/model-list.js';
import { toolSwitchDefinitions } from './settings/plugin-settings.js';
import { pluginRows } from './settings/plugins-view.js';
import { createProbe } from './settings/probe.js';
import {
  captionSource,
  conversationSource,
  fileUploadsCache,
  gistSource,
  mergeSource,
  modelCache,
  replyFormats,
  trackModelSecrets,
} from './settings/runtime.js';
import type { DefineResult } from './settings/settings.js';
import { createSourceLists } from './settings/source-lists.js';
import { saveSourceNames } from './settings/source-names.js';
import { createSourcePauses } from './settings/source-pauses.js';
import {
  describeServices,
  describeTools,
  modelSourcesStatus,
  modelSourcesView,
  monitorTaskCounts,
  settingItems,
  settingsResponse,
  telegramNames,
  toolDescriptions,
  toolUsage,
} from './settings/view.js';
import { createSlots, modelFetchOf } from './slots.js';
import { createStatus } from './status.js';
import { createTimeZoneControl, followTimeZone, serverTimeZone } from './time-zone.js';
import { startOfDay } from './today.js';
import { createToolCatalog, type ToolCatalog } from './toolbox.js';
import { createViews } from './views.js';
import { lastSeqs, openWebState, type WebState } from './web-state.js';
// 以下是还没迁成组件的各块自己用的，迁走一块就删它的那几行。第 2 批的几块分头迁，它们的几段不挨着，免得合并时冲突
// 记忆
import { createMemoryMerging, mergeNotifier, startMemoryMergeSchedule } from './memories/merge.js';
import { startBackupPruning } from './memories/prune.js';
import { createMemoryService } from './memories/service.js';
import { followMemoryOwner, joinMemoriesAtStart } from './memories/shared.js';
import { mergeEnabled } from './settings/runtime.js';
// 监听的库、任务
import { openFeedsDb } from './feeds-db.js';
import { canDispatch } from './settings/runtime.js';
import { createTaskService } from './tasks/service.js';
// 请求记录
import { openRequestLogging } from '../shared/request-log.js';
import { followRequestLog } from './settings/runtime.js';
// 位置
import { qweatherCity } from './location/city.js';
import { openLocationDb } from './location/location-db.js';
import { createLocationService } from './location/service.js';
// 联系人名单
import { createContacts } from './contacts/service.js';
// 图片描述
import { createCaptioner } from '../core/index.js';
import { backfillCaptions, followCaptionSwitch } from './captions.js';
import { createViewedImages } from './original-image.js';
// worker、标题摘要
import { createGists } from './gists/service.js';
import { createSavedFiles } from './send-files/saved-files.js';
import { workerSource } from './settings/runtime.js';
import { captionQueueOf } from './slots.js';
import { createWorkers } from './worker/service.js';
import { openWorkersDb } from './worker/workers-db.js';
// Telegram
import { openTelegramDb } from '../telegram/telegram-db.js';
import { startTelegramFrontend } from './telegram.js';

// 洛璃服务（ADR-0009）：一个进程里有核心的各个会话、Telegram 前端（设了 token 时）与网页服务

// 插件（ADR-0030）：cordis 的插件，从仓库的 plugins/ 按目录找，按设置里每个插件的「已安装」安装，运行中能安装、
// 卸载、按新的配置重新安装（见 plugin-host/）。核心服务自己的工具先定下来：插件的工具不能和它们重名，它们的开关
// 一开始就在设置的那张表里（读文档、调服务、试跑监听、查动态四个要等有插件注册了服务才出现）
const coreCatalog = createToolCatalog({
  plugins: [],
  layer: () => serviceLayer,
  components: componentList,
  given: () => undefined,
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

// 登记的口子（ADR-0049）：底座要用某个组件的东西时从这里取，组件启动时登记
const slots = createSlots();
/** 每天的请求数：外部服务的、插件工具的。每次取此刻登记着的 */
const requestCounts = countsFrom(slots.requestCounts.current);

// 挂到 ctx 上的核心服务模块（ADR-0030）底下的存储：宿主建得早，打开以后兑现
let coreReady!: (access: CoreAccess) => void;
const coreAccess = new Promise<CoreAccess>((resolve) => (coreReady = resolve));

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
  feeds: () => requestCounts,
  logger: pluginLogger,
  report: (line) => console.error(redact(line)),
  // 安装失败、加载失败的原因给面板之前同样抹掉（redact 在下面才建好，用到时再取）
  redact: (text) => redact(text),
  coreToolNames,
  core: coreAccess,
  telegram: slots.telegram.current,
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
// 组件（ADR-0049）：清单在 components/index.ts。底座的东西在下面建好一样交出一样（provide），这次没有的也说一声（without）；组件
// 等它要的都到齐了自己启动，不看这里的先后。还没迁成组件的在下面各有一块，从建到收都在大括号里，写法同组件的 start
const components = createComponentHost({
  components: componentList,
  logger,
  report: (line) => console.error(redact(line)),
});
/** 一个组件此刻给出的东西，工具箱和接口照名字取 */
const given = (name: string) => components.get(name as keyof Offers);
/** 一次回复还没完：改动几条记忆、看几张原图、检索几次都按回复记，连它派的 worker 一起算，都结束了才不再记 */
const replyActive = (replyId: string) => slots.replyActive.current()?.(replyId) ?? false;
components.provide('clock', systemClock);
components.provide('paths', { search: config.searchDbPath, requests: config.requestsDbPath });
components.provide('settings', settings);
components.provide('redact', redact);
components.provide('slots', slots);
components.provide('replyActive', replyActive);

// 退出、启动失败时要收的（见最后的 stop、fail）：建好一样记一样，启动到一半失败时只收建好了的
/** 开始退出以后为 true。网页服务开起来以后就可能有请求要读它 */
let stopping = false;
/** 底座自己要关的几样，后打开的先关 */
const closers: Array<() => unknown> = [];
/** 关会话管理；还没建时不用等 */
let closeSessions: Sessions['close'] = async () => {};
/** 网页服务，占住端口以后才有 */
let web: { events: Events; listener: Listener; port: number } | undefined;

/** 打开一个库，目录没有时先建；打不开时照启动失败退出，不会往下走。what 是报错开头的几个字 */
async function openDb<T>(
  what: string,
  path: string,
  open: (path: string) => T | Promise<T>,
  hint?: string,
): Promise<T> {
  try {
    mkdirSync(dirname(path), { recursive: true });
    return await open(path);
  } catch (error) {
    return await fail(`${what}（${path}）：${(error as Error).message}`, hint);
  }
}

// 推给面板的实时事件：在下面建，只在开网页服务时有，没有时不推
let events: Events | undefined;
const push: Push = (event, data) => events?.broadcast(event, data);

// 失败以后暂停着的模型来源（所有会话、各种用途共用）；变了就推给面板
const sourcePauses = createSourcePauses({
  settings,
  onChange: () => push('model-sources', modelSourcesStatus(settings.modelSources(), sourcePauses)),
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

// 服务层（ADR-0014）：总是有，请求经防内网的安全请求。安装着的服务由工具箱换（见下文）：一个服务都没安装时服务层里没有服务，
// 没有读文档、调服务、试跑监听、查动态四个工具，也建不了监听任务；以前建的监听任务留着，照「服务未安装」的查不到处理
const requester = createRequester();
closers.push(() => requester.close());
components.provide('requester', requester);
const serviceLayer = createServiceLayer({
  feeds: requestCounts,
  requester,
  logger,
  secrets: credentialSecrets.list,
});

// 哪些会话该用合并后的那份记忆（ADR-0042）、哪些会话给位置（ADR-0041）照此刻设置里的 owner
const owner = () => settings.values().LUOLI_TELEGRAM_OWNER;

const storage = await openDb('打开数据库失败', config.dbPath, (path) =>
  openSqliteStorage(path, { sharesMemory: memorySharing(owner) }),
);
closers.push(() => storage.close());
saveSourceNames({ settings, storage, logger });

// 网页面板自己的状态，下面打开，在插件安装以后才有
let webState: WebState | undefined;
// 包过一层的存储：写入以后经总线通知，推给面板（relayChanges，在插件安装以后才建，这之前的写入不推，还没有面板连着）、更新
// 检索历史消息的索引、看任务要不要生成标题都从那里来。Telegram 前端、会话管理、任务、记忆都用这一份
const observed = observeStorage(storage, (change) =>
  components.bus.emit('storage:changed', change),
);
components.provide('storage', observed);
const fileStore = openFileStore(config.filesDir);
components.provide('fileStore', fileStore);

// 模型：各种用途此刻用哪几家来源。模型对象按地址、key、模型缓存，变了才重建；provider 的 fetch 是固定的一个，每次请求时看请求
// 记录那一层在不在、此刻开没开
const recordedFetch = modelFetchOf(slots);
const modelOf = modelCache((options) => createModel({ ...options, fetch: recordedFetch }));
// 通过 Files API 发送图片（核心的 file-refs.ts）：来源的开关开着时按它的接口、保留时间建上传，回复和写描述共用；文件 id
// 记在主库里。上传的请求不进请求记录（不在一次请求的说明里，请求体也不是文字）
const uploadsOf = fileUploadsCache((options) =>
  createFileUploads({ ...options, storage: observed, fetch: recordedFetch, logger }),
);
// 每次模型调用用哪几家来源、先后怎么排；哪一家失败了要暂停，所有会话、各种用途共用
const sourcesFor = createSourceLists({ settings, modelOf, uploadsOf, pauses: sourcePauses });
const captionSettings = captionSource(settings, sourcesFor);
components.provide('captionSettings', captionSettings);
const mergeSettings = mergeSource(settings, sourcesFor);
components.provide('mergeSettings', mergeSettings);
components.provide('push', push);

// 投递文件（ADR-0024）：按会话所在的平台交给登记的投递方。网页会话的存进文件存储；Telegram 的在连上以后登记（没启动时
// Telegram 会话里两个发送工具以内部错误结束），文件不存；CLI 会话两个工具一开始就报错
const deliveries = createDeliveries();
deliveries.register('web', createWebDeliverer({ fileStore }));
components.provide('deliveries', deliveries);

// 会话管理要等工具箱（插件装好以后）才建：任务服务写事件时等它
let sessionsReady!: (sessions: Sessions) => void;
const sessionsBuilt = new Promise<Sessions>((resolve) => (sessionsReady = resolve));

// 下面三块要在插件安装之前就绪（ADR-0030）：插件的 apply 里就能经 ctx 读写会话、建任务、记记忆，不用等

// ─── 监听的库 ───
// feeds.db：每天的请求数，监听的来源、动态、谁在盯。总是有
{
  const { defer } = components.toolsFor('feeds');
  const feeds = await openDb('打开 feeds.db 失败', config.feedsDbPath, openFeedsDb);
  defer(() => feeds.close());
  defer(slots.requestCounts.register(feeds));
  components.provide('feeds', feeds);
}

// ─── 任务 ───
// 建、列出、改、取消，定时器（ADR-0010）。事件写进会话管理里的会话，任务的写入经包过的存储推给面板。到点交给会话所在平台的前端
// （见 entrances.ts）。监听的引擎（ADR-0014）总是有：每次检查以后把监听任务的新样子推给面板；没有监听任务时它什么都不做
{
  const { bus, quiesce, run, defer } = components.toolsFor('tasks');
  const service = createTaskService({
    storage: observed,
    open: async (conversationId) => (await sessionsBuilt).open(conversationId),
    openReady: sessionsBuilt,
    onEvent: (task, event) => bus.emit('task:event', { task, event }),
    logger,
    monitors: {
      layer: serviceLayer,
      feeds: components.get('feeds')!,
      notify: ({ id, conversationId }) => bus.emit('task:changed', { conversationId, taskId: id }),
      dispatching: canDispatch(settings, () => components.get('workers') !== undefined),
    },
  });
  components.provide('tasks', service);
  defer(slots.views.monitors.register(service));
  defer(slots.entrances.connect(service));
  defer(slots.timeZoneChanged.register(service.timeZoneChanged));
  // 有服务刚装上、换了凭据：监听的引擎把它的来源马上查一次
  bus.on('services:changed', ({ recheck }) =>
    service
      .servicesChanged(recheck)
      .catch((error: unknown) =>
        logger.error({ error: (error as Error).message }, 'monitor.services_changed_failed'),
      ),
  );
  // 先处理停机期间错过的、正好到点的任务，再盯着最近的下次到点；监听的引擎对账、开始查
  run(() => service.start());
  // 停掉定时器和监听的引擎：不再有新的到点、新的检查（进行中的请求中止，正在处理的那次做完，事件写进会话）
  quiesce(() => service.stop());
}

// ─── 记忆 ───
// 洛璃的三个工具和面板的接口都经过它（ADR-0019），规矩（上限、重复、留底、撤销）在它里面。写入经包过的存储，记忆变了推 memory 事件
{
  const { quiesce, run, defer } = components.toolsFor('memories');
  const service = createMemoryService({
    storage: observed,
    logger,
    active: replyActive,
    owner,
    groups: () => settings.values().LUOLI_TELEGRAM_CHATS,
  });
  // 合并往事：一个会话同时只有一次（定时的和面板的「合并往事」共用）。每次合并开始时取设置、读提示词；模型调用、工具调用记在那个
  // 会话下（经包过的存储，推给面板）。开始、结束推 merge_start、merge_end（面板据此显示「合并中…」）。合并后的那份的整理
  // （ADR-0042）也在这里，开始、结束推 memory_sharing
  const merging = createMemoryMerging({
    storage: observed,
    service,
    prompts,
    settings: mergeSettings,
    fileStore,
    logger,
    notify: mergeNotifier(push),
    enabled: () => settings.values().LUOLI_MEMORY,
  });
  components.provide('memories', { ...service, merging });
  defer(slots.relatedMemories.register(() => service.shared.fromGroups()));
  // owner 清空、换了人时，原来的私聊不再用合并后的那份记忆；没有运行时改的，现在对一遍（插件、前端都还没有起来）
  await followMemoryOwner({ settings, shared: service.shared, logger });
  // 装上以后第一次启动：几个会话的记忆自动合并成一份（ADR-0042）。这时插件、接口、前端都没有起来，没有别的会动记忆
  await joinMemoriesAtStart({ settings, shared: service.shared, logger });
  run(() => {
    // 留底满 30 天清掉：现在清一次，之后每 24 小时清一次；开关关着时照样清。退出时正在清的那一次做完
    const pruning = startBackupPruning({ storage, logger });
    quiesce(() => pruning.stop());
    // 几个会话的记忆合并以后还没整理过的，请求一次模型整理重复的（ADR-0042），在后台做，不等
    const tidied = merging.tidy().done;
    // 定时合并往事：每天 04:00 一次；今天的 04:00 已过、今天还没做过时，启动以后补做一次（不挡启动），排在上面的整理后面。到点时
    // 看记忆的总开关和定期合并的开关
    const schedule = startMemoryMergeSchedule({
      storage: observed,
      merging,
      enabled: mergeEnabled(settings),
      logger,
      after: tidied,
    });
    quiesce(() => schedule.stop());
  });
  // 进行中的合并、整理（定时的、手动的）中止
  quiesce(() => merging.close());
}

// 插件经 ctx 用的存储、任务、记忆（ADR-0030）。web.db 里的标题在网页状态打开以后才有
coreReady({
  storage: observed,
  tasks: () => components.outcome('tasks'),
  memories: () => components.outcome('memories'),
  webTitle: (conversationId) => webState?.title(conversationId),
});
// 任务、监听的事件写进会话以后通知插件
components.bus.on('task:event', ({ task, event }) => host.extensions.eventWritten(task, event));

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
// 不装，各提示一行）和工具：插件的工具（缺凭据的不装，各提示一行）、读文档与调服务（安装着服务时），然后是各组件
// 声明的，照组件清单的先后。运行中改了插件的项以后照当时的设置重新算（见下文），每次回复、摘要开始时经
// 设置来源取此刻的清单；开关关着的、组件没启动的这次回复不给（见 conversationSource）。组件给出的东西工具执行时才取。
// 插件运行中会变（ADR-0030）：工具箱跟着宿主重建（见 plugin-host/toolkit.ts）。插件的工具执行时拿到的设置项此刻
// 的值和每天的计数（ADR-0023；计数和服务的请求数同记在 feeds.db）也跟着重建。启动时这一次查元文档（不管有没有
// 服务）
const toolkit = createToolkit({
  settings,
  env: process.env,
  layer: serviceLayer,
  secrets: credentialSecrets,
  counts: slots.requestCounts.current,
  logger,
  report: (line) => console.error(redact(line)),
  components: componentList,
  given,
  canSendTo: (platform) => canSendTo(deliveries, platform),
  define: (catalog) => syncSettings(catalog),
});
const firstBuild = await toolkit.rebuild(host.plugins(), { strict: true });
if (!firstBuild.ok) await fail(firstBuild.error);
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
    installed: serviceLayer.services,
    credentials: toolkit.toolbox().credentials,
    limits: toolkit.toolbox().limits,
    enabled: toolkit.toolbox().enabled,
    requestsToday: (name) => serviceLayer.requestsToday(name),
  });

// ─── 位置 ───
// 收下手机上报的点（ADR-0041），管标记的地点和上报的间隔，在用户自己的会话里告诉她用户在哪。上报从网页的接口进来，所以只在开着
// 网页服务时有
if (config.web) {
  const { bus, run, defer } = components.toolsFor('location');
  const db = await openDb('打开 location.db 失败', config.web.locationDbPath, openLocationDb);
  defer(() => db.close());
  const service = createLocationService({
    db,
    notify: () => push('location', {}),
    askPhone: (id) => events?.askLocation({ id }) ?? false,
    city: qweatherCity(serviceLayer),
    address: (at, signal) => host.extensions.address(at, signal),
    owner,
    toolEnabled: (tool) => toolkit.toolbox().toolEnabled(tool),
    storage,
    logger,
  });
  defer(() => service.stop());
  components.provide('location', service);
  defer(
    slots.replyTail.location.register({
      tail: ({ place }, tools) => place && service.tail(place, tools),
      estimate: ({ place }, tools) => place && service.estimate(place, tools),
    }),
  );
  // 丢掉她查历史位置时查到的地名
  bus.on('reply:end', ({ conversationId }) => service.replyEnded(conversationId));
  // 满 30 天的点清一次，之后每天清一次；改过的上报间隔接着等它到时
  run(() => service.start());
} else components.without('location');

// ─── 请求记录 ───
// 每次发给模型的请求原样记下（ADR-0008）。运行中跟着设置开、关、改保留天数（ADR-0016）：要打开时先打开再存设置，打不开就不存
{
  const { defer } = components.toolsFor('requests');
  const { LUOLI_REQUEST_LOG: enabled, LUOLI_REQUEST_LOG_DAYS: retentionDays } = settings.values();
  let logging: ReturnType<typeof openRequestLogging>;
  try {
    logging = openRequestLogging({
      path: config.requestsDbPath,
      state: { enabled, retentionDays },
      fileStore,
      logger,
      secrets,
    });
  } catch (error) {
    await fail((error as Error).message);
    throw error;
  }
  // 已经开始记的写完再关
  defer(() => logging.close());
  defer(followRequestLog(settings, logging));
  defer(slots.modelFetch.register(logging.fetch));
  components.provide('requests', undefined);
}

// ─── 发送文件 ───
// 两个工具（ADR-0024）：下载经上面那个请求器（跟随跳转），交给会话所在平台的投递方；worker 存的文件在 worker-files/，凭编号发
{
  components.provide('sendFiles', {
    requester,
    deliveries,
    platformOf: async (conversationId) =>
      (await storage.overview(conversationId, { textChars: 0 }))?.platform,
    get saved() {
      return slots.savedFiles.current();
    },
  });
}

// ─── 底座：网页面板的数据、会话管理、网页对话 ───

// 网页面板自己的状态（已读位置），只在开网页服务时打开。第一次建立时，现有会话以当时最后一条
// 消息为已读，升到网页会话也算未读的那一版时，现有的网页会话也这样；打不开时退出
if (config.web) {
  const opened = await openDb('打开网页状态库失败', config.web.dbPath, (path) =>
    openWebState(path, (platform) => lastSeqs(storage, platform)),
  );
  webState = opened;
  closers.push(() => opened.close());
  components.provide('webState', opened);
} else {
  components.without('webState');
}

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
  broadcast: (event) => push('live', event),
  logger,
  lastReply,
  redact,
  summarize,
  titleOf: (task) => slots.views.gists.current()?.titleOf(task),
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
if (config.web) {
  events = createEvents({
    hello: () => ({
      ...status.status(),
      live: live.snapshot(),
      workers: slots.views.workers.current()?.running() ?? [],
    }),
    logger,
  });
}
// 白名单里 id 的名称：Telegram 会话的标题，用到时现读
const names = () => telegramNames(storage, logger);
// 设置改了，经总线通知组件
settings.subscribe(({ changed, restored }) =>
  components.bus.emit('settings:changed', { names: [...changed, ...restored] }),
);
// 改了插件的项（ADR-0023）：工具箱照当时的设置重新算服务和工具的安装情况，监听的引擎把刚装上的服务的
// 来源马上查一次；只改了工具的开关时不用重算（开关在每次回复开始时现取）。要登记在推 settings 事件之前
// （事件里带的工具、服务的情况要是新的）
// 改了「已安装」、Config 里的项时插件已经重新安装过（见 settings.addApplier），工具箱等它通知以后重建（见下文）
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
      components.bus.emit('services:changed', { recheck });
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
  components.bus.emit('plugins:changed', {});
  const result = await toolkit.rebuild(host.plugins(), { strict: false });
  if (!result.ok) {
    logger.error({ error: redact(result.error) }, 'plugins.rebuild_failed');
    return;
  }
  if (result.installed.length > 0) components.bus.emit('services:changed', { recheck: [] });
  push('settings', {
    items: settingItems(settings, await names(), host.statuses),
    modelSources: modelSourcesView(settings.modelSources(), sourcePauses),
    tools: toolRows(),
    services: serviceRows(),
    ...pluginsNow(),
  });
});
const views = webState && createViews({ storage, fileStore, webState, summarize, slots, redact });
const relay =
  views && events ? relayChanges({ views, events, bus: components.bus, logger }) : undefined;
// 改了时区（ADR-0034）：修改生效时设进程的时区、记一行日志，再让任务服务在它那一串里重算周期任务的下次到点，之后推一次
// 今天的汇总和任务
followTimeZone({
  settings,
  control: timeZone,
  logger,
  changed: () => {
    const recalculated = slots.timeZoneChanged.current()?.() ?? Promise.resolve();
    void recalculated.then(() => relay?.timeZoneChanged());
  },
});

// 会话管理：所有会话对象都从这里取，同一个会话只有一个。回复类的设置经设置来源交给核心：一次回复、
// 一次摘要开始时取当时的一份（连同此刻的工具清单，ADR-0023），分段的四项用到时现取（ADR-0016）。
// 回复的排版说明按会话所在的平台给，Telegram 的富文本开关同样用到时现取（ADR-0020）
const conversationSettings = conversationSource(settings, sourcesFor, (conversation) =>
  toolkit.toolbox().forReply(conversation),
);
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
  slots,
  bus: components.bus,
});
sessions.onReply(live.listener);
// 回复结束时通知插件
sessions.onReply(host.extensions.replyListener);
closeSessions = sessions.close;
sessionsReady(sessions);

// 概括（核心的 gist.ts）：会话的标题（标题那个组件）、任务的标题、worker 的标题和摘要（标题摘要那一块），合用一个队
const gistQueue = createGistQueue();
const gistSettings = gistSource(settings, sourcesFor);
components.provide('gistQueue', gistQueue);
components.provide('gistSettings', gistSettings);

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
  slots.entrances.register('web', { deliver: (due) => webChats.due(due), accepts: () => true });
}

// ─── 联系人名单 ───
// Telegram 白名单外的人和群（ADR-0043）：只在开着网页服务时记，没开时没有地方看
if (webState) {
  const { defer } = components.toolsFor('contacts');
  const service = createContacts({
    store: webState.contacts,
    avatars: () => components.get('avatars'),
    logger,
  });
  components.provide('contacts', service);
  defer(slots.views.contacts.register(service));
} else components.without('contacts');

// ─── 图片描述 ───
// 核心的 captions.ts：一个进程一个队列，所有会话共用。用哪几家来源、开关、重试次数用到时现取；描述存在主库里（经包过的存储：模型
// 调用记在要这张图的会话下，推给面板）
{
  const { bus, run, drain, defer } = components.toolsFor('captions');
  const captioner = createCaptioner({
    storage: observed,
    fileStore,
    prompts,
    settings: captionSettings,
    logger,
    // 一张图离开了队列（写好、写不出，或没有结果）：推它此刻的描述给面板（看图层开着时当场换上）
    onSettled: (url) => bus.emit('image:settled', { url }),
  });
  // 队列不再接新的，正在写的中止
  drain(() => captioner.close());
  defer(slots.captionQueue.register(captioner));
  const backfill = (reason: 'startup' | 'switch') =>
    backfillCaptions({ storage: observed, captioner, logger, reason });
  // 图像描述生成从关拨到开：照启动时的做法补写一遍
  defer(followCaptionSwitch(settings, () => backfill('switch')));
  // 各会话当前段里还缺描述的图放进描述的队列（每次启动都查一遍）
  run(() => backfill('startup'));
  // 查看原图：按编号在会话里找图、读原图；一次回复看过几张记在这一份里（工具清单重建了也接着用）
  components.provide('captions', {
    originals: { storage, fileStore, viewed: createViewedImages(replyActive) },
  });
}

// ─── worker、标题摘要 ───
// 两边互相要，合成一块：标题摘要读 workers.db，worker 派出、做完时直接告诉它
{
  const worker = components.toolsFor('workers');
  // 转到后台的记在 workers.db，做完经任务写事件、叫她来说。总是有
  const db = await openDb('打开 workers.db 失败', config.workersDbPath, openWorkersDb);
  worker.defer(() => db.close());

  // 标题摘要：任务的标题、worker 的标题和摘要。存在 web.db 里，所以只在开着网页服务时有
  let gists: ReturnType<typeof createGists> | undefined;
  if (webState) {
    const { bus, run, drain, defer } = components.toolsFor('gists');
    const service = createGists({
      store: webState.gists,
      storage: observed,
      workersDb: db,
      prompts,
      settings: gistSettings,
      queue: gistQueue,
      logger,
      taskTitled: (task) => bus.emit('task:changed', task),
      previewChanged: (conversationId) => bus.emit('conversation:changed', { conversationId }),
      workerChanged: (ref) => workers.panel.titled(ref),
    });
    gists = service;
    components.provide('gists', service);
    defer(slots.views.gists.register(service));
    bus.on('storage:changed', (change) => {
      if (change.type === 'task') service.taskChanged(change.taskId);
    });
    // 还在进行、还没有标题的任务，上次没生成完的 worker 的标题和摘要，在后台补上
    run(() => service.start());
    // 正在生成的中止
    drain(() => service.close());
  } else components.without('gists');

  // worker：和会话用同一个设置来源（模型来源照 worker 的排）、提示词、文件存储；记账经包过的存储，推给面板
  const savedFiles = createSavedFiles({ dir: config.workerFilesDir, db, logger });
  worker.defer(slots.savedFiles.register(savedFiles));
  const workers = createWorkers({
    storage: observed,
    db,
    tasks: () => components.get('tasks')!,
    prompts,
    settings: workerSource(conversationSettings, sourcesFor),
    fileStore,
    captions: captionQueueOf(slots),
    saved: savedFiles,
    sendFiles: () => components.get('sendFiles')!,
    toolCatalog: toolkit.catalog,
    redact,
    summarize,
    broadcast: (row) => push('worker', row),
    gists,
    logger,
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
  // 一次回复派出的 worker 要等它结束了才来说
  worker.defer(sessions.onReply(workers.replyListener));
  // 会话移出白名单时，那里在后台执行的 worker 停掉（设置改了就看一遍）
  worker.defer(settings.subscribe(() => void workers.settingsChanged()));
  // 上次运行没做完的作废，连同做完了还没说的，叫她说一声；很久以前的记录清掉，之后每天清一次
  worker.run(() => workers.start());
  // 后台执行的中止，下次启动时说作废；不再写它们的事件
  worker.quiesce(() => workers.close());
  // 中止的（后台的、跟着回复的）记完账
  worker.drain(async (sessionsClosed) => {
    await sessionsClosed;
    await workers.settled();
  });
}

// ─── Telegram ───
// 在后台连，别的都不等它：连不上时一直重试，终端只说一次。连上以后才接上到点的入口、投递方、插件的 ctx.telegram，在那之前它的会话里
// 到点的先放着，放着的 worker 这时说
if (config.telegram) {
  const { telegram: telegramConfig, telegramDbPath } = config;
  const { bus, quiesce, run, drain, defer } = components.toolsFor('telegram');
  // telegram.db：没下载到、等着补的图片，存过的贴纸
  const db = await openDb(
    '打开 telegram.db 失败',
    telegramDbPath,
    openTelegramDb,
    '可将该文件（连同 -wal、-shm）移至他处后重新启动，不影响历史消息：其中仅有等待重新下载的图片和贴纸的下载记录',
  );
  defer(() => db.close());
  components.provide('telegram', undefined);
  slots.entrances.expect('telegram');

  /** 连上以后才有 */
  let telegram: Awaited<ReturnType<typeof startTelegramFrontend>> | undefined;
  /** 有了结果（连上、被中止、起不来）以后兑现 */
  let connected: Promise<void> | undefined;
  const connecting = new AbortController();

  const connect = async () => {
    const avatars = components.get('avatars');
    const contacts = components.get('contacts');
    try {
      telegram = await startTelegramFrontend({
        config: telegramConfig,
        sessions,
        storage: observed,
        db,
        fileStore,
        logger,
        live,
        status,
        events,
        entrances: slots.entrances,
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
      // token 不对等：照正常退出收尾，退出码 1
      console.error(redact(`Telegram 启动失败：${(error as Error).message}`));
      // 不等它：退出时要等这里先有结果
      void stop(1);
      return;
    }
    defer(telegram.detach);
    // 插件经 ctx.telegram 发消息（ADR-0030），登录通知也用它
    defer(slots.telegram.register(telegram.bot));
    // 插件的指令可能变了：指令菜单 1 秒内没再变就重新登记（和上次一样时不登记）
    bus.on('plugins:changed', telegram.commandsChanged);
    if (stopping) return;
    components.get('workers')?.entranceReady();
    console.log('Telegram bot 已启动');
  };
  run(() => {
    connected = connect();
    return connected;
  });
  // 还没连上的不再试。群里的确认按钮不再收点击；已经点了、正在执行的做完，结果要写进会话
  quiesce(() => {
    connecting.abort();
    return telegram?.closeConfirmations();
  });
  // 不再开始新的一轮，进行中的回复照它的做法等完或中止
  drain(async () => {
    await connected;
    await telegram?.stop();
  });
} else components.without('telegram');

// ─── 启动 ───

// 组件启动好了再收请求、连 Telegram；启动慢的不一直等，启动好以后再接上
await components.settled();

// 先开网页服务：端口被占用时，在连 Telegram 之前就退出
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
    telegram: slots.telegram.current,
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
    fileStore,
    settings: {
      read: () =>
        settingsResponse({
          settings,
          startup,
          tools: toolRows,
          toolGroups: toolkit.catalog().groupsNow(),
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
              reply: toolkit.toolbox().forReply({ platform: 'web' }),
              installed: toolkit.toolbox().installed(),
              catalog: toolkit.catalog(),
              ...((await components.get('memories')?.shared.state())?.joined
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
      // 检索历史消息：索引的状态（检索的组件没启动时没有）、向量服务的测试连接（通了时后台的计算立刻重来）
      history: {
        status: () => {
          const now = components.get('history')?.index.vectors.status();
          return now ? { available: true, ...now } : { available: false };
        },
        test: createEmbeddingTest({ secrets, embed: createEmbed(), describe: describeFailure }),
        tested: () => components.get('history')?.index.vectors.retryNow(),
      },
      // 测试凭据（ADR-0023）：服务照送来的凭据临时准备一个，经服务层请求它声明的测试接口；工具调它声明的 run
      // 插件会变（ADR-0030）：每次照此刻的插件建
      probe: (request) =>
        createProbe({
          plugins: toolkit.plugins(),
          tools: toolkit.catalog().entries.map(({ name }) => name),
          settings,
          env: process.env,
          layer: serviceLayer,
          secrets: credentialSecrets,
          logger,
          extras: toolkit.extras(),
        })(request),
      closing: () => stopping,
    },
    prompts: {
      store: promptStore,
      notify: (item) => push('prompts', item),
      closing: () => stopping,
    },
    logs: { file: logFile, redact },
    // 插件的指令（CLI 用）
    commands: {
      commands: host.commands,
      closing: () => stopping,
      platformOf: async (conversationId) =>
        (await storage.overview(conversationId, { textChars: 0 }))?.platform,
    },
    components: { list: componentList, given, settings, closing: () => stopping },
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
    await fail(`写入 CLI 的令牌文件失败（${resolve(cliTokenPath)}）：${(error as Error).message}`);
  }
  logger.info({ port }, 'web.start');
}

// 占住端口了：组件里会改数据、会发请求的事从这时起才做，照各块的先后开始，都不等
components.run();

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

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());

/**
 * 退出。组件分三段停（ADR-0049），各段的上限在 components/host.ts；到上限只记日志，接着往下走。最坏要多久见 deploy/luoli.service，
 * 改了这里的先后、各段的上限要跟着改那里
 */
async function stop(exitCode = 0): Promise<void> {
  // 第二次按 Ctrl+C 时直接退出
  if (stopping) process.exit(1);
  stopping = true;
  console.log('正在退出……');
  // 正在执行的插件指令中止，之后的不再执行；回复前不再问插件，插件的定时器不再触发、正在 sleep 的中止
  host.commands.close();
  host.extensions.close();
  // 第一段：不再接新的工作，手上正在做的那一件做完。要写进会话的得在这里写完：会话管理一开始关，就不再打开会话。以后统一的事件入口
  // （ADR-0050）也在这一段之后、下面关会话之前等它写完
  await components.quiesce();
  // 不再接新连接；开着的连接留到最后，期间面板还连着
  web?.listener.stopListening();
  // 网页会话不再接新消息，排队的补回复取消
  chats?.close();
  // 第二段：等进行中的工作收尾。进行中的回复等完或中止，再关闭各会话，和 Telegram 那边的宽限期一起等，不另加一段
  const sessionsClosed = closeSessions();
  await Promise.all([sessionsClosed, components.drain(sessionsClosed)]);
  // 网页里中止的回复：abort 段写进响应再断开，网页显示「已中止」
  await chats?.settled();
  // 已经发生的写入，事件推完再断开面板
  await relay?.settled();
  await web?.events.close();
  await web?.listener.close();
  // 插件：会话都关了，不会再有工具调用；不再重新加载，卸载全部插件（关掉它们的请求器等）
  pluginWatcher?.close();
  await host.dispose();
  // 进行中的设置修改做完：可能正在开、关请求记录
  await settings.settled();
  // 第三段：撤掉登记、关各自的库。放在这么后面，是因为在这之前还会用到它们：最后几条消息的事件、断开之前的请求要读（如行里的头像），
  // 插件的回调要到卸载完才停
  await components.stop();
  await closeFoundation();
  logger.info({}, 'service.stop');
  process.exit(exitCode);
}

/** 启动失败：说一句（hint 是另起一行的补充），照退出的三段收掉已经建好的，退出码 1。会话不等宽限期，插件不卸载 */
async function fail(message: string, hint?: string): Promise<never> {
  console.error(redact(message));
  if (hint) console.error(hint);
  // 第一段要最先开始：它一开始，还没启动的组件就不再启动，不会再去打开自己的库
  const quiet = components.quiesce();
  await web?.events.close();
  await web?.listener.close();
  await quiet;
  const sessionsClosed = closeSessions(0);
  await Promise.all([sessionsClosed, components.drain(sessionsClosed)]);
  await components.stop();
  await closeFoundation();
  process.exit(1);
}

async function closeFoundation(): Promise<void> {
  for (const close of closers.toReversed()) await close();
}
