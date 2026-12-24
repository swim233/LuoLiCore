import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { builtinPromptsDir, type Logger } from '../core/index.js';
import {
  cliTokenPathOf,
  dataPaths,
  feedsDbPathOf,
  locationDbPathOf,
  workerFilesDirOf,
  workersDbPathOf,
  promptsDirOf,
  webDbPathOf,
  type Env,
} from '../shared/config.js';
import type { TelegramConfig } from '../telegram/config.js';
import { hostname } from './listen.js';
import { parsePublicUrl, publicUrlProblem, type PublicUrl } from './public-url.js';
import {
  readSettingsFile,
  removeStaleTemps,
  settingsFilePath,
  type SettingsFileRead,
} from './settings/file.js';
import { createCatalog, type PluginSettingDefinition } from './settings/definitions.js';
import {
  blockOfIn,
  keptBlockNotices,
  layoutIssueLine,
  noKept,
  pluginOrderOf,
  splitSettingsFile,
} from './settings/layout.js';
import { maskUrl } from './settings/mask-url.js';
import { fileEnvNames, mayBeRuntimeItem } from './settings/plugin-settings.js';
import { telegramSettings } from './settings/runtime.js';
import { parseModelSources } from './settings/model-sources.js';
import { createSettings, issueLine, resolveSettings, type Settings } from './settings/settings.js';
import type { StartupItem } from './types.js';

/** 网页服务的默认端口 */
const defaultWebPort = 7310;

/** Telegram Bot API 的默认地址 */
const defaultTelegramApiUrl = 'https://api.telegram.org';

/**
 * 洛璃服务的配置。设置（ADR-0016，见 settings/definitions.ts）由默认值、环境变量、设置文件三层合并而来，
 * 插件的项（凭据、插件的设置项、服务的两项限制，ADR-0023）也是；启动项（端口、公网地址、各个路径、LUOLI_WEB、
 * Bot token、Bot API 地址、人设文件、能由文件给出的凭据的 fileEnv）只来自环境变量。
 * 设置都能在运行中改，不在这里：用到它们的地方都在用到时从当前的设置（settings）取。Telegram 前端的
 * 也是，经 telegram.settings 现取
 */
export type ServerConfig = {
  /** 数据库文件，LUOLI_DB，默认 data/luoli.db */
  dbPath: string;
  /** 图片等文件的目录，LUOLI_FILES_DIR，默认为数据库所在目录下的 files/ */
  filesDir: string;
  /** 人设文件，LUOLI_PROMPT；未设置时为 undefined，用仓库里的 prompts/system.md */
  promptPath?: string;
  /**
   * 提示词的覆盖目录（ADR-0016）：数据库所在目录下的 prompts/。在面板中改过的内置提示词（含没设 LUOLI_PROMPT
   * 时的人设）存在这里，盖过仓库里的；不另设环境变量，第一次保存时才建
   */
  promptsDir: string;
  /**
   * 请求记录（ADR-0008）的数据库：LUOLI_REQUESTS_DB，默认为数据库所在目录下的 requests.db。
   * 开关（LUOLI_REQUEST_LOG）和保留天数（LUOLI_REQUEST_LOG_DAYS）是设置，运行中能改
   */
  requestsDbPath: string;
  /**
   * Telegram 前端；没设 LUOLI_TELEGRAM_TOKEN 时为 undefined，不启动 Telegram。token、apiUrl 是启动项；
   * settings 取当前设置里 Telegram 前端用的几项，watch 在设置改了时通知
   */
  telegram?: TelegramConfig;
  /**
   * 网页服务；LUOLI_WEB=off 时为 undefined。
   * port：LUOLI_WEB_PORT，默认 7310。只监听 127.0.0.1。
   * dbPath：网页面板自己的状态（已读位置、网页和 CLI 会话的标题）存在这个 SQLite 文件里，LUOLI_WEB_DB，
   * 默认为数据库所在目录下的 web.db。
   * publicUrl：公网地址（ADR-0034），LUOLI_PUBLIC_URL；没设时没有，只认本机来的请求。
   * locationDbPath：位置（ADR-0041）的 SQLite 文件，LUOLI_LOCATION_DB，默认为数据库所在目录下的 location.db；手机上报
   * 从网页的接口进来，所以也只在开网页服务时打开。
   * cliTokenPath：CLI 的令牌文件，数据库所在目录下的 cli-token（ADR-0034），每次启动时写一个新的
   */
  web?: {
    port: number;
    dbPath: string;
    locationDbPath: string;
    publicUrl?: PublicUrl;
    cliTokenPath: string;
  };
  /**
   * 洛璃服务自己的 SQLite 文件（ADR-0014）：外部服务每天发了多少次请求，监听的来源、动态、谁在盯。
   * LUOLI_FEEDS_DB，默认为数据库所在目录下的 feeds.db。总是打开（一个服务都没装上时也是）
   */
  feedsDbPath: string;
  /**
   * 派出的 worker 的 SQLite 文件（workers.db）：每个 worker 一行。LUOLI_WORKERS_DB，默认为数据库所在目录下的
   * workers.db。总是打开（关着 worker 的开关时也是）
   */
  workersDbPath: string;
  /** worker 存的文件放在哪里：数据库所在目录下的 worker-files/，存第一个时才建 */
  workerFilesDir: string;
  /**
   * 检索历史消息用的库（search.db）：检索表和它的全文索引，能从核心的消息完全重建。LUOLI_SEARCH_DB，默认为数据库
   * 所在目录下的 search.db。打不开时照常启动，这次运行没有索引
   */
  searchDbPath: string;
  /**
   * Telegram 前端的库（telegram.db）：没下载到、等着补的图片，存过的贴纸。LUOLI_TELEGRAM_DB，默认为数据库所在目录下的
   * telegram.db。启动 Telegram 时才打开
   */
  telegramDbPath: string;
};

