import type { LanguageModelUsage } from 'ai';
import type { FailureKind } from './failure.js';
import { addUsage, combineSteps, toCallTokens } from './model.js';
import type { CallSource } from './storage/types.js';

/** 接连请求同一家来源的那几次 */
type SourceRun = {
  sourceId: string;
  model: string;
  attempts: number;
  failure?: FailureKind | undefined;
  /** 它答完的各步的用量 */
  steps: LanguageModelUsage[];
};

/** 记一次模型调用请求过哪几家来源，结束时写进 model_call_sources（见 recordModelCall） */
export type SourceRuns = {
  /** 要向这一家发一次请求。没有 id 的（调用方只给了一个模型）也记，只是不写进表里 */
  request: (sourceId: string, model: string) => void;
  /** 刚请求的那一家失败了、不再试了。之后又接着请求它（只有一家时）就不算 */
  failed: (kind: FailureKind) => void;
  /** 刚请求的那一家答完了一步，这一步的用量算进总数 */
  stepDone: (usage: LanguageModelUsage) => void;
  /** 接下来换一家，或者又从前面的一家用起：再请求时另起一行，同一家也是 */
  next: () => void;
  /** 最后请求的模型；还没有请求过时为 undefined */
  lastModel: () => string | undefined;
  /** 写进表里的各行。没有正常结束的整次不记用量，这时 withUsage 为 false，各行也都没有 */
  rows: (withUsage: boolean) => CallSource[];
};

export function trackSourceRuns(): SourceRuns {
  const runs: SourceRun[] = [];
  let current: SourceRun | undefined;

  /** 它答完的各步加起来，各行加起来就是整次的。失败的那一步读到报错就停了，没有用量 */
  const usageOf = ({ steps }: SourceRun) =>
    steps.length === 0 ? undefined : combineSteps(steps.reduce(addUsage), steps);

  return {
    request(sourceId, model) {
      if (!current) {
        current = { sourceId, model, attempts: 0, steps: [] };
        runs.push(current);
      }
      current.attempts++;
      current.failure = undefined;
    },
    failed(kind) {
      if (current) current.failure = kind;
    },
    stepDone(usage) {
      current?.steps.push(usage);
    },
    next() {
      current = undefined;
    },
    lastModel: () => runs.at(-1)?.model,
    rows: (withUsage) =>
      runs
        .filter(({ sourceId }) => sourceId !== '')
        .map((run) => {
          const { sourceId, model, attempts, failure } = run;
          const usage = withUsage ? usageOf(run) : undefined;
          return {
            sourceId,
            model,
            attempts,
            ...(failure === undefined ? {} : { failure }),
            ...(usage && toCallTokens(usage)),
          };
        }),
  };
}
