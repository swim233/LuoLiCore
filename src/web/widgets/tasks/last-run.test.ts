import { describe, expect, it } from 'vitest';
import type { TaskMonitor, TaskRow } from '../../model/types';
import { lastRunLines } from './last-run';

const TZ = 'UTC';
const NOW = Date.parse('2026-11-16T22:00:00Z');

function task(over: Partial<TaskRow> = {}, mon?: Partial<TaskMonitor> | null): TaskRow {
  return {
    status: 'active',
    dueCount: 0,
    monitor:
      mon === null
        ? undefined
        : ({
            description: {},
            line: '',
            trigger: 'new',
            facts: [],
            lastCheckedAt: '2026-11-16T21:38:00Z',
            ...mon,
          } as TaskMonitor),
    ...over,
  } as TaskRow;
}

describe('lastRunLines：详情里「上次执行」写什么', () => {
  it('触发过：后面加一句触发了几次、上次什么时候，最淡', () => {
    const t = task({ dueCount: 2, lastDueAt: '2026-11-16T20:10:00Z' });
    const lines = lastRunLines(t, TZ, NOW);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toEqual({ text: '触发 2 次，上次触发 11-16 20:10', dim: true });
  });
  it('结束了的监听任务：没有检查的情况，只有触发的那一句；一次没触发过就没有', () => {
    const done = task({ status: 'done', dueCount: 1 });
    expect(lastRunLines(done, TZ, NOW)).toEqual([{ text: '触发 1 次', dim: true }]);
    expect(lastRunLines(task({ status: 'cancelled' }), TZ, NOW)).toEqual([]);
  });
  it('定时任务没有这一块', () => {
    expect(lastRunLines(task({ dueCount: 3 }, null), TZ, NOW)).toEqual([]);
  });
});