export type ParsedServerConfig =
  | {
      ok: true;
      config: ServerConfig;
      /** 当前的设置：各项的值和来历（GET /api/settings 从它取） */
      settings: Settings;
      /** 只读的启动项，显示用（路径都是绝对路径，Bot token 只给有没有设置） */
      startup: StartupItem[];
      /**
       * 启动时打到终端的几行（ADR-0030）：设置文件里原样留着的、没找到的插件的块，每个插件一行。块里插件没定义的
       * 键要等插件安装好以后才说得准（见 keptKeyNotices）。没有时是空的
       */
      notices: string[];
      /**
       * 设置文件是老的写法（最外层有插件的项）：插件安装好以后照新的写法写一次（见 migrateSettingsFile；插件
       * 运行时才定义的项要等插件认领）
       */
      migrate: boolean;
    }
  | { ok: false; error: string };

/**
 * 启动时迁移设置文件（ADR-0030）：照新的写法整份写一次（内容不变，插件的项移进各自的块）。返回打到终端的一行。
 * 写失败时照常启动，文件保持原样，下次修改设置时照新的写法写
 */
export async function migrateSettingsFile(settings: Settings): Promise<string> {
  try {
    await settings.rewrite();
    return '设置文件已迁移：插件设置已移入各插件的分块';
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `设置文件迁移失败，已保持原样：${reason}`;
  }
}

/** 解析配置的选项（各项的意思见 parseServerConfig） */
type ParseOptions = {
  systemUser?: () => string;
  file?: SettingsFileRead;
  pluginSettings?: readonly PluginSettingDefinition[];
  plugins?: readonly string[];
  /** 加载失败的插件名（启动时没找到的插件的块，是这些插件的说加载失败，不说未安装） */
  loadFailed?: readonly string[];
  builtinDir?: string;
  /** 修改作废、改回设置文件时写失败（记日志用，见 Settings 的 addApplier） */
  rollbackFailed?: (error: unknown) => void;
  /** 设置的副作用、订阅者抛错时记日志用（见 createSettings 的 logger）：用到时再取 */
  logger?: () => Pick<Logger, 'error'>;
};

/**
 * 启动时：清掉写设置文件时崩溃留下的临时文件，读设置文件（路径见 settingsFilePath；不存在时当作空的），
 * 再解析配置（见 parseServerConfig）
 */
