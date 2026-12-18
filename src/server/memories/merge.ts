import { generateId } from 'ai';
import {
  mergeable,
  runMemoryMerge,
  type FileStore,
  type Logger,
  type MemoryMergeSettings,
  type PromptSource,
  type Storage,
} from '../../core/index.js';
import { systemClock, type Clock } from '../tasks/service.js';
import { createMergeTool } from './merge-tool.js';
import type { MergeChanges, MemoryService } from './service.js';

// 合并久远的记忆：每天 04:00（本机时区）把各会话里 14 天前的事件合并成往事，面板也能对一个会话立即合并一次。
// 请求怎么拼、怎么记账在核心（runMemoryMerge），检查和写在记忆的服务（merge），这里管：哪些会话够格、同一个会话同时
// 只有一次合并、定时和补做、退出时中止

/**
 * 合并一个会话的结果：
 * - merged：写了，往事变没变、更新几条、删除几条；
 * - nothing：不用合并（no-candidates 没有新增日期早于 cutoff 的普通记忆，不发请求；declined 她回了文字；unchanged
 *   她交来的和现在一样）；
 * - busy：这个会话已经有一次合并在跑（不排队）；
 * - failed：出错、超时、请求了 3 次都没交成、冲突（conflict）、被中止（aborted）；详情只进日志
 */
export type MergeRun =
  | ({ kind: 'merged' } & MergeChanges)
  | { kind: 'nothing'; reason: 'no-candidates' | 'declined' | 'unchanged' }
  | { kind: 'busy' }
  | { kind: 'failed'; reason: 'conflict' | 'error' | 'exhausted' | 'aborted' };

export type MemoryMerging = {
  /** 合并一个会话（定时的和立即合并的都走这里）；等它做完。会话要存在 */
  merge(conversationId: string): Promise<MergeRun>;
  /** 中止进行中的合并并等它们结束；之后的合并都以 aborted 结束 */
  close(): Promise<void>;
};

/**
 * 合并的执行：一个会话同时只有一次（定时的和立即合并的共用，后来的回 busy，不排队）。每次开始时取快照（排在这个会话
 * 的那一串里）、看够不够格，读设置（settings）和提示词（核心读），工具每次现造（交改动时照这次合并当前的快照核对，见
 * MemoryMerger）；同一次合并里交成几次时改动累加。不看记忆的开关（立即合并不看；定时的由调度看）
 */
export function createMemoryMerging({
  storage,
  service,
  prompts,
  settings,
  fileStore,
  logger,
  now = () => new Date(),
}: {
  storage: Pick<Storage, 'openConversation'>;
  service: Pick<MemoryService, 'merge'>;
  prompts: PromptSource;
  /** 每次合并开始时取一份 */
  settings: () => MemoryMergeSettings;
  fileStore?: FileStore;
  logger: Logger;
  /** 现在：够不够格、请求里的今天和 cutoff 都按它（测试里换掉） */
  now?: () => Date;
}): MemoryMerging {
  const running = new Map<string, Promise<MergeRun>>();
  const closing = new AbortController();

  async function run(conversationId: string): Promise<MergeRun> {
    const mergeId = generateId();
    const editor = service.merge({ replyId: mergeId, signal: closing.signal });
    const at = now();
    const snapshot = await editor.snapshot(conversationId);
    if (!snapshot.memories.some((memory) => mergeable(memory, at))) {
      return { kind: 'nothing', reason: 'no-candidates' };
    }
    const current = settings();
    const store = await storage.openConversation(conversationId);
    // 这次合并交成的改动：同一次合并里交了几次（同一步里调了两次）时累加，往事有一次变了就算变了
    const changes: MergeChanges = { digest: false, updated: 0, deleted: 0 };
    const tool = createMergeTool(async (input) => {
      const outcome = await editor.submit(conversationId, input);
      if (outcome.ok) {
        changes.digest ||= outcome.changes.digest;
        changes.updated += outcome.changes.updated;
        changes.deleted += outcome.changes.deleted;
      }
      return outcome;
    });
    const { outcome } = await runMemoryMerge({
      conversationId,
      store,
      settings: current,
      prompts,
      digest: snapshot.digest,
      memories: snapshot.memories,
      now: at,
      tool: { definition: tool, env: {} },
      ...(fileStore ? { fileStore } : {}),
      logger,
      abortSignal: closing.signal,
      mergeId,
    });
    switch (outcome) {
      case 'submitted':
        return changes.digest || changes.updated > 0 || changes.deleted > 0
          ? { kind: 'merged', ...changes }
          : { kind: 'nothing', reason: 'unchanged' };
      case 'declined':
        return { kind: 'nothing', reason: 'declined' };
      case 'conflict':
        return { kind: 'failed', reason: 'conflict' };
      case 'exhausted':
        return { kind: 'failed', reason: 'exhausted' };
      case 'aborted':
        return { kind: 'failed', reason: 'aborted' };
      case 'failed':
        return { kind: 'failed', reason: 'error' };
    }
  }

  return {
    async merge(conversationId) {
      if (closing.signal.aborted) return { kind: 'failed', reason: 'aborted' };
      if (running.has(conversationId)) return { kind: 'busy' };
      const task = run(conversationId).catch((error: unknown): MergeRun => {
        // 取快照、读设置、打开会话出错（核心那一段从不抛错）
        if (closing.signal.aborted) return { kind: 'failed', reason: 'aborted' };
        logger.warn(
          {
            conversationId,
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          },
          'memory_merge.failed',
        );
        return { kind: 'failed', reason: 'error' };
      });
      running.set(conversationId, task);
      try {
        return await task;
      } finally {
        running.delete(conversationId);
      }
    },
    async close() {
      closing.abort();
      await Promise.all(running.values());
    },
  };
}

