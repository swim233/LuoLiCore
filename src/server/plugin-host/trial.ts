import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSecrets,
  silentLogger,
  ToolError,
  type Logger,
  type ToolDefinition,
  type ToolQuota,
} from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { loadServerConfig } from '../config.js';
import { createCredentialSecrets, trackCredentials } from '../credentials.js';
import { openFeedsDb } from '../feeds-db.js';
import { createCatalog } from '../settings/definitions.js';
import { createSettings, resolveSettings, type Settings } from '../settings/settings.js';
import type { PluginDeclaration, PluginStatuses } from './declaration.js';
import { createPluginHost, type PluginHost } from './host.js';
import type { Requester } from '../../net/index.js';
import type { CoreAccess, TelegramAccess } from './core-modules.js';
import type { Importer } from './modules.js';

// 测试里照核心服务的接法把插件装上（ADR-0030）：经真的宿主找插件、按设置安装，取它注册以后整理成的声明。
// 插件的测试经 src/plugin-test-api.ts 用它，服务的测试用它拿仓库里那几个插件。不写设置文件（给了 settingsPath 时照
// 核心服务启动时的做法读、写那个文件），feeds.db 在内存里。文件末尾是插件的测试像核心那样调一次工具用的几样

export type PluginTrial = {
  readonly host: PluginHost;
  readonly settings: Settings;
  /** 正在运行的插件整理成的声明（仓库的在前、数据目录的在后，各自照插件名排） */
  plugins(): PluginDeclaration[];
  /** 插件的设置项此刻的状态 */
  readonly statuses: PluginStatuses;
  /** 打到 stderr 的行（找插件、安装失败的、插件的提示） */
  readonly reported: readonly string[];
  /** 抹掉密钥：照核心服务的接法，插件的凭据（启动时的、之后改成的）都记进去 */
  readonly redact: (text: string) => string;
  /** 卸载全部插件、关掉 feeds.db */
  dispose(): Promise<void>;
};

/**
 * 找 dirs 里的插件、照 env 和 file（设置文件里的值，平的）合并设置、安装「已安装」开着的插件。找插件、启动时
 * 安装出错时抛错（strict 为 false 时不抛，出错的行在 reported 里）
 */
export async function trialPlugins({
  dirs,
  dataRoot,
  env = {},
  file = {},
  settingsPath,
  coreToolNames = [],
  strict = true,
  logger = silentLogger,
  timing,
  importer,
  core,
  telegram,
  createRequester,
}: {
  dirs: readonly string[];
  /** 数据目录的插件根目录（见 createPluginHost） */
  dataRoot?: string;
  env?: Env;
  file?: Readonly<Record<string, string>>;
  /**
   * 设置文件：给了时照核心服务启动时的做法读它（分块、原样留着的部分），改设置时整份写回（file 不再用）。数据库当作
   * 在同一个目录里
   */
  settingsPath?: string;
  coreToolNames?: readonly string[];
  strict?: boolean;
  logger?: Logger;
  timing?: Parameters<typeof createPluginHost>[0]['timing'];
  /** 导入插件模块的办法（宿主的测试里换成给定的模块） */
  importer?: Importer;
  /** 核心服务的模块底下的存储、任务、记忆（见 createPluginHost）；不给时用到它们的模块调用抛错 */
  core?: Promise<CoreAccess>;
  /** ctx.telegram 用的 Telegram 前端；不给时当作没启动 */
  telegram?: () => TelegramAccess | undefined;
  /** ctx.http 建请求器的办法 */
  createRequester?: () => Requester;
}): Promise<PluginTrial> {
  const reported: string[] = [];
  const state: { settings?: Settings } = {};
  // 要抹掉的密钥：照核心服务的接法记插件的凭据（设置建好以后开始记）
  const secrets = createSecrets([]);
  const feeds = openFeedsDb(':memory:');
  const host = createPluginHost({
    dirs,
    ...(dataRoot ? { dataRoot } : {}),
    // 重新加载排在设置的修改那一串里，换表照宿主此刻的插件
    reloading: (task) =>
      state.settings!.exclusive((define) =>
        task(() => {
          define(host.settingDefinitions());
        }),
      ),
    settings: () => state.settings!,
    feeds: () => feeds,
    logger,
    report: (line) => reported.push(secrets.redact(line)),
    redact: (text) => secrets.redact(text),
    coreToolNames,
    ...(timing ? { timing } : {}),
    ...(importer ? { importer } : {}),
    ...(core ? { core } : {}),
    ...(telegram ? { telegram } : {}),
    ...(createRequester ? { createRequester } : {}),
  });
  const fullEnv = { LUOLI_BASE_URL: 'http://127.0.0.1:9/v1', LUOLI_MODEL: 'test', ...env };
  const loadLines = await host.discover();
  reported.push(...loadLines.map(secrets.redact));
  if (strict && loadLines.length > 0) throw new Error(loadLines.join('\n'));
  let settings: Settings;
  if (settingsPath) {
    const parsed = loadServerConfig(
      {
        ...fullEnv,
        LUOLI_SETTINGS_FILE: settingsPath,
        LUOLI_DB: join(dirname(settingsPath), 'luoli.db'),
      },
      {
        pluginSettings: host.settingDefinitions(),
        plugins: host.names(),
        loadFailed: host.loadFailed(),
      },
    );
    if (!parsed.ok) throw new Error(parsed.error);
    reported.push(...parsed.notices);
    settings = parsed.settings;
  } else {
    const catalog = createCatalog(host.settingDefinitions());
    const resolved = resolveSettings({ env: fullEnv, file, systemUser: () => 'test', catalog });
    if (!resolved.ok) throw new Error('设置有误');
    settings = createSettings({
      path: '/nonexistent/settings.json',
      items: resolved.items,
      plugin: resolved.plugin,
      catalog,
      systemUser: () => 'test',
      env: fullEnv,
      file,
      plugins: host.names(),
      write: async () => {},
    });
  }
  state.settings = settings;
  trackCredentials(
    settings,
    createCredentialSecrets((value) => secrets.add(value)),
  );
  settings.addApplier(host.applier);
  const startLines = await host.start();
  reported.push(...startLines.map(secrets.redact));
  if (strict && startLines.length > 0) throw new Error(startLines.join('\n'));
  return {
    host,
    settings,
    plugins: () => host.plugins(),
    statuses: host.statuses,
    reported,
    redact: (text) => secrets.redact(text),
    async dispose() {
      await host.dispose();
      feeds.close();
    },
  };
}

