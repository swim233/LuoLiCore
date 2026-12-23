import { DEFAULT_LABELS } from '@luoli/ui/chat';
import type { WorkerPart, WorkerRow, WorkerState, WorkerStep } from '../../server/types';

export const WORKER_STATE: Record<WorkerState, string> = {
  running: '执行中',
  background: '后台执行中',
  completed: '已完成',
  failed: '执行失败',
  aborted: '已中止',
  voided: '已作废',
};

/** 「12 秒」「4 分 12 秒」 */
export function workerTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}
export const workerElapsed = (r: WorkerRow, now: number) =>
  workerTime((r.endedAt ? Date.parse(r.endedAt) : now) - Date.parse(r.startedAt));

/** 「第 6 步 · 抓取网页 · 2 分 14 秒」 */
export function workerProgress(r: WorkerRow, now: number): string {
  return [
    r.step ? `第 ${r.step} 步` : '',
    r.tool ? (r.tool.title ?? r.tool.name) : '',
    workerElapsed(r, now),
  ]
    .filter(Boolean)
    .join(' · ');
}

export const partMs = (p: WorkerPart) =>
  p.type !== 'text' && p.endedAt ? Date.parse(p.endedAt) - Date.parse(p.startedAt) : undefined;

/** 一步的一行：用了哪些工具（同一个几次写「×2」）、第一个的摘要、有没有失败、是不是还没走完。
 * live：worker 还在执行、这又是最后一步。只有这样的步才算没走完：有还没结束的段，或者还没调用工具（在想、在写） */
export function stepBrief(step: WorkerStep, live: boolean) {
  const tools = step.parts.filter((p) => p.type === 'tool');
  const names = new Map<string, number>();
  for (const t of tools) {
    const n = t.title ?? t.name;
    names.set(n, (names.get(n) ?? 0) + 1);
  }
  const running =
    live && (!tools.length || step.parts.some((p) => p.type !== 'text' && !p.endedAt));
  const title = tools.length
    ? [...names].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join('、')
    : step.parts.some((p) => p.type === 'text')
      ? '撰写结论'
      : running
        ? DEFAULT_LABELS.thinking
        : '思考';
  return {
    title,
    summary: tools[0]?.summary ?? '',
    bad: tools.some((t) => t.ok === false),
    running,
  };
}
