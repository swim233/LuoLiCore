import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defaultPersonaPath, type ModelOptions, type SegmentOptions } from '../core/index.js';
import { dataPaths, type Env } from '../shared/config.js';
import type { TelegramConfig } from '../telegram/config.js';
import { hostname } from './listen.js';
import { unitMs, type SettingValues } from './settings/definitions.js';
import { readSettingsFile, settingsFilePath, type SettingsFileRead } from './settings/file.js';
import {
  createSettings,
  issueLine,
  resolveSettings,
  type SettingState,
  type Settings,
} from './settings/settings.js';
import type { StartupItem } from './types.js';

/** 网页服务的默认端口 */
export const defaultWebPort = 7310;

/** Telegram Bot API 的默认地址 */
const defaultTelegramApiUrl = 'https://api.telegram.org';

/**
 * 洛璃服务的配置。设置（ADR-0016，见 settings/definitions.ts）由默认值、环境变量、设置文件三层合并而来；
 * 启动项（端口、各个路径、LUOLI_WEB、Bot token、Bot API 地址、人设文件）只来自环境变量
 */
export type ServerConfig = {
  model: ModelOptions;
  /** 重试次数，LUOLI_MAX_RETRIES；未设置时为 undefined，用核心的默认值 */
  maxRetries?: number;
  /**
   * 超时（毫秒）：首段、段间、一次回复的总时长、一次工具调用的默认时限。
   * 设置的单位是秒，未设置的项没有，用核心的默认值
   */
  timeouts: { firstChunkMs?: number; chunkMs?: number; replyMs?: number; toolMs?: number };
  /** 一次回复最多几步（不小于 2），LUOLI_MAX_STEPS；未设置时为 undefined，用核心的默认值 */
  maxSteps?: number;
  /**
   * 以后的回复里，没有声明呈现方式的工具结果截短到这么多字符，LUOLI_TOOL_HISTORY_CHARS；
   * 未设置时为 undefined，用核心的默认值
   */
  toolHistoryChars?: number;
  /** 分段与摘要，未设置的项没有，用核心的默认值 */
  segments: SegmentOptions;
  /** 数据库文件，LUOLI_DB，默认 data/luoli.db */
  dbPath: string;
  /** 图片等文件的目录，LUOLI_FILES_DIR，默认为数据库所在目录下的 files/ */
  filesDir: string;
  /** 人设文件，LUOLI_PROMPT；未设置时为 undefined，用仓库里的 prompts/system.md */
  promptPath?: string;
  /**
   * 请求记录（ADR-0008），默认打开；LUOLI_REQUEST_LOG=off 时为 undefined。
   * path：LUOLI_REQUESTS_DB，默认为数据库所在目录下的 requests.db；
   * retentionDays：LUOLI_REQUEST_LOG_DAYS，默认 30，0 为永久保留，最多 36500（约 100 年）
   */
  requestLog?: { path: string; retentionDays: number };
  /**
   * 助手在网页面板上显示的名字：LUOLI_NAME，默认「洛璃」。只影响面板的显示（名字、消息里提到她时的高亮），
   * 不改人设，也不改发给模型的内容
   */
  name: string;
  /** Telegram 前端；没设 LUOLI_TELEGRAM_TOKEN 时为 undefined，不启动 Telegram */
  telegram?: TelegramConfig;
  /**
   * 网页服务；LUOLI_WEB=off 时为 undefined。
   * port：LUOLI_WEB_PORT，默认 7310。只监听 127.0.0.1。
   * dbPath：网页面板自己的状态（已读位置、网页会话的标题）存在这个 SQLite 文件里，LUOLI_WEB_DB，
   * 默认为数据库所在目录下的 web.db。
   * author：网页会话里发言人的名字，LUOLI_WEB_NAME，默认系统用户名
   */
  web?: { port: number; dbPath: string; author: string };
  /**
   * 洛璃服务自己的 SQLite 文件（ADR-0014）：外部服务每天发了多少次请求，监听的来源、动态、谁在盯。
   * LUOLI_FEEDS_DB，默认为数据库所在目录下的 feeds.db。总是打开（一个服务都没装上时也是）
   */
  feedsDbPath: string;
};