/**
 * 装上一个插件（插件的测试用）：dir 是插件的目录（如 new URL('.', import.meta.url)）。返回它注册以后整理成的声明
 * （没装上时 undefined）和 trialPlugins 的结果
 */
export async function trialPlugin(
  dir: URL | string,
  options: Omit<Parameters<typeof trialPlugins>[0], 'dirs'> = {},
): Promise<PluginTrial & { plugin(): PluginDeclaration | undefined }> {
  const trial = await trialPlugins({
    ...options,
    dirs: [typeof dir === 'string' ? dir : fileURLToPath(dir)],
  });
  return { ...trial, plugin: () => trial.plugins()[0] };
}

/** 记下的一行日志（见 recorder） */
export type LogEntry = { level: string; fields: Record<string, unknown>; msg: string };

/** 把日志记进 logs */
export function recorder(logs: LogEntry[]): Logger {
  const record =
    (level: string) =>
    (fields: object, msg: string): void => {
      logs.push({ level, fields: fields as Record<string, unknown>, msg });
    };
  return { info: record('info'), warn: record('warn'), error: record('error') };
}

/**
 * 像核心那样调用工具：参数按结构解析；ctx 带上中止信号（不给时是一个不会中止的）、记进 logs 的日志、env（不给时
 * 是空的）、quota（给了才带），会话是空的，回复 id 是 r1，没有触发者。返回工具回的字
 */
export function caller(
  tool: ToolDefinition,
  logs: LogEntry[],
  { env = {} }: { env?: Readonly<Record<string, string>> } = {},
) {
  return (
    input: Record<string, unknown>,
    {
      signal = new AbortController().signal,
      quota,
    }: { signal?: AbortSignal; quota?: ToolQuota } = {},
  ) =>
    Promise.resolve(
      tool.execute(tool.input.parse(input), {
        conversation: {},
        replyId: 'r1',
        triggers: [],
        abortSignal: signal,
        logger: recorder(logs),
        env,
        ...(quota ? { quota } : {}),
      }),
    ) as Promise<string>;
}

/**
 * 等这次调用以 ToolError 结束，返回说明文字，由测试自己断言。正常结束、以别的错结束时抛错（测试因此不过）
 */
export async function toolError(promise: Promise<unknown>): Promise<string> {
  const outcome = await promise.then(
    () => ({ ended: 'ok' as const }),
    (error: unknown) => ({ ended: 'error' as const, error }),
  );
  if (outcome.ended === 'ok') throw new Error('调用正常结束了，没有以 ToolError 结束');
  if (!(outcome.error instanceof ToolError)) {
    throw new Error('调用以别的错结束了，不是 ToolError', { cause: outcome.error });
  }
  return outcome.error.message;
}
