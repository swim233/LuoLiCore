import { fileURLToPath } from 'node:url';
import { silentLogger, type Logger } from '../../core/index.js';
import type { Env } from '../../shared/config.js';
import { openFeedsDb } from '../feeds-db.js';
import { createCatalog } from '../settings/definitions.js';
import { createSettings, resolveSettings, type Settings } from '../settings/settings.js';
import type { PluginDeclaration, PluginStatuses } from './declaration.js';
import { createPluginHost, type PluginHost } from './host.js';
import type { Requester } from '../../net/index.js';
import type { CoreAccess, TelegramAccess } from './core-modules.js';
import type { Importer } from './modules.js';

// 测试里照核心服务的接法把插件装上（ADR-0030）：经真的宿主找插件、按设置安装，取它注册以后整理成的声明。
// 插件的测试经 src/plugin-test-api.ts 用它，服务的测试用它拿仓库里那几个插件。不写设置文件，feeds.db 在内存里

export type PluginTrial = {
  readonly host: PluginHost;
  readonly settings: Settings;
  /** 正在运行的插件整理成的声明（仓库的在前、数据目录的在后，各自照插件名排） */
  plugins(): PluginDeclaration[];
  /** 插件的设置项此刻的状态 */
  readonly statuses: PluginStatuses;
  /** 打到 stderr 的行（找插件、安装失败的、插件的提示） */
  readonly reported: readonly string[];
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
    report: (line) => reported.push(line),
    coreToolNames,
    ...(timing ? { timing } : {}),
    ...(importer ? { importer } : {}),
    ...(core ? { core } : {}),
    ...(telegram ? { telegram } : {}),
    ...(createRequester ? { createRequester } : {}),
  });
  const fullEnv = { LUOLI_BASE_URL: 'http://127.0.0.1:9/v1', LUOLI_MODEL: 'test', ...env };
  const loadLines = await host.discover();
  reported.push(...loadLines);
  if (strict && loadLines.length > 0) throw new Error(loadLines.join('\n'));
  const catalog = createCatalog(host.settingDefinitions());
  const resolved = resolveSettings({ env: fullEnv, file, systemUser: () => 'test', catalog });
  if (!resolved.ok) throw new Error('设置有误');
  const settings = createSettings({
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
  state.settings = settings;
  settings.addApplier(host.applier);
  const startLines = await host.start();
  reported.push(...startLines);
  if (strict && startLines.length > 0) throw new Error(startLines.join('\n'));
  return {
    host,
    settings,
    plugins: () => host.plugins(),
    statuses: host.statuses,
    reported,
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
