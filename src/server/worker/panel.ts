import { errorKind, formatRef, parseRef, type Logger } from '../../core/index.js';
import type { SavedFiles } from '../send-files/saved-files.js';
import type { Gists } from '../gists/service.js';
import type { Clock } from '../tasks/service.js';
import type { WorkerDetail, WorkerRow } from '../types.js';
import type { WorkerProcesses } from './process.js';
import { excerptOf } from './texts.js';
import type { WorkerRecord, WorkersDb } from './workers-db.js';

// 给面板看的 worker：一行（列表、时间线、「此刻」用）、点开的详情，和变了时推的事件。类型和说明见 types.ts 的 WorkerRow

/** 同一个 worker 至少隔这么久（毫秒）推一次；结束的那次不等 */
const pushEveryMs = 1000;

/** 正在做的一个（见 service.ts 的 Job） */
type Current = { worker: WorkerRecord; background: boolean };

export type WorkerPanel = {
  /** 正在做的变了：推这一行；离上次推不到一秒的，到一秒时再推那时的样子 */
  changed(ref: string): void;
  /** 结束了：马上推，之后不再推 */
  ended(worker: WorkerRecord): void;
  /** 标题、摘要生成好了：推这一行，结束了的也推 */
  titled(ref: string): void;
  rowOf(worker: WorkerRecord): WorkerRow;
  /** 正在做的，按派出的先后（hello 里带着） */
  running(): WorkerRow[];
  /** 一个 worker 的详情；编号写得不对、没有、清理掉了时 undefined */
  detail(ref: string): WorkerDetail | undefined;
  /** 一次回复派出的，按是哪次工具调用（历史消息里带着） */
  ofReply(replyId: string): ReadonlyMap<string, WorkerRow>;
  /** 退出：不再推 */
  close(): void;
};

export function createWorkerPanel({
  db,
  saved,
  processes,
  current,
  broadcast,
  gists,
  clock,
  logger,
}: {
  db: Pick<WorkersDb, 'get' | 'ofReply'>;
  saved: Pick<SavedFiles, 'of'>;
  processes: Pick<WorkerProcesses, 'progress' | 'steps'>;
  /** 正在做的，按编号（不带 #），按派出的先后 */
  current: ReadonlyMap<string, Current>;
  /** 推一个 worker 事件 */
  broadcast: (row: WorkerRow) => void;
  /** 标题和摘要；没有时行里都不带 */
  gists?: Pick<Gists, 'ofWorker'> | undefined;
  clock: Clock;
  logger: Logger;
}): WorkerPanel {
  /** 刚推过、还不到一秒的；stale 是这期间又变了 */
  const pushed = new Map<string, { timer: unknown; stale: boolean }>();

  function stateOf({ ref, status }: WorkerRecord): WorkerRow['status'] {
    if (status !== 'running') return status;
    const job = current.get(ref);
    // 记着执行中、却没有在做的：上次运行没做完，马上要作废（见 service.ts 的 start）
    if (!job) return 'voided';
    return job.background ? 'background' : 'running';
  }

  function rowOf(worker: WorkerRecord): WorkerRow {
    const { step, tool } = processes.progress(worker.workerId);
    const { toolCallId, endedAt, usage } = worker;
    const working = worker.status === 'running';
    return {
      ref: formatRef(worker.ref),
      conversationId: worker.conversationId,
      replyId: worker.replyId,
      ...(toolCallId === undefined ? {} : { toolCallId }),
      excerpt: excerptOf(worker.instructions),
      ...gists?.ofWorker(worker),
      status: stateOf(worker),
      startedAt: worker.startedAt,
      ...(endedAt === undefined ? {} : { endedAt }),
      ...(step === undefined ? {} : { step }),
      ...(working && tool
        ? { tool: { name: tool.name, ...(tool.title === undefined ? {} : { title: tool.title }) } }
        : {}),
      ...(usage ? { usage } : {}),
    };
  }

  /** 推一行。出错只记日志，不影响 worker */
  function push(worker: WorkerRecord): void {
    try {
      broadcast(rowOf(worker));
    } catch (error) {
      logger.error(
        {
          conversationId: worker.conversationId,
          ref: worker.ref,
          errorType: errorKind(error),
        },
        'worker.push_failed',
      );
    }
  }

  function changed(ref: string): void {
    const job = current.get(ref);
    if (job?.worker.status !== 'running') return;
    const last = pushed.get(ref);
    if (last) {
      last.stale = true;
      return;
    }
    push(job.worker);
    const entry = {
      stale: false,
      timer: clock.setTimeout(() => {
        pushed.delete(ref);
        if (entry.stale) changed(ref);
      }, pushEveryMs),
    };
    pushed.set(ref, entry);
  }

  return {
    changed,

    ended(worker) {
      clock.clearTimeout(pushed.get(worker.ref)?.timer);
      pushed.delete(worker.ref);
      push(worker);
    },

    titled(ref) {
      if (current.get(ref)?.worker.status === 'running') {
        changed(ref);
        return;
      }
      const worker = db.get(ref);
      if (worker) push(worker);
    },

    rowOf,

    running: () =>
      [...current.values()].flatMap(({ worker }) =>
        worker.status === 'running' ? [rowOf(worker)] : [],
      ),

    detail(text) {
      const ref = parseRef(text);
      const worker = ref === undefined ? undefined : (current.get(ref)?.worker ?? db.get(ref));
      if (!worker) return undefined;
      const { status, result } = worker;
      return {
        ...rowOf(worker),
        instructions: worker.instructions,
        ...(status === 'completed' && result !== undefined ? { conclusion: result } : {}),
        ...(status === 'failed' && result !== undefined ? { error: result } : {}),
        steps: processes.steps(worker.workerId),
        files: saved.of(worker.workerId).map(({ ref: fileRef, name, mediaType, bytes }) => ({
          ref: formatRef(fileRef),
          name,
          mediaType,
          bytes,
        })),
      };
    },

    ofReply: (replyId) =>
      new Map(
        db
          .ofReply(replyId)
          .flatMap((worker) =>
            worker.toolCallId === undefined
              ? []
              : [[worker.toolCallId, rowOf(current.get(worker.ref)?.worker ?? worker)] as const],
          ),
      ),

    close() {
      for (const { timer } of pushed.values()) clock.clearTimeout(timer);
      pushed.clear();
    },
  };
}
