import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { join, sep } from 'node:path';
import type { Logger } from '../../core/index.js';

// 重新加载（ADR-0030）：盯着数据目录的 plugins/（递归；仓库的 plugins/ 不盯，跟着代码走、改了要重启）。一个插件
// 目录里的文件变了（子目录、子模块也算），等它静下来再重新加载那一个插件；新放进来的目录、删掉的目录走同一条路。
// 测试文件（*.test.*、test-*.*）、点开头的目录和文件变了不算

/** 文件改完多久没再变才重新加载 */
export const debounceMs = 300;

const testFile = /(^|[/\\])(test-[^/\\]*|[^/\\]*\.test\.[^/\\]*)$/;
const hidden = /(^|[/\\])\./;

export type PluginWatcher = { close(): void };

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * 盯着 root（数据目录的 plugins/，要已经建好）。路径的第一段是插件目录，静下来 delay 毫秒后调 reload（那个目录
 * 的绝对路径）。盯不了时记日志，不抛。运行中 root 整个被删掉：里面的插件照删掉的目录重新加载（卸载），之后不再
 * 盯，记一行日志（建回来要重启才找得到）
 */
export function watchPlugins({
  root,
  reload,
  logger,
  delay = debounceMs,
}: {
  root: string;
  reload: (dir: string) => Promise<void>;
  logger: Logger;
  delay?: number;
}): PluginWatcher {
  const timers = new Map<string, NodeJS.Timeout>();
  let watcher: FSWatcher | undefined;
  let lost = false;
  try {
    watcher = watch(root, { recursive: true }, (_event, filename) => {
      if (!lost && !existsSync(root)) {
        lost = true;
        logger.warn({ root }, 'plugins.watch_stopped');
      }
      if (!filename) return;
      const name = String(filename);
      if (testFile.test(name) || hidden.test(name)) return;
      const first = name.split(sep)[0];
      if (!first) return;
      const dir = join(root, first);
      // 根目录下直接放的文件（package.json 等）不是插件；删掉了的照目录处理（不是插件时宿主那边什么也不做）
      if (first === name && isFile(dir)) return;
      clearTimeout(timers.get(dir));
      timers.set(
        dir,
        setTimeout(() => {
          timers.delete(dir);
          reload(dir).catch((error: unknown) =>
            logger.error(
              { dir: first, error: error instanceof Error ? error.message : String(error) },
              'plugins.reload_failed',
            ),
          );
        }, delay),
      );
    });
    watcher.on('error', (error) => logger.error({ error: error.message }, 'plugins.watch_failed'));
    logger.info({}, 'plugins.watching');
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'plugins.watch_failed',
    );
  }
  return {
    close() {
      watcher?.close();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
