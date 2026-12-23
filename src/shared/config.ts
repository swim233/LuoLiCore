import { dirname, join } from 'node:path';

export type Env = Record<string, string | undefined>;

/**
 * 数据文件的路径：主库 LUOLI_DB（默认 data/luoli.db）；文件目录 LUOLI_FILES_DIR、请求记录
 * LUOLI_REQUESTS_DB 默认都在主库所在目录下（files/、requests.db）。洛璃服务与导出脚本共用。
 * 空字符串按未设置处理
 */
export function dataPaths(env: Env): { dbPath: string; filesDir: string; requestsDbPath: string } {
  const dbPath = env.LUOLI_DB || 'data/luoli.db';
  return {
    dbPath,
    filesDir: env.LUOLI_FILES_DIR || join(dirname(dbPath), 'files'),
    requestsDbPath: env.LUOLI_REQUESTS_DB || join(dirname(dbPath), 'requests.db'),
  };
}

/**
 * 网页面板的状态库 web.db：LUOLI_WEB_DB，默认在主库所在目录下。核心服务和 pnpm passwd 共用这一份算法（空字符串按
 * 未设置处理）
 */
export function webDbPathOf(env: Env): string {
  return env.LUOLI_WEB_DB || join(dirname(dataPaths(env).dbPath), 'web.db');
}

/**
 * 监听的数据库 feeds.db：LUOLI_FEEDS_DB，默认在主库所在目录下。核心服务和备份脚本共用这一份算法（空字符串按
 * 未设置处理）
 */
export function feedsDbPathOf(env: Env): string {
  return env.LUOLI_FEEDS_DB || join(dirname(dataPaths(env).dbPath), 'feeds.db');
}

/**
 * 派出的 worker 的数据库 workers.db：LUOLI_WORKERS_DB，默认在主库所在目录下。核心服务和备份脚本共用这一份算法（空字符串
 * 按未设置处理）
 */
export function workersDbPathOf(env: Env): string {
  return env.LUOLI_WORKERS_DB || join(dirname(dataPaths(env).dbPath), 'workers.db');
}

/**
 * 位置的数据库 location.db：LUOLI_LOCATION_DB，默认在主库所在目录下。核心服务和备份脚本共用这一份算法（空字符串按
 * 未设置处理）
 */
export function locationDbPathOf(env: Env): string {
  return env.LUOLI_LOCATION_DB || join(dirname(dataPaths(env).dbPath), 'location.db');
}

/**
 * worker 存的文件：主库所在目录下的 worker-files/，不另设环境变量
 */
export function workerFilesDirOf(env: Env): string {
  return join(dirname(dataPaths(env).dbPath), 'worker-files');
}

/**
 * 提示词的覆盖目录（ADR-0016）：主库所在目录下的 prompts/，不另设环境变量。核心服务和备份脚本共用这一份算法
 */
export function promptsDirOf(env: Env): string {
  return join(dirname(dataPaths(env).dbPath), 'prompts');
}

/**
 * 数据目录的插件（ADR-0030）：主库所在目录下的 plugins/，不另设环境变量。核心服务和备份脚本共用这一份算法
 */
export function dataPluginsDirOf(env: Env): string {
  return join(dirname(dataPaths(env).dbPath), 'plugins');
}

/**
 * CLI 的令牌文件（ADR-0034）：主库所在目录（数据目录）下的 cli-token，核心服务每次启动时写。CLI 不能引这里，
 * 自己照同样的规矩算一份（测试守着两边一致）
 */
export function cliTokenPathOf(env: Env): string {
  return join(dirname(dataPaths(env).dbPath), 'cli-token');
}
