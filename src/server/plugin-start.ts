import type { Logger } from '../core/index.js';
import type { Plugin, PluginStartResult } from '../plugin-api.js';

// 插件的启动钩子（ADR-0025）：核心服务启动时（插件的声明检查通过以后、开始收请求以前）每个有钩子的插件调一次，
// 各插件同时跑、都等完。钩子给自己的设置项报一行状态（经 GET /api/settings 带给面板），可以有几句提示
// （stderr 与日志各一行）。钩子出错、超时只影响它自己：这个插件没有状态，启动照常

/** 设置项名 → 状态（一行给人看的字）。启动时算好，这次运行里不变 */
export type PluginStatuses = ReadonlyMap<string, string>;

/** 一个钩子最多等多久 */
export const pluginStartTimeoutMs = 10_000;
/** 状态最多多少个字符（按码点数） */
const maxStatusChars = 100;

/**
 * 调每个插件的启动钩子，返回各设置项的状态。logger 给钩子的那一份每行带 plugin（插件名）；signal 在服务退出时
 * 触发（钩子另外在超时时被中止）；report 打 stderr 的一行（服务里是 console.error），redact 抹掉秘密。
 * - 状态：键不是这个插件的设置项、值不是字符串的丢掉，记一行 plugins.status_dropped（插件名、键）；值的空白
 *   （含换行）压成一个空格、去掉首尾空白，超过 100 个字符截短，是空的丢掉
 * - 提示：每句压成一行，stderr 打一行，日志记一行 plugins.notice（插件名、这句话）
 * - 钩子抛错、超时：这个插件的状态、提示都没有；stderr 打一行，日志记一行 plugins.start_failed（插件名，抛错时
 *   带错误的说明，超时时带 timedOut）
 */
export async function startPlugins({
  plugins,
  logger,
  signal,
  report,
  redact = (text) => text,
  timeoutMs = pluginStartTimeoutMs,
}: {
  plugins: readonly Plugin[];
  logger: Logger;
  signal: AbortSignal;
  report: (line: string) => void;
  redact?: (text: string) => string;
  timeoutMs?: number;
}): Promise<PluginStatuses> {
  const results = await Promise.all(
    plugins.map(async (plugin) => ({
      plugin,
      outcome: plugin.start
        ? await runStart(plugin, { logger, signal, timeoutMs })
        : ({ kind: 'none' } as const),
    })),
  );
  const statuses = new Map<string, string>();
  // 照清单的先后打提示、记日志
  for (const { plugin, outcome } of results) {
    const { name } = plugin;
    if (outcome.kind === 'none') continue;
    if (outcome.kind === 'timeout') {
      report(`插件 ${name} 的启动检查超时（${timeoutMs / 1000} 秒），已跳过`);
      logger.warn({ plugin: name, timedOut: true }, 'plugins.start_failed');
      continue;
    }
    if (outcome.kind === 'failed') {
      const message = redact(oneLine(outcome.message));
      report(`插件 ${name} 的启动检查出错，已跳过：${message}`);
      logger.warn({ plugin: name, error: message }, 'plugins.start_failed');
      continue;
    }
    const result = outcome.result;
    const own = new Set(plugin.settings.map((setting) => setting.name));
    const entries =
      typeof result?.statuses === 'object' && result.statuses !== null
        ? Object.entries(result.statuses as Record<string, unknown>)
        : [];
    for (const [key, value] of entries) {
      const text = typeof value === 'string' ? clip(oneLine(value)) : '';
      if (!own.has(key) || text === '') {
        logger.warn({ plugin: name, setting: key }, 'plugins.status_dropped');
        continue;
      }
      statuses.set(key, text);
    }
    for (const notice of Array.isArray(result?.notices) ? result.notices : []) {
      if (typeof notice !== 'string') continue;
      const line = redact(oneLine(notice));
      if (line === '') continue;
      report(line);
      logger.info({ plugin: name, notice: line }, 'plugins.notice');
    }
  }
  return statuses;
}

type StartOutcome =
  | { kind: 'none' }
  | { kind: 'done'; result: PluginStartResult | void }
  | { kind: 'failed'; message: string }
  | { kind: 'timeout' };

/** 跑一个钩子：给它带插件名的 logger 和中止信号（服务退出、超时都触发），超时不再等它 */
async function runStart(
  plugin: Plugin,
  { logger, signal, timeoutMs }: { logger: Logger; signal: AbortSignal; timeoutMs: number },
): Promise<StartOutcome> {
  const limit = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<StartOutcome>((resolve) => {
    timer = setTimeout(() => {
      // 先定下结果再中止：中止以后钩子才交出来的结果不算
      resolve({ kind: 'timeout' });
      limit.abort(new DOMException('启动检查超时', 'TimeoutError'));
    }, timeoutMs);
  });
  const running = Promise.resolve()
    .then(() =>
      plugin.start!({
        logger: withPlugin(logger, plugin.name),
        signal: AbortSignal.any([signal, limit.signal]),
      }),
    )
    .then(
      (result): StartOutcome => ({ kind: 'done', result }),
      (error: unknown): StartOutcome => ({
        kind: 'failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  try {
    return await Promise.race([running, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** 每行日志带上 plugin（插件名）；同名时以插件名为准 */
function withPlugin(logger: Logger, plugin: string): Logger {
  return {
    info: (fields, msg) => logger.info({ ...fields, plugin }, msg),
    warn: (fields, msg) => logger.warn({ ...fields, plugin }, msg),
    error: (fields, msg) => logger.error({ ...fields, plugin }, msg),
  };
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 最多 100 个字符（按码点数） */
function clip(text: string): string {
  const points = [...text];
  return points.length > maxStatusChars ? points.slice(0, maxStatusChars).join('') : text;
}
