import { describe, expect, it } from 'vitest';
import { chipEdges, scheduleParts, splitTasks, titleCount, untilOf, untilText } from './card-rules';
import type { TaskLike } from './card-rules';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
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
  it('同一时刻触发的按 id', () => {
    const s = splitTasks([sched(9, HOUR), sched(4, HOUR)]);
    expect(s.next?.id).toBe(4);
    expect(ids(s.after)).toEqual([9]);
  });
  it('监听任务没有下次触发，不当下一个；只有监听任务时第一个监听任务排在最前，但不是「定时」的下一个', () => {
    const s = splitTasks([mon(7), mon(8), mon(9)]);
    expect(s.next?.id).toBe(7);
    expect(s.scheduled).toBe(false);
    expect(ids(s.after)).toEqual([8, 9]);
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
  it('已经过了触发的时刻（服务还没来得及处理）：1 分钟', () => {
    expect(at(0)).toEqual({ kind: 'min', n: 1 });
    expect(at(-5 * MIN)).toEqual({ kind: 'min', n: 1 });
  });
  it('60 分钟起写小时，往下取整，到 48 小时之前', () => {
    expect(at(60 * MIN)).toEqual({ kind: 'hour', n: 1 });
    expect(at(61 * MIN)).toEqual({ kind: 'hour', n: 1 });
    expect(at(3 * HOUR)).toEqual({ kind: 'hour', n: 3 });
    expect(at(3 * HOUR + 59 * MIN)).toEqual({ kind: 'hour', n: 3 });
    expect(at(47 * HOUR)).toEqual({ kind: 'hour', n: 47 });
  });
  it('48 小时起写天，往下取整', () => {
    expect(at(48 * HOUR)).toEqual({ kind: 'day', n: 2 });
    expect(at(5 * DAY)).toEqual({ kind: 'day', n: 5 });
    expect(at(5 * DAY + 23 * HOUR)).toEqual({ kind: 'day', n: 5 });
  });
});

describe('下一个任务身上的小标签', () => {
  const text = (ms: number) => untilText(NOW + ms, NOW);
  it('写成数加单位：「23 分钟后」「3 小时后」「5 天后」', () => {
    expect(text(23 * MIN)).toBe('23 分钟后');
    expect(text(3 * HOUR)).toBe('3 小时后');
    expect(text(5 * DAY)).toBe('5 天后');
  });
});

describe('标题后面的小字里的数', () => {
  it('写进行中的任务数，有没有定时任务都写（大字没有了，不会说两遍）', () => {
    expect(titleCount([sched(1, 38 * MIN), sched(2, 3 * HOUR), mon(3)])).toBe(3);
    expect(titleCount([mon(1), mon(2)])).toBe(2);
  });
});

describe('chipEdges：一排小标签两头还有没有被滚走的', () => {
  it('差不到 1 像素算到头（缩放下滚动位置是小数）', () => {
    expect(chipEdges(0.6, 400, 900).start).toBe(false);
    expect(chipEdges(499.4, 400, 900).end).toBe(false);
    expect(chipEdges(1.5, 400, 900).start).toBe(true);
    expect(chipEdges(498.5, 400, 900).end).toBe(true);
  });
});

describe('周期那句的分段', () => {
  it('在「 · 」和「，」前面切，分隔的符号跟着后一段，拼起来是原句；没有分隔的是一整段', () => {
    expect(scheduleParts('一次性 · 12-23 02:00')).toEqual(['一次性', ' · 12-23 02:00']);
    expect(scheduleParts('每周一 10:00，到 2027-03-01 为止')).toEqual([
      '每周一 10:00',
      '，到 2027-03-01 为止',
    ]);
    expect(scheduleParts('每天 08:30')).toEqual(['每天 08:30']);
  });
});
