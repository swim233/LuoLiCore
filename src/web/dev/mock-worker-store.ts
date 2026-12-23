/* 模拟核心服务手上的 worker：详情、取和中止、结束，一变就推一行（同 SSE 的 worker 事件）。派出哪些、怎么往前走在 mock-workers.ts */
import type { WorkerDetail, WorkerRow, WorkerState } from '../../server/types';
import { ApiError } from '../model/api';
import { isActive } from '../model/workers';

export function rowOf(d: WorkerDetail): WorkerRow {
  const { instructions, conclusion, error, steps, files, ...row } = d;
  void [instructions, conclusion, error, steps, files];
  return row;
}

/** 做完时拿什么当结论、存什么文件 */
export interface Outcome {
  conclusion?: string;
  summary?: string;
  files?: WorkerDetail['files'];
}

/** 摘要比结束晚这么久推来（真的核心服务是结束以后另发一次请求生成的） */
const SUMMARY_DELAY = 3000;

class MockWorkers {
  private details = new Map<string, WorkerDetail>();
  private outcomes = new Map<string, Outcome>();
  /** 模拟服务接上的：推一行给客户端 */
  onPush: ((row: WorkerRow) => void) | null = null;

  add(d: WorkerDetail, outcome: Outcome) {
    this.details.set(d.ref, d);
    this.outcomes.set(d.ref, outcome);
    this.push(d);
  }
  push(d: WorkerDetail) {
    this.onPush?.(rowOf(d));
  }
  all() {
    return [...this.details.values()];
  }
  get(ref: string) {
    return this.details.get(ref);
  }
  /** 正在做的，按派出的先后（hello 里带的） */
  running(): WorkerRow[] {
    return this.all()
      .filter(isActive)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .map(rowOf);
  }
  detail(ref: string): WorkerDetail {
    const d = this.details.get(ref);
    if (!d) throw new ApiError('未找到此 worker', 404);
    return structuredClone(d);
  }
  finish(d: WorkerDetail, status: WorkerState) {
    if (!isActive(d)) return;
    const outcome = this.outcomes.get(d.ref);
    const now = new Date().toISOString();
    // 同核心服务：没走完、又没执行工具的那一步不留
    const last = d.steps.at(-1);
    if (status !== 'completed' && last?.parts.every((p) => p.type === 'reasoning' && !p.endedAt)) {
      d.steps.pop();
      d.step = d.steps.at(-1)?.step;
    }
    for (const step of d.steps)
      for (const p of step.parts)
        if (p.type === 'tool' && !p.endedAt)
          Object.assign(p, { endedAt: now, ok: false, error: '工具调用未完成' });
        else if (p.type === 'reasoning' && !p.endedAt) p.endedAt = now;
    d.status = status;
    d.endedAt = now;
    delete d.tool;
    if (status === 'completed') {
      d.conclusion = outcome?.conclusion || '20 个营地的对照表已整理完，可过夜的有 12 个。';
      d.files = outcome?.files ?? [];
    }
    if (status === 'failed') d.error = '请求模型服务失败（429）';
    this.push(d);
    const summary = outcome?.summary;
    if (status === 'completed' && summary)
      setTimeout(() => {
        if (this.details.get(d.ref) !== d) return;
        d.summary = summary;
        this.push(d);
      }, SUMMARY_DELAY);
  }
  clear() {
    this.details.clear();
    this.outcomes.clear();
  }
}
export const mockWorkers = new MockWorkers();
