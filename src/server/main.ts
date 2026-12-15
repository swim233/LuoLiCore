import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { plugins } from '../../plugins/index.js';
import {
  builtinPromptsDir,
  createModel,
  createPromptFiles,
  createSecrets,
  openFileStore,
  openSqliteStorage,
  type RecentReply,
  type Storage,
} from '../core/index.js';
import { createRequester, type Requester } from '../net/index.js';
import { createLogger } from '../shared/logger.js';
import { openRequestLogging, type RequestLogging } from '../shared/request-log.js';
import type { startTelegram } from '../telegram/app.js';
import { createApp } from './app.js';
import { createAvatars } from './avatars.js';
import { createChats, type Chats } from './chat.js';
import { loadServerConfig, migrateSettingsFile } from './config.js';
import { createCredentialSecrets, trackCredentials } from './credentials.js';
import { createEvents, type Events } from './events.js';
import { hostname, listen, type Listener } from './listen.js';
import { createLive } from './live.js';
import { openFeedsDb, type FeedsDb } from './feeds-db.js';
import { startBackupPruning } from './memories/prune.js';
import { createMemoryService } from './memories/service.js';
import { observeStorage } from './observed-storage.js';
import { isBuilt, notBuiltText, webDist } from './pages.js';
import { startPlugins } from './plugin-start.js';
import { checkPlugins } from './plugins.js';
import { createPromptStore } from './prompts.js';
import { relayChanges } from './relay.js';
import { createDeliveries, createWebDeliverer } from './send-files/deliver.js';
import type { SendFilesDeps } from './send-files/tools.js';
import { createServiceLayer, type ServiceLayer } from './services/layer.js';
import { createSessions } from './sessions.js';
import { announceSettings } from './settings/announce.js';
import { toolSwitchDefinitions } from './settings/plugin-settings.js';
import { createConnectionTest } from './settings/connection.js';
import { createProbe } from './settings/probe.js';
import { createPluginToolExtras } from './plugin-tools.js';
import {
  conversationSource,
  followRequestLog,
  modelCache,
  replyFormats,
  trackApiKeys,
} from './settings/runtime.js';
import {
  describeServices,
  describeTools,
  monitorTaskCounts,
  settingsResponse,
  toolDescriptions,
  telegramNames,
  toolUsage,
} from './settings/view.js';
import { createStatus } from './status.js';
import { createTaskService } from './tasks/service.js';
import { startTelegramFrontend } from './telegram.js';
import { createToolBox, createToolCatalog } from './toolbox.js';
import { serverTimeZone, startOfDay } from './today.js';
import { toolSummaries } from './tool-summary.js';
import { createViews } from './views.js';
import { openWebState, type WebState } from './web-state.js';

// 洛璃服务（ADR-0009）：一个进程里有核心的各个会话、Telegram 前端（设了 token 时）与网页服务

// 插件清单的声明（ADR-0014、ADR-0023）：插件名、凭据和设置项、服务的声明。有误时一次列全，退出。
// 插件的项（凭据、插件的设置项、服务自动有的三项：开关和两项限制）并进设置的那张表
const pluginCheck = checkPlugins(plugins);
if (!pluginCheck.ok) {
  console.error(pluginCheck.error);
  process.exit(1);
}

// 全部可能出现的工具（ADR-0023）：每个工具一个开关（LUOLI_TOOL_*），也并进设置的那张表；工具的组、历史的
// 呈现、显示名都照它。工具有误、监听的元文档有误时退出。服务层、任务服务、记忆的服务、发送文件要的东西都在
// 工具执行时才取
const builtCatalog = createToolCatalog({
  plugins,
  layer: () => services.layer,
  tasks: () => taskService,
  memories: () => memoryService,
  sendFiles: () => sendFiles,
});
if (!builtCatalog.ok) {
  console.error(builtCatalog.error);
  process.exit(1);
}
const toolCatalog = builtCatalog.catalog;

