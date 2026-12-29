import { describe, expect, it } from 'vitest';
import { splitTasks, untilOf } from './card-rules';
import type { TaskLike } from './card-rules';

const MIN = 60_000;
const HOUR = 60 * MIN;
/* 假时钟：2026-12-02 19:39:00（东八区，UTC 11:39），任务的时刻都从它往后推 */
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);
const sched = (id: number, afterMs: number): TaskLike => ({
  id,
  nextDueAt: new Date(NOW + afterMs).toISOString(),
});
const mon = (id: number): TaskLike => ({ id, monitor: {} });
const ids = (list: TaskLike[]) => list.map((t) => t.id);

describe('下一个任务和其余的任务', () => {
  it('下一个是定时任务里下次触发最近的；其余先是定时任务（从近到远），再是监听任务（照原来的先后）', () => {
    const s = splitTasks([mon(1), sched(2, 3 * HOUR), sched(3, HOUR), mon(4), sched(5, 2 * HOUR)]);
    expect(s.next?.id).toBe(3);
    expect(s.scheduled).toBe(true);
    expect(ids(s.after)).toEqual([5, 2, 1, 4]);
  });
});

describe('还有多久', () => {
  const at = (ms: number) => untilOf(NOW + ms, NOW);
  it('不到 60 分钟写分钟，往上取整，最少 1', () => {
    expect(at(MIN)).toEqual({ kind: 'min', n: 1 });
    expect(at(38 * MIN)).toEqual({ kind: 'min', n: 38 });
    expect(at(38 * MIN - 1)).toEqual({ kind: 'min', n: 38 });
    expect(at(37 * MIN + 1)).toEqual({ kind: 'min', n: 38 });
    expect(at(59 * MIN)).toEqual({ kind: 'min', n: 59 });
    expect(at(10_000)).toEqual({ kind: 'min', n: 1 });
  });
  it('60 分钟起写小时，往下取整，到 48 小时之前', () => {
    expect(at(60 * MIN)).toEqual({ kind: 'hour', n: 1 });
    expect(at(61 * MIN)).toEqual({ kind: 'hour', n: 1 });
    expect(at(3 * HOUR)).toEqual({ kind: 'hour', n: 3 });
    expect(at(3 * HOUR + 59 * MIN)).toEqual({ kind: 'hour', n: 3 });
    expect(at(47 * HOUR)).toEqual({ kind: 'hour', n: 47 });
  });
});