/** 定时合并的时刻：每天这个钟点（本机时区） */
export const mergeHour = 4;

/** 定时器最长多久重看一次（电脑睡眠、改了系统时间也能发现） */
const maxWaitMs = 60_000;

/** 今天（本机时区）的定时合并时刻 */
function todaySlot(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), mergeHour);
}

/**
 * 定时合并（核心服务启动时开始）：每天 04:00（本机时区）一次，逐个合并够格的会话。到点的判断只看今天：现在已过今天
 * 的 04:00、上一次定时合并开始在它之前（含从没做过）就做；所以启动时今天的 04:00 已过、今天还没做过，开始以后补做
 * 一次（定时器的第一次检查，不挡启动），今天 04:00 之前启动的等到 04:00（昨天错过的不补）。
 * 做的时候先记下这一次开始的时间（存在库里，重启以后还在；开关关着的那一次也记，当天拨开不补），再看开关
 * （enabled，记忆的总开关和定期合并都开着），关着时不发请求。会话按建立的先后一个一个合并，一个会话失败（含冲突、
 * 正在立即合并）不影响别的，等第二天。stop 时不再到点，进行中的那一轮做完当前的会话（合并由 merging.close 中止）
 */
export function startMemoryMergeSchedule({
  storage,
  merging,
  enabled,
  logger,
  clock = systemClock,
}: {
  storage: Pick<Storage, 'overviews' | 'lastScheduledMerge' | 'setLastScheduledMerge'>;
  merging: Pick<MemoryMerging, 'merge'>;
  enabled: () => boolean;
  logger: Logger;
  clock?: Clock;
}): { stop: () => Promise<void>; settled: () => Promise<void> } {
  let stopped = false;
  let timer: unknown;
  let running: Promise<void> = Promise.resolve();

  /** 到点了没有：已过今天的 04:00，上一次在它之前（含从没做过） */
  async function due(now: Date): Promise<boolean> {
    const slot = todaySlot(now);
    if (now < slot) return false;
    const last = await storage.lastScheduledMerge();
    return last === undefined || Date.parse(last) < slot.getTime();
  }

  async function round(now: Date): Promise<void> {
    await storage.setLastScheduledMerge(now.toISOString());
    if (!enabled()) {
      logger.info({}, 'memory_merge.schedule_skipped');
      return;
    }
    const conversations = await storage.overviews({ textChars: 0 });
    const counts = { merged: 0, nothing: 0, busy: 0, failed: 0 };
    logger.info({ conversations: conversations.length }, 'memory_merge.schedule_start');
    for (const { id } of conversations) {
      if (stopped) break;
      const result = await merging.merge(id);
      counts[result.kind]++;
    }
    logger.info({ ...counts, ...(stopped ? { stopped: true } : {}) }, 'memory_merge.schedule_end');
  }

  async function check(): Promise<void> {
    try {
      const now = clock.now();
      if (await due(now)) await round(now);
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        'memory_merge.schedule_failed',
      );
    }
  }

  /** 等到下一次检查：今天 04:00 还没到时等到那时，否则等到明天 04:00；最长 maxWaitMs */
  function arm(): void {
    if (stopped) return;
    const now = clock.now();
    let next = todaySlot(now);
    if (now >= next)
      next = new Date(next.getFullYear(), next.getMonth(), next.getDate() + 1, mergeHour);
    const wait = Math.min(Math.max(next.getTime() - now.getTime(), 0), maxWaitMs);
    timer = clock.setTimeout(tick, wait);
  }

  function tick(): void {
    timer = undefined;
    if (stopped) return;
    running = check().then(arm);
  }

  // 第一次检查放到下一轮事件循环：启动的其余事先做完
  timer = clock.setTimeout(tick, 0);
  return {
    /** 不再到点；进行中的那一轮在当前的会话做完以后停下，等它结束再返回 */
    async stop() {
      stopped = true;
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
      await running;
    },
    /** 正在进行的那一次检查（和那一轮合并）做完（测试用） */
    settled: () => running,
  };
}