// 配置：设置（ADR-0016）由默认值、环境变量、设置文件三层合并（插件的项、工具的开关也是），启动项只来自
// 环境变量。有误时一次列全、不带任何值，退出。设置文件里插件的项在各自的块里（ADR-0030），清单里没有的插件的块
// 原样留着；文件是老的写法时照新的写法写一次
const parsed = loadServerConfig(process.env, {
  pluginSettings: [...pluginCheck.settings, ...toolSwitchDefinitions(toolCatalog.entries)],
  plugins: plugins.map((plugin) => plugin.name),
});
if (!parsed.ok) {
  console.error(parsed.error);
  process.exit(1);
}
const { config, settings, startup } = parsed;
for (const line of parsed.notices) console.error(line);
if (parsed.migrate) console.error(await migrateSettingsFile(settings));
const startedAt = new Date();
// 要抹掉的秘密只记在这一处（ADR-0016）：Bot token，加上这次运行里见过的每一把 API key（启动时设置文件里、
// 环境变量里的，运行中每次改成的、测试连接时送来的），只增不减。写日志之前、发给面板和 CLI 的出错文字、
// 请求记录里的错误体、测试连接的失败原因、打到终端的话都按它此刻记着的抹
const secrets = createSecrets([config.telegram?.token]);
trackApiKeys(settings, secrets);
// 插件的凭据（ADR-0023）同样只增不减：启动时的、运行中改成的（写设置文件之前就记）、换掉的旧值、由文件读来的
// 内容、由凭据算出的主机名。服务层交出去的文字照全部抹；够长的另记进上面那一份，日志、出错文字里也抹
const credentialSecrets = createCredentialSecrets((value) => secrets.add(value));
trackCredentials(settings, credentialSecrets);
const redact = secrets.redact;
// 日志每行带的 host 跟着当前的模型地址
const logger = createLogger({ baseURL: () => settings.values().LUOLI_BASE_URL!, redact });

if (!config.telegram) console.error('没有设置 LUOLI_TELEGRAM_TOKEN，不启动 Telegram');

// 插件的启动钩子（ADR-0025）：每个插件查自己运行要的东西（抓取网页查本机的 obscura 和 bwrap），给自己的设置项报
// 一行状态（经设置的接口带给面板），要提示的话 stderr 与日志各一行；钩子出错、超时只是这个插件没有状态。
// 退出时中止
const pluginsStopping = new AbortController();
const pluginStatuses = await startPlugins({
  plugins,
  logger,
  signal: pluginsStopping.signal,
  report: (line) => console.error(line),
  redact,
});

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
const requester: Requester = createRequester();
const services: { layer: ServiceLayer; feeds: FeedsDb; requester: Requester } = {
  layer: createServiceLayer({ feeds, requester, logger, secrets: credentialSecrets.list }),
  feeds,
  requester,
};

// 工具箱（ADR-0014、ADR-0023）：照合并好的设置装上插件声明的服务（开关关着的、缺凭据的不装，各提示一行；
// 凭据齐了检查不过时退出）和工具：插件的工具（缺凭据的不装，各提示一行）、读文档与调服务（安装着服务时）、
// 任务工具（ADR-0010）、试跑监听与查动态（安装着服务时，ADR-0014）、记忆的三个工具（ADR-0019）、发送文件的
// 两个工具（ADR-0024），按这个顺序。运行中改了插件的项以后照当时的设置重新算（见下文），每次回复、摘要开始时经设置来源取此刻的清单；
// 开关关着的工具、记忆的开关关着时的三个工具这次回复不给（见 conversationSource）。任务服务、记忆的服务
// 要等包过一层的存储建好才有（见下文），工具执行时才取它
// 插件的工具执行时拿到的设置项此刻的值和每天的计数（ADR-0023；计数和服务的请求数同记在 feeds.db）
const toolExtras = createPluginToolExtras({ plugins, settings, feeds });
const built = createToolBox({
  plugins,
  catalog: toolCatalog,
  settings,
  extras: toolExtras,
  env: process.env,
  layer: services.layer,
  secrets: credentialSecrets,
  logger,
  report: (line) => console.error(line),
});
if (!built.ok) {
  console.error(redact(built.error));
  process.exit(1);
}
const toolbox = built.toolbox;
// 保存之前一个服务的凭据一起检查（ADR-0023）：检查不过整个修改不存
settings.addCheck(toolbox.check);