export type ParsedServerConfig =
  | {
      ok: true;
      config: ServerConfig;
      /** 当前的设置：各项的值和来历（GET /api/settings 从它取） */
      settings: Settings;
      /** 只读的启动项，显示用（路径都是绝对路径，Bot token 只给有没有设置） */
      startup: StartupItem[];
    }
  | { ok: false; error: string };

/**
 * 启动时：读设置文件（路径见 settingsFilePath；不存在时当作空的），再解析配置（见 parseServerConfig）
 */
export function loadServerConfig(
  env: Env,
  options: { startupNames?: readonly string[] } = {},
): ParsedServerConfig {
  return parseServerConfig(env, {
    ...options,
    file: readSettingsFile(settingsFilePath(env)),
  });
}

/**
 * 解析洛璃服务的配置：设置由默认值、环境变量、设置文件（file，读好的；不给时当作没有设置文件）三层合并，
 * 启动项只看环境变量。问题一次列全、不带任何值，按「环境变量有误」「设置文件有误」「配置有误」三块写，
 * 最后是两个前端都没开的那一句。startupNames：插件声明的环境变量等，写进设置文件时算启动项
 */
export function parseServerConfig(
  env: Env,
  {
    systemUser = systemUserName,
    file,
    startupNames = [],
  }: {
    systemUser?: () => string;
    file?: SettingsFileRead;
    startupNames?: readonly string[];
  } = {},
): ParsedServerConfig {
  const settingsPath = settingsFilePath(env);
  const resolved = resolveSettings({
    env,
    file: file?.ok ? file.content : undefined,
    systemUser,
    startupNames: [...startupItemNames, ...startupNames],
  });

  // 设置文件整个读不了时那一块只有一行；合并以后的检查要看文件里的值，这时不报（不知道文件里写了什么）
  const unreadable = file !== undefined && !file.ok;
  const envLines = resolved.ok ? [] : resolved.env.map(issueLine);
  const fileLines = unreadable ? [file.problem] : resolved.ok ? [] : resolved.file.map(issueLine);
  const mergedLines = unreadable || resolved.ok ? [] : resolved.merged.map(issueLine);

  // 启动项：照旧只看环境变量
  const web = parseWeb(env);
  if (!web.ok) envLines.push(web.error);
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
  if (web.ok && !web.port && !token) lines.push('Telegram 和网页都没有开，服务没有事可做');
  if (lines.length > 0 || unreadable || !resolved.ok || !web.ok) {
    return { ok: false, error: lines.join('\n') };
  }

  const settings = createSettings({ path: settingsPath, items: resolved.items, systemUser });
  const values = settings.values();
  const { dbPath, filesDir, requestsDbPath } = dataPaths(env);
  // 核心的几项：未设置时为 undefined，由核心用它自己的默认值（与表里的默认值是同一份）
  const states = new Map(settings.items().map((item) => [item.name, item]));
  const ifSet = <N extends keyof SettingValues>(name: N, scale = 1) => {
    const state = states.get(name) as SettingState<N>;
    return state.raw === undefined ? undefined : (state.value as number) * scale;
  };

  const timeouts: ServerConfig['timeouts'] = {};
  for (const [key, name] of [
    ['firstChunkMs', 'LUOLI_FIRST_CHUNK_TIMEOUT'],
    ['chunkMs', 'LUOLI_CHUNK_TIMEOUT'],
    ['replyMs', 'LUOLI_REPLY_TIMEOUT'],
    ['toolMs', 'LUOLI_TOOL_TIMEOUT'],
  ] as const) {
    const ms = ifSet(name, unitMs.seconds);
    if (ms !== undefined) timeouts[key] = ms;
  }
  const segments: SegmentOptions = {};
  for (const [key, name, scale] of [
    ['idleMs', 'LUOLI_IDLE_MINUTES', unitMs.minutes],
    ['compressTokens', 'LUOLI_COMPRESS_TOKENS', 1],
    ['keepMessages', 'LUOLI_KEEP_MESSAGES', 1],
    ['summaryMaxChars', 'LUOLI_SUMMARY_MAX_CHARS', 1],
  ] as const) {
    const value = ifSet(name, scale);
    if (value !== undefined) segments[key] = value;
  }

  const telegram: TelegramConfig | undefined = token
    ? {
        token,
        chats: new Set(values.LUOLI_TELEGRAM_CHATS),
        users: new Set(values.LUOLI_TELEGRAM_USERS),
        wakeWords: [...values.LUOLI_WAKE_WORDS],
        errorText: values.LUOLI_TELEGRAM_ERROR_TEXT,
        staleMs: values.LUOLI_TELEGRAM_STALE_MINUTES * unitMs.minutes,
        apiUrl,
        rich: values.LUOLI_TELEGRAM_RICH,
        usage: values.LUOLI_TELEGRAM_USAGE,
        waitMs: values.LUOLI_TELEGRAM_WAIT_SECONDS * unitMs.seconds,
        maxWaitMs: values.LUOLI_TELEGRAM_MAX_WAIT_SECONDS * unitMs.seconds,
      }
    : undefined;

  const webDbPath = env.LUOLI_WEB_DB || join(dirname(dbPath), 'web.db');
  const feedsDbPath = env.LUOLI_FEEDS_DB || join(dirname(dbPath), 'feeds.db');
  const config: ServerConfig = {
    model: {
      baseURL: values.LUOLI_BASE_URL!,
      apiKey: values.LUOLI_API_KEY,
      modelId: values.LUOLI_MODEL!,
    },
    maxRetries: ifSet('LUOLI_MAX_RETRIES'),
    timeouts,
    maxSteps: ifSet('LUOLI_MAX_STEPS'),
    toolHistoryChars: ifSet('LUOLI_TOOL_HISTORY_CHARS'),
    segments,
    dbPath,
    filesDir,
    promptPath: env.LUOLI_PROMPT || undefined,
    requestLog: values.LUOLI_REQUEST_LOG
      ? { path: requestsDbPath, retentionDays: values.LUOLI_REQUEST_LOG_DAYS }
      : undefined,
    name: values.LUOLI_NAME,
    telegram,
    web: web.port
      ? { port: web.port, dbPath: webDbPath, author: values.LUOLI_WEB_NAME }
      : undefined,
    feedsDbPath,
  };

  const startup: StartupItem[] = [
    ...(config.web ? [{ name: 'LUOLI_WEB_PORT', value: `${hostname}:${config.web.port}` }] : []),
    { name: 'LUOLI_TELEGRAM_TOKEN', secret: true, set: token !== undefined },
    { name: 'LUOLI_TELEGRAM_API_URL', value: apiUrl },
    {
      name: 'LUOLI_PROMPT',
      value: config.promptPath ? resolve(config.promptPath) : defaultPersonaPath,
    },
    { name: 'LUOLI_DB', value: resolve(dbPath) },
    { name: 'LUOLI_FILES_DIR', value: resolve(filesDir) },
    { name: 'LUOLI_REQUESTS_DB', value: resolve(requestsDbPath) },
    ...(config.web ? [{ name: 'LUOLI_WEB_DB', value: resolve(webDbPath) }] : []),
    { name: 'LUOLI_FEEDS_DB', value: resolve(feedsDbPath) },
    { name: 'LUOLI_SETTINGS_FILE', value: resolve(settingsPath) },
  ];

  return { ok: true, config, settings, startup };
}

/** 启动项的名字：写进设置文件时报「是启动项」 */
const startupItemNames = [
  'LUOLI_WEB',
  'LUOLI_WEB_PORT',
  'LUOLI_TELEGRAM_TOKEN',
  'LUOLI_TELEGRAM_API_URL',
  'LUOLI_PROMPT',
  'LUOLI_DB',
  'LUOLI_FILES_DIR',
  'LUOLI_REQUESTS_DB',
  'LUOLI_WEB_DB',
  'LUOLI_FEEDS_DB',
  'LUOLI_SETTINGS_FILE',
];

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
