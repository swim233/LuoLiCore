import type { Logger, Storage } from '../../core/index.js';
import { systemClock, type Clock } from '../tasks/service.js';
import { backupDays } from './rules.js';

/** 多久清一次留底 */
export const pruneIntervalMs = 24 * 3_600_000;

const dayMs = 86_400_000;

/**
 * 留底满 backupDays 天清掉（ADR-0019）：开始时清一次，之后每 24 小时清一次，清的是所有会话里早于
 * 「现在减 backupDays 天」的留底。记忆的开关关着时照样清。定时器不拖住进程退出（systemClock 的
 * setTimeout 带 unref）。清理出错只记日志（memory.backups_prune_failed，系统给的原因），不影响别的；
 * 清掉了东西时记一行 memory.backups_pruned（条数）。清留底不推事件
 */
export function startBackupPruning({
  storage,
  logger,
  clock = systemClock,
}: {
  storage: Pick<Storage, 'pruneMemoryBackups'>;
  logger: Logger;
  clock?: Clock;
}): { stop: () => Promise<void>; settled: () => Promise<void> } {
  let stopped = false;
  let timer: unknown;
  let running: Promise<void> = Promise.resolve();

  async function prune(): Promise<void> {
    try {
      const before = new Date(clock.now().getTime() - backupDays * dayMs).toISOString();
      const count = await storage.pruneMemoryBackups(before);
      if (count > 0) logger.info({ count }, 'memory.backups_pruned');
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        'memory.backups_prune_failed',
      );
    }
  }

  function run(): void {
    timer = undefined;
    if (stopped) return;
    running = prune().then(() => {
      if (!stopped) timer = clock.setTimeout(run, pruneIntervalMs);
    });
  }

  run();
  return {
    /** 不再清；正在清的那一次做完再返回（之后要关存储） */
    async stop() {
      stopped = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
      await running;
    },
    /** 正在清的那一次做完（测试用） */
    settled: () => running,
  };
}