// 设置的接口里列出的工具和服务（开关、装没装上、缺哪些凭据、今天的请求数），每次取此刻的
const toolRows = () =>
  describeTools({
    catalog: toolCatalog,
    installed: toolbox.installed(),
    skipped: toolbox.skippedTools(),
    enabled: toolbox.toolEnabled,
  });
const serviceRows = () =>
  describeServices({
    plugins,
    installed: services.layer.services,
    credentials: toolbox.credentials,
    limits: toolbox.limits,
    enabled: toolbox.enabled,
    requestsToday: (name) => services.layer.requestsToday(name),
  });

let storage: Storage;
try {
  mkdirSync(dirname(config.dbPath), { recursive: true });
  storage = openSqliteStorage(config.dbPath);
} catch (error) {
  console.error(`打开数据库失败（${config.dbPath}）：${(error as Error).message}`);
  process.exit(1);
}

const fileStore = openFileStore(config.filesDir);

// 发送文件的两个工具（ADR-0024）：下载经上面那个请求器（跟随跳转），投递按会话所在的平台交给登记的投递方。
// 网页会话的存进文件存储，在这里登记；Telegram 的在 Telegram 前端启动以后登记（没启动时 Telegram 会话里两个工具
// 以内部错误结束），文件不存；CLI 会话两个工具一开始就报错
const deliveries = createDeliveries();
deliveries.register('web', createWebDeliverer({ fileStore }));
const sendFiles: SendFilesDeps = {
  requester,
  deliveries,
  platformOf: async (conversationId) =>
    (await storage.overview(conversationId, { textChars: 0 }))?.platform,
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
// 消息为已读；打不开时退出
let webState: WebState | undefined;
if (config.web) {
  const { dbPath } = config.web;
  try {
    mkdirSync(dirname(dbPath), { recursive: true });
    webState = await openWebState(dbPath, async () =>
      (await storage.overviews({ textChars: 0 })).flatMap((overview) =>
        overview.last ? [[overview.id, overview.last.seq] as const] : [],
      ),
    );
  } catch (error) {
    console.error(`打开网页状态库失败（${dbPath}）：${(error as Error).message}`);
    await requestLogging.close();
    storage.close();
    process.exit(1);
  }
}

let telegram: Awaited<ReturnType<typeof startTelegram>> | undefined;

// 上次回复：启动时从数据库取，之后每次回复正常完成时更新
let lastReply: RecentReply | undefined;
try {
  lastReply = await storage.lastReply();
} catch (error) {
  logger.error({ error: (error as Error).message }, 'service.last_reply_failed');
}

// 「此刻」：旁听会话管理里的每次回复，转成 live 事件；记着进行中回复的现场
// 工具调用给界面看的一句话（工具定义里的摘要），整理消息与推实时事件时用
// 照全部可能出现的工具：卸下、停用的工具，历史里它的调用照旧显示
const summarize = toolSummaries(toolCatalog.tools);

const live = createLive({
  broadcast: (event) => events?.broadcast('live', event),
  logger,
  lastReply,
  redact,
  summarize,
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
  ? createEvents({ hello: () => ({ ...status.status(), live: live.snapshot() }), logger })
  : undefined;
// 白名单里 id 的名称：Telegram 会话的标题，用到时现读
const names = () => telegramNames(storage, logger);
// 改了插件的项（ADR-0023）：工具箱照当时的设置重新算服务和工具的安装情况，监听的引擎把刚装上的服务的
// 来源马上查一次；只改了工具的开关时不用重算（开关在每次回复开始时现取）。要登记在推 settings 事件之前
// （事件里带的工具、服务的情况要是新的）
settings.subscribe(({ changed, restored }) => {
  const keys = [...changed, ...restored];
  const touched = keys.map((name) => settings.catalog.pluginOf(name));
  if (!touched.some((definition) => definition && definition.owner.role !== 'tool')) return;
  try {
    const { installed, recheck } = toolbox.refresh(keys);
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
    statuses: pluginStatuses,
    logger,
  });
}
// 头像（面板用）：只在开着网页服务时有（记在 web.db 里）。Telegram 前端见到群、人时报告给它，它照规矩排队去取，
// 存进文件存储；显示的头像变了时推 avatar 事件（和对得上的会话的 conversation 事件）
const avatars =
  webState &&
  createAvatars({
    webState,
    fileStore,
    logger,
    onUpdate: (update) => relay?.onAvatar(update),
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
    ...(avatars ? { avatars } : {}),
  });
const relay = views && events && relayChanges({ views, events, logger });
const observed = relay ? observeStorage(storage, relay.onChange) : storage;

// 任务（ADR-0010）：建、列出、改、取消，定时器。事件写进会话管理里的会话，任务的写入经包过的存储推给面板。
// 到点交给会话所在平台的前端（网页会话在下面登记，Telegram 在它启动时登记）；定时器在所有前端都起来
// 之后才开始。监听的引擎（ADR-0014）总是有：来源、动态存在 feeds.db，每次检查以后把监听任务的新样子
// 推给面板；没有监听任务时它什么都不做
const taskService = createTaskService({
  storage: observed,
  open: (conversationId) => sessions.open(conversationId),
  logger,
  monitors: {
    layer: services.layer,
    feeds: services.feeds,
    notify: (task) =>
      relay?.onChange({ type: 'task', conversationId: task.conversationId, taskId: task.id }),
  },
});

// 记忆（ADR-0019）：洛璃的三个工具和面板的接口都经过它，规矩（上限、重复、留底、撤销）在它里面。
// 写入经包过的存储，记忆变了推 memory 事件
const memoryService = createMemoryService({ storage: observed, logger });

// 会话管理：所有会话对象都从这里取，同一个会话只有一个。回复类的设置经设置来源交给核心：一次回复、
// 一次摘要开始时取当时的一份（连同此刻的工具清单，ADR-0023），分段的四项用到时现取（ADR-0016）。模型
// 对象按地址、key、模型缓存，变了才重建；provider 的 fetch 是请求记录那固定的一层，每次请求时看请求记录
// 此刻开没开。
// 回复的排版说明按会话所在的平台给，Telegram 的富文本开关同样用到时现取（ADR-0020）
const sessions = createSessions({
  settings: conversationSource(
    settings,
    modelCache((options) => createModel({ ...options, fetch: requestLogging.fetch })),
    toolbox.forReply,
  ),
  replyFormat: replyFormats(settings),
  prompts,
  // 注意：这里给的是全部可能出现的工具（catalog），只用来呈现历史里的工具调用、算显示名。核心在设置来源没给
  // 「这次用的工具清单」时会把它发给模型，所以上面的设置来源总是给清单（conversationSource 的 toolsOf 是必填的）
  tools: toolCatalog.tools,
  storage: observed,
  fileStore,
  logger,
});
sessions.onReply(live.listener);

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

/** 启动失败时：关掉已经打开的，退出 */
async function fail(message: string, web?: { events: Events; listener: Listener }): Promise<never> {
  console.error(redact(message));
  await web?.events.close();
  await web?.listener.close();
  await sessions.close(0);
  avatars?.close();
  webState?.close();
  await closeServices();
  await requestLogging.close();
  storage.close();
  process.exit(1);
}

/** 关掉服务层用的请求器和 feeds.db */
async function closeServices(): Promise<void> {
  await services.requester.close();
  services.feeds.close();
}

// 开始退出以后为 true（见 stop）；先在这里声明：网页服务开起来以后就可能有请求要读它
let stopping = false;

// 先开网页服务：端口被占用时，在连 Telegram 之前就退出
let web: { events: Events; listener: Listener; port: number } | undefined;
if (config.web && events && views) {
  const { port } = config.web;
  if (!isBuilt(webDist)) {
    console.error(notBuiltText);
    logger.warn({ dist: webDist }, 'web.not_built');
  }
  const app = createApp({
    port,
    dist: webDist,
    events,
    views,
    status: status.status,
    logger,
    chats,
    tasks: taskService,
    fileStore,
    settings: {
      read: () =>
        settingsResponse({
          settings,
          startup,
          tools: toolRows,
          toolGroups: toolCatalog.groups,
          services: serviceRows,
          names,
          // 工具今天的用量：调用表里今天的次数（只经核心存储的读取接口），每天的上限和今天的数
          usage: () =>
            toolUsage({
              storage,
              since: startOfDay(new Date(), serverTimeZone()).since.toISOString(),
              tools: toolCatalog.entries.map(({ name }) => name),
              quotaRow: toolExtras.quotaRow,
              logger,
            }),
          // 工具此刻发给模型的说明，服务有几个进行中的监听任务在用（只经核心存储的读取接口）
          descriptions: () =>
            toolDescriptions({
              forReply: toolbox.forReply().tools,
              installed: toolbox.installed(),
              catalog: toolCatalog.tools,
            }),
          monitorTasks: () => monitorTaskCounts(storage, logger),
          statuses: pluginStatuses,
        }),
      names,
      statuses: pluginStatuses,
      current: settings,
      // 测试连接不经请求记录（用全局的 fetch），也不经核心
      test: createConnectionTest({ secrets, createModel }),
      // 测试凭据（ADR-0023）：服务照送来的凭据临时准备一个，经服务层请求它声明的测试接口；工具调它声明的 run
      probe: createProbe({
        plugins,
        tools: toolCatalog.entries.map(({ name }) => name),
        settings,
        env: process.env,
        layer: services.layer,
        secrets: credentialSecrets,
        logger,
        extras: toolExtras,
      }),
      closing: () => stopping,
    },
    prompts: {
      store: promptStore,
      notify: (item) => events.broadcast('prompts', item),
      closing: () => stopping,
    },
    memories: {
      panel: memoryService.panel,
      exists: (conversationId) => views.hasConversation(conversationId),
      closing: () => stopping,
    },
  });
  try {
    web = { events, listener: await listen(app, port), port };
  } catch (error) {
    await fail((error as Error).message);
  }
  logger.info({ port }, 'web.start');
}

if (config.telegram) {
  try {
    telegram = await startTelegramFrontend({
      config: config.telegram,
      sessions,
      storage: observed,
      logger,
      live,
      status,
      events,
      tasks: taskService,
      deliveries,
      ...(avatars ? { avatars } : {}),
    });
  } catch (error) {
    await fail(`Telegram 启动失败：${(error as Error).message}`, web);
  }
}

// 前端都起来了：先处理停机期间错过的、正好到点的任务，再盯着最近的下次到点；监听的引擎对账、开始查
taskService.start();

// 记忆的留底满 30 天清掉（ADR-0019）：现在清一次，之后每 24 小时清一次；开关关着时照样清
const backupPruning = startBackupPruning({ storage, logger });

logger.info(
  { web: web ? { port: web.port } : false, telegram: telegram !== undefined },
  'service.start',
);
if (web) console.log(`网页面板：http://${hostname}:${web.port}/`);
if (telegram) console.log('Telegram bot 已启动');
console.log('按 Ctrl+C 退出');

const stop = async () => {
  // 第二次按 Ctrl+C 时直接退出
  if (stopping) process.exit(1);
  stopping = true;
  console.log('正在退出……');
  pluginsStopping.abort();
  // 先停掉定时器和监听的引擎：不再有新的到点、新的检查（进行中的请求中止，正在处理的那次做完）；
  // feeds.db 在后面关
  await taskService.stop();
  // 不再清留底（正在清的那一次做完）
  await backupPruning.stop();
  // 不再接新连接；开着的连接留到最后，期间面板还连着
  web?.listener.stopListening();
  // 网页会话不再接新消息，排队的补回复取消
  chats?.close();
  // 不再取头像：清掉排队的；正在取的那一个在 Telegram 关掉连接池时以出错结束、不记（web.db 关之前等它）
  avatars?.close();
  // Telegram 收尾（不再开始新的一轮，进行中的回复照它的做法等完或中止），同时其余进行中的回复
  // 也等完或中止，再关闭各会话：两段宽限期一起等，最多 10 秒
  await Promise.all([telegram?.stop(), sessions.close()]);
  // 网页里中止的回复：abort 段写进响应再断开，网页显示「已中止」
  await chats?.settled();
  // 已经发生的写入，事件推完再断开面板
  await relay?.settled();
  await web?.events.close();
  await web?.listener.close();
  await avatars?.settled();
  webState?.close();
  // 服务层：会话都关了，不会再有调用
  await closeServices();
  // 进行中的设置修改做完（可能正在开、关请求记录），再等已经开始的请求记录写完、关掉
  await settings.settled();
  await requestLogging.close();
  storage.close();
  logger.info({}, 'service.stop');
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