export function loadServerConfig(
  env: Env,
  options: Omit<ParseOptions, 'systemUser' | 'file' | 'builtinDir'> = {},
): ParsedServerConfig {
  const path = settingsFilePath(env);
  removeStaleTemps(path);
  return parseServerConfig(env, { ...options, file: readSettingsFile(path) });
}

/**
 * 解析洛璃服务的配置：设置由默认值、环境变量、设置文件（file，读好的；不给时当作没有设置文件）三层合并，
 * 启动项只看环境变量。问题一次列全、不带任何值，按「环境变量有误」「设置文件有误」「配置有误」三块写，
 * 最后是覆盖目录和仓库的 prompts/ 撞了、两个前端都没开的那两句。pluginSettings：插件的项（ADR-0023，
 * 由插件的配置结构推出来，ADR-0030），接在原有的项后面一起合并、校验，它们的 fileEnv 算启动项（写进设置文件、
 * 运行中修改时报「是启动项」）。plugins：找到的插件名（照插件名的次序；设置文件里这些插件的块参与合并、校验，
 * 别的块原样留着；不给时照 pluginSettings 里插件出现的先后）。builtinDir：仓库的 prompts/（内置提示词），默认照
 * 核心的；测试里换成临时目录。
 * LUOLI_PROMPT 指向的就是内置目录里的 system.md（链接也认）时当作没设：人设和内置提示词一样对待，
 * 不写回仓库里的文件
 */
