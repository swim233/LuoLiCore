import {
  errorKind,
  type Logger,
  type WorkerAttempt,
  type WorkerWatcher,
} from '../../core/index.js';
import { trimToolText } from '../parts.js';
import { createStreamParts, runningTool, type StreamParts } from '../stream-parts.js';
import type { Summarize } from '../tool-summary.js';
import type { LivePart, LiveTool, WorkerPart, WorkerStep } from '../types.js';
import { isLocked, type WorkerRecord, type WorkersDb } from './workers-db.js';

// worker 的过程：每一步想了什么、写了什么、调用了什么，走完一步在 workers.db 里存一次，中途退出的也看得到做过的几步。只给
// 用户看，不发给模型。段的样子和「此刻」的现场是同一套（stream-parts.ts），另外再截短一次（见 storedStep）。
//
// 一步请求了几次时（SDK 重来、断了接着请求）只留写回给模型的那几次，由核心说是哪几次（见 WorkerWatcher）。
//
// 流里只在内存里记下，写库在后台按先后做。里面有群里别人的话和网页的内容：不进日志，写不进去时也只记第几步和错误的种类

/** 一段思考、一段文字最多留这么多个字符 */
const maxTextChars = 4000;

/** 一步存成的 JSON 最多多少字节 */
const maxStepBytes = 100 * 1024;

/** 库被别的进程锁着时隔多久（毫秒）再写，一共写几次 */
const retryMs = 1000;
const maxTries = 3;

/** 一个正在做的：做到第几步，这一步收到的段 */
type Progress = { step: number; parts: LivePart[] };

/** 走完了、还没写进库的一步 */
type Unwritten = {
  worker: Pick<WorkerRecord, 'workerId' | 'conversationId' | 'replyId' | 'ref'>;
  step: number;
  parts: readonly LivePart[];
};

export type WorkerProcesses = {
  /** 旁听一个 worker（交给核心）；changed 在进到下一步、开始和结束一次工具调用时调 */
  watch(worker: Unwritten['worker'], changed: () => void): WorkerWatcher;
  /** 它结束了：没走完的那一步不要 */
  end(workerId: string): void;
  /** 做到第几步（没在做的是走完的最后一步，一步都没有时没有），正在执行哪个工具 */
  progress(workerId: string): { step?: number; tool?: LiveTool };
  /** 到此刻为止的各步，按先后；正在做的带着没走完的那一步 */
  steps(workerId: string): WorkerStep[];
  /** 退出：等排着的写完，库还锁着的不再等 */
  close(): Promise<void>;
};

