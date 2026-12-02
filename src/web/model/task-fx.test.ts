import { beforeEach, describe, expect, it } from 'vitest';
import type { ConversationRow } from '../../server/types';
import { db } from './db';
import { replayOnly } from './swap-rules';
import { applyReset, applyTask, applyTasks } from './sync';
import { taskFx } from './task-fx';
import type { TaskRow, TodaySummary } from './types';

/* 任务的变化：整批换（第一次连上、重连后重新取到）算按现场补发的，SSE 推来的任务行是实时的；
   「任务」卡片据此决定大字的单位换了（分钟后 → 小时后）放不放换字的动画 */
const task = (id: number, nextDueAt: string): TaskRow =>
  ({
    id,
    conversation: { id: 'c', platform: 'web', kind: 'web' },
    schedule: { kind: 'once', at: nextDueAt },
    scheduleText: '一次性',
    status: 'active',
    nextDueAt,
    dueCount: 0,
    requestedBy: { name: '小明' },
    createdAt: '2026-12-02T10:00:00.000Z',
    action: '提醒',
  }) as unknown as TaskRow;
const today = {} as TodaySummary;

describe('任务的补发与实时', () => {
  beforeEach(() => db.reset());

  it('整批取到（第一次连上、重连后）：算补发的', () => {
    const prev = taskFx.mark();
    applyTasks([task(1, '2026-12-02T12:00:00.000Z')]);
    const next = taskFx.mark();
    expect(next.replay).toBeGreaterThan(prev.replay);
    expect(next.live).toBe(prev.live);
    expect(replayOnly(prev, next)).toBe(true);
  });

  it('开发模式整批换数据：算补发的', () => {
    const prev = taskFx.mark();
    applyReset([] as ConversationRow[], today);
    const next = taskFx.mark();
    expect(next.replay).toBeGreaterThan(prev.replay);
    expect(next.live).toBe(prev.live);
  });

  it('服务推来的任务行（新建、到点、完成、取消）：算实时的', () => {
    applyTasks([task(1, '2026-12-02T12:00:00.000Z')]);
    const prev = taskFx.mark();
    applyTask(task(2, '2026-12-02T13:00:00.000Z'));
    const next = taskFx.mark();
    expect(next.live).toBeGreaterThan(prev.live);
    expect(replayOnly(prev, next)).toBe(false);
  });
});