export function parseServerConfig(
  env: Env,
  {
    systemUser = systemUserName,
    file,
    pluginSettings = [],
    plugins,
    loadFailed = [],
    builtinDir = builtinPromptsDir,
    rollbackFailed,
    logger,
  }: ParseOptions = {},
): ParsedServerConfig {
  const settingsPath = settingsFilePath(env);
  const catalog = createCatalog(pluginSettings);
  const pluginNames = plugins ?? pluginOrderOf(catalog);
  const allStartupNames = [...startupItemNames, ...fileEnvNames(pluginSettings)];
  // 设置文件分块（ADR-0030）：拆成平的一份（交给合并、校验）、原样留着的部分、结构上的问题
  const split =
    file?.ok && file.content
      ? splitSettingsFile(file.content, {
          defined: (name) => catalog.get(name) !== undefined,
          blockOf: blockOfIn(catalog),
          plugins: pluginNames,
          startupNames: allStartupNames,
          runtime: mayBeRuntimeItem,
        })
      : undefined;
  const fileContent = split?.flat;
  // 模型来源单独存着时以它为准，接口那七项哪一层的、写得对不对都不管
  const modelSources =
    split && 'modelSources' in split ? parseModelSources(split.modelSources) : undefined;
  const resolved = resolveSettings({
    env,
    file: fileContent,
    systemUser,
    startupNames: allStartupNames,
    catalog,
    ownSources: modelSources !== undefined,
  });

  // 设置文件整个读不了时那一块只有一行；合并以后的检查要看文件里的值，这时不报（不知道文件里写了什么）
  const unreadable = file !== undefined && !file.ok;
  const envLines = resolved.ok ? [] : resolved.env.map(issueLine);
  const fileLines = unreadable
    ? [file.problem]
    : [
        ...(resolved.ok ? [] : resolved.file.map(issueLine)),
        ...(modelSources && !modelSources.ok ? modelSources.lines : []),
        ...(split?.issues ?? []).map(layoutIssueLine),
      ];
  const mergedLines = unreadable || resolved.ok ? [] : resolved.merged.map(issueLine);

  // 启动项：照旧只看环境变量
  const web = parseWeb(env);
  if (!web.ok) envLines.push(web.error);
  // 公网地址（ADR-0034）：空的按没设
  const publicUrl = env.LUOLI_PUBLIC_URL ? parsePublicUrl(env.LUOLI_PUBLIC_URL) : undefined;
  if (env.LUOLI_PUBLIC_URL && !publicUrl) envLines.push(publicUrlProblem);
  const token = env.LUOLI_TELEGRAM_TOKEN || undefined;
  const apiUrl = env.LUOLI_TELEGRAM_API_URL || defaultTelegramApiUrl;
  if (token) {
    // BotFather 给的格式：数字 id、冒号、一串字母数字。不合格式时不回显它
    if (!/^\d+:[\w-]+$/.test(token)) {
      envLines.push('LUOLI_TELEGRAM_TOKEN 格式有误，应为「数字:字符串」');
    }
    if (!URL.canParse(apiUrl)) envLines.push('LUOLI_TELEGRAM_API_URL 不是合法的 URL');
  }

  const lines = [
    ...block('环境变量有误：', envLines),
    ...block(`设置文件有误（${resolve(settingsPath)}）：`, fileLines),
    ...block('配置有误：', mergedLines),
  ];
  // 提示词的覆盖目录（数据库所在目录下的 prompts/）不能就是仓库的 prompts/：恢复会删掉内置文件，保存会改写它
  const { dbPath, filesDir, requestsDbPath } = dataPaths(env);
  const promptsDir = promptsDirOf(env);
  if (samePath(promptsDir, builtinDir)) {
    lines.push(
      `提示词的覆盖目录不可与仓库的 prompts/ 相同（${resolve(promptsDir)}），请将 LUOLI_DB 设到其他目录`,
    );
  }
  if (web.ok && !web.port && !token) lines.push('Telegram 和网页都没有开，服务没有事可做');
  if (lines.length > 0 || unreadable || !resolved.ok || !web.ok) {
    return { ok: false, error: lines.join('\n') };
  }

  // 走到这里时设置文件里的都是表里的项、值都是字符串
  const settings = createSettings({
    path: settingsPath,
    items: resolved.items,
    plugin: resolved.plugin,
    catalog,
    systemUser,
    env,
    file: (fileContent ?? {}) as Record<string, string>,
    ...(modelSources?.ok ? { modelSources: modelSources.modelSources } : {}),
    startupNames: allStartupNames,
    plugins: pluginNames,
    kept: split?.kept ?? noKept,
    ...(rollbackFailed ? { rollbackFailed } : {}),
    ...(logger ? { logger } : {}),
  });
  const telegram: TelegramConfig | undefined = token
    ? {
        token,
        apiUrl,
        settings: telegramSettings(settings),
        watch: (listener) => settings.subscribe(() => listener()),
      }
    : undefined;

  const defaultPersona = join(builtinDir, 'system.md');
  const webDbPath = webDbPathOf(env);
  const feedsDbPath = feedsDbPathOf(env);
  const workersDbPath = workersDbPathOf(env);
  const locationDbPath = locationDbPathOf(env);
  const searchDbPath = env.LUOLI_SEARCH_DB || join(dirname(dbPath), 'search.db');
  const telegramDbPath = env.LUOLI_TELEGRAM_DB || join(dirname(dbPath), 'telegram.db');
  const config: ServerConfig = {
    dbPath,
    filesDir,
    promptPath: personaPathOf(env.LUOLI_PROMPT, defaultPersona),
    promptsDir,
    requestsDbPath,
    telegram,
    web: web.port
      ? {
          port: web.port,
          dbPath: webDbPath,
          locationDbPath,
          ...(publicUrl ? { publicUrl } : {}),
          cliTokenPath: cliTokenPathOf(env),
        }
      : undefined,
    feedsDbPath,
    workersDbPath,
    workerFilesDir: workerFilesDirOf(env),
    searchDbPath,
    telegramDbPath,
  };

  const startup: StartupItem[] = [
    ...(config.web ? [{ name: 'LUOLI_WEB_PORT', value: `${hostname}:${config.web.port}` }] : []),
    ...(config.web?.publicUrl
      ? [{ name: 'LUOLI_PUBLIC_URL', value: config.web.publicUrl.origin }]
      : []),
    { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: token !== undefined },
    // 只是给面板看的：地址里的用户名、密码和查询值抹掉（ADR-0034）
    { name: 'LUOLI_TELEGRAM_API_URL', value: maskUrl(apiUrl) },
    {
      name: 'LUOLI_PROMPT',
      value: config.promptPath ? resolve(config.promptPath) : defaultPersona,
    },
    { name: 'LUOLI_DB', value: resolve(dbPath) },
    { name: 'LUOLI_FILES_DIR', value: resolve(filesDir) },
    { name: 'LUOLI_REQUESTS_DB', value: resolve(requestsDbPath) },
    ...(config.web ? [{ name: 'LUOLI_WEB_DB', value: resolve(webDbPath) }] : []),
    { name: 'LUOLI_FEEDS_DB', value: resolve(feedsDbPath) },
    { name: 'LUOLI_WORKERS_DB', value: resolve(workersDbPath) },
    ...(config.web ? [{ name: 'LUOLI_LOCATION_DB', value: resolve(locationDbPath) }] : []),
    { name: 'LUOLI_SEARCH_DB', value: resolve(searchDbPath) },
    ...(telegram ? [{ name: 'LUOLI_TELEGRAM_DB', value: resolve(telegramDbPath) }] : []),
    { name: 'LUOLI_SETTINGS_FILE', value: resolve(settingsPath) },
  ];

  return {
    ok: true,
    config,
    settings,
    startup,
    notices: keptBlockNotices(split?.kept ?? noKept, loadFailed),
    migrate: (split?.legacy.length ?? 0) > 0,
  };
}