export function createProcesses({
  db,
  logger,
  now,
  redact,
  summarize,
}: {
  db: Pick<WorkersDb, 'addStep' | 'stepsOf' | 'lastStep'>;
  logger: Logger;
  now: () => Date;
  /** 和「此刻」用同一个 */
  redact: (text: string) => string;
  summarize: Summarize;
}): WorkerProcesses {
  const running = new Map<string, Progress>();
  const unwritten = new Set<Unwritten>();
  let writing = Promise.resolve();
  let closing = false;

  const pendingOf = (workerId: string) =>
    [...unwritten].filter(({ worker }) => worker.workerId === workerId);

  /** 写一步。不抛错 */
  async function write(item: Unwritten): Promise<void> {
    const { worker, step, parts } = item;
    for (let tries = 1; ; tries++) {
      // 第一次也让开：正在读的流先往下走
      await new Promise((resolve) => setTimeout(resolve, tries === 1 ? 0 : retryMs));
      try {
        // 第几步另有一列
        const content = JSON.stringify({ ...storedStep(step, parts), step: undefined });
        db.addStep(worker.workerId, step, content);
        break;
      } catch (error) {
        if (isLocked(error) && tries < maxTries && !closing) continue;
        const { errstr } = error as { errstr?: string };
        logger.error(
          {
            conversationId: worker.conversationId,
            replyId: worker.workerId,
            parentReplyId: worker.replyId,
            ref: worker.ref,
            step,
            errorType: errstr ?? errorKind(error),
          },
          'worker.step_failed',
        );
        break;
      }
    }
    unwritten.delete(item);
  }

  return {
    watch(worker, changed) {
      const progress: Progress = { step: 0, parts: [] };
      running.set(worker.workerId, progress);
      // 各次请求收到的段
      const attempts = new WeakMap<WorkerAttempt, { parts: LivePart[]; stream: StreamParts }>();
      return {
        begin(step) {
          Object.assign(progress, { step, parts: [] });
          changed();
        },
        attempt(step) {
          const parts: LivePart[] = [];
          const stream = createStreamParts({
            parts,
            step,
            changed: ({ type }) => {
              if (type === 'tool-start' || type === 'tool-end') changed();
            },
            now: () => now().toISOString(),
            redact,
            summarize,
          });
          const attempt: WorkerAttempt = (chunk) => stream.apply(chunk);
          attempts.set(attempt, { parts, stream });
          // 重来的那次从头显示
          progress.parts = parts;
          return attempt;
        },
        done(step, kept) {
          const parts = kept.flatMap((attempt) => {
            const known = attempts.get(attempt);
            known?.stream.settle();
            return known?.parts ?? [];
          });
          if (progress.step === step) progress.parts = parts;
          const item = { worker, step, parts };
          unwritten.add(item);
          writing = writing.then(() => write(item));
        },
      };
    },

    end(workerId) {
      running.delete(workerId);
    },

    progress(workerId) {
      const progress = running.get(workerId);
      if (progress && progress.step > 0) {
        const tool = runningTool(progress.parts);
        return { step: progress.step, ...(tool ? { tool } : {}) };
      }
      const step = pendingOf(workerId).at(-1)?.step ?? db.lastStep(workerId);
      return step === undefined ? {} : { step };
    },

    steps(workerId) {
      const steps = [
        ...db.stepsOf(workerId).map(({ step, content }): WorkerStep => ({
          step,
          ...(JSON.parse(content) as Omit<WorkerStep, 'step'>),
        })),
        ...pendingOf(workerId).map(({ step, parts }) => storedStep(step, parts)),
      ];
      const progress = running.get(workerId);
      if (progress && progress.step > (steps.at(-1)?.step ?? 0)) {
        steps.push(storedStep(progress.step, progress.parts));
      }
      return steps;
    },

    close() {
      closing = true;
      return writing;
    },
  };
}

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * 一步存下来的样子。思考、文字各截到 maxTextChars；整步存成 JSON 超过 maxStepBytes 时，从最后一个工具往前去掉结果的文字，
 * 还不够再去掉参数，仍不够（一步里几百次调用）就去掉末尾的几段，记下去掉了几段
 */
export function storedStep(step: number, live: readonly LivePart[]): WorkerStep {
  const parts = live.map((part): WorkerPart =>
    part.type === 'tool' ? part : { ...part, ...trimToolText(part.text, maxTextChars) },
  );
  let bytes = sizeOf({ parts, omitted: parts.length });
  const shorten = (part: LiveTool, less: Partial<LiveTool>): LiveTool => {
    const shorter = { ...part, ...less };
    bytes += sizeOf(shorter) - sizeOf(part);
    return shorter;
  };
  for (const lessOf of [withoutOutput, withoutInput]) {
    for (let i = parts.length - 1; i >= 0 && bytes > maxStepBytes; i--) {
      const part = parts[i]!;
      if (part.type === 'tool') parts[i] = shorten(part, lessOf(part));
    }
  }
  let omitted = 0;
  while (bytes > maxStepBytes) {
    bytes -= sizeOf(parts.pop()) + 1;
    omitted++;
  }
  return { step, parts, ...(omitted > 0 ? { omitted } : {}) };
}

const withoutOutput = ({ output }: LiveTool): Partial<LiveTool> =>
  output && output.text !== '' ? { output: { ...output, text: '', truncated: true } } : {};
/** 参数截短的写法是以「…」结尾（见 LiveTool.input） */
const withoutInput = ({ input }: LiveTool): Partial<LiveTool> =>
  input.length > 1 ? { input: '…' } : {};