/** 核心服务的启动项的名字：写进设置文件时报「是启动项」；插件的项不能和它们重名 */
export const startupItemNames: readonly string[] = [
  'LUOLI_WEB',
  'LUOLI_WEB_PORT',
  'LUOLI_PUBLIC_URL',
  'LUOLI_TELEGRAM_TOKEN',
  'LUOLI_TELEGRAM_API_URL',
  'LUOLI_PROMPT',
  'LUOLI_DB',
  'LUOLI_FILES_DIR',
  'LUOLI_REQUESTS_DB',
  'LUOLI_WEB_DB',
  'LUOLI_FEEDS_DB',
  'LUOLI_WORKERS_DB',
  'LUOLI_LOCATION_DB',
  'LUOLI_SEARCH_DB',
  'LUOLI_TELEGRAM_DB',
  'LUOLI_SETTINGS_FILE',
];

/**
 * 人设文件的路径：LUOLI_PROMPT，没设、为空时是 undefined；指向的就是内置目录里的 system.md（defaultPersona）
 * 时也是 undefined，当作没设
 */
function personaPathOf(path: string | undefined, defaultPersona: string): string | undefined {
  if (!path) return undefined;
  return samePath(path, defaultPersona) ? undefined : path;
}

/** 两个路径是不是同一个文件（目录）：都换成绝对路径，存在时取 realpath（认出符号链接） */
function samePath(a: string, b: string): boolean {
  return canonicalPath(a) === canonicalPath(b);
}

function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** 一块报错：有问题时是标题加每行前面一个「- 」，没有时是空的 */
function block(title: string, lines: readonly string[]): string[] {
  return lines.length > 0 ? [title, ...lines.map((line) => `- ${line}`)] : [];
}

/** 网页服务的开关与端口：LUOLI_WEB=off 时关（port 为 undefined），端口只在打开时检查 */
function parseWeb(env: Env): { ok: true; port?: number } | { ok: false; error: string } {
  const switchValue = env.LUOLI_WEB;
  if (switchValue === 'off') return { ok: true };
  if (switchValue)
    return { ok: false, error: 'LUOLI_WEB 仅可为 off（关闭网页服务；未设置时打开）' };
  const rawPort = env.LUOLI_WEB_PORT;
  const port = rawPort ? Number(rawPort) : defaultWebPort;
  if (rawPort && !(/^\d+$/.test(rawPort) && port >= 1 && port <= 65_535)) {
    return { ok: false, error: 'LUOLI_WEB_PORT 须为 1 至 65535 之间的整数' };
  }
  return { ok: true, port };
}

/** 系统用户名；取不到时（极少见）叫「网页」 */
function systemUserName(): string {
  try {
    return userInfo().username || '网页';
  } catch {
    return '网页';
  }
}
