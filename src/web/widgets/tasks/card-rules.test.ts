import { describe, expect, it } from 'vitest';
import {
  HERO_UNIT,
  afterLine,
  heroOf,
  nextLabel,
  splitTasks,
  stampsOf,
  ticksOf,
  titleCount,
  untilOf,
} from './card-rules';
import type { TaskLike } from './card-rules';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/* 假时钟：2026-12-02 19:39:00（东八区，UTC 11:39），任务的时刻都从它往后推 */
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);
const TZ = 'Asia/Shanghai';
const sched = (id: number, afterMs: number): TaskLike => ({
  id,
  nextDueAt: new Date(NOW + afterMs).toISOString(),
});
const mon = (id: number): TaskLike => ({ id, monitor: {} });
const ids = (list: TaskLike[]) => list.map((t) => t.id);

describe('下一个任务和之后的任务', () => {
  it('下一个是定时任务里下次触发最近的；之后先是定时任务（从近到远），再是监听任务（照原来的先后）', () => {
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
  it('监听任务没有下次触发，不当下一个；只有监听任务时第一个监听任务是下一个、大字是个数', () => {
    const s = splitTasks([mon(7), mon(8), mon(9)]);
    expect(s.next?.id).toBe(7);
    expect(s.scheduled).toBe(false);
    expect(ids(s.after)).toEqual([8, 9]);
    expect(heroOf(s, 3, NOW)).toEqual({ kind: 'count', n: 3 });
  });
  it('一个任务都没有：没有下一个', () => {
    expect(splitTasks([])).toEqual({ next: null, scheduled: false, after: [] });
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
  it('大字的单位', () => {
    expect(HERO_UNIT).toEqual({ min: '分钟后', hour: '小时后', day: '天后', count: '个任务' });
  });
  it('有定时任务时大字是还有多久，不是个数', () => {
    const s = splitTasks([sched(1, 38 * MIN), mon(2)]);
    expect(heroOf(s, 2, NOW)).toEqual({ kind: 'min', n: 38 });
  });
});

describe('刻度', () => {
  const at = (ms: number) => ticksOf(NOW + ms, NOW);
  it('38 分钟：走过 22 格，第 23 格（序号 22）是现在', () => {
    expect(at(38 * MIN)).toEqual({ walked: 22, head: 22 });
  });
  it('往上取整：37 分钟零 1 毫秒也算 38 分钟', () => {
    expect(at(37 * MIN + 1)).toEqual({ walked: 22, head: 22 });
  });
  it('1 分钟：走过 59 格，最后一格是现在', () => {
    expect(at(MIN)).toEqual({ walked: 59, head: 59 });
    expect(at(0)).toEqual({ walked: 59, head: 59 });
  });
  it('60 分钟：一格都没走，第一格是现在', () => {
    expect(at(60 * MIN)).toEqual({ walked: 0, head: 0 });
  });
  it('超过一小时：全是暗的，没有「现在」那一格', () => {
    expect(at(61 * MIN)).toEqual({ walked: 0, head: null });
    expect(at(3 * HOUR)).toEqual({ walked: 0, head: null });
  });
  it('每过一分钟往前走一格', () => {
    const due = NOW + 38 * MIN;
    expect(ticksOf(due, NOW).walked).toBe(22);
    expect(ticksOf(due, NOW + MIN).walked).toBe(23);
    expect(ticksOf(due, NOW + 2 * MIN).walked).toBe(24);
  });
});

describe('刻度下面的钟点', () => {
  it('一小时以内：那一小时开始的钟点、现在、触发的钟点', () => {
    expect(stampsOf(NOW + 38 * MIN, NOW, TZ)).toEqual({
      start: '19:17',
      now: '现在 19:39',
      end: '20:17',
    });
  });
  it('超过一小时只有触发的钟点；不在今天的带日期', () => {
    expect(stampsOf(NOW + 3 * HOUR, NOW, TZ)).toEqual({ end: '22:39' });
    expect(stampsOf(NOW + 6 * HOUR, NOW, TZ)).toEqual({ end: '12-03 01:39' });
  });
});

describe('下一个任务那一行的钟点', () => {
  it('定时任务写触发的钟点，今天只写钟点，别的天带日期', () => {
    expect(nextLabel(sched(1, 38 * MIN), NOW, TZ)).toBe('20:17');
    expect(nextLabel(sched(1, 2 * DAY), NOW, TZ)).toBe('12-04 19:39');
  });
  it('监听任务写「监听」', () => {
    expect(nextLabel(mon(1), NOW, TZ)).toBe('监听');
  });
});

describe('小形态底下那行小字', () => {
  it('之后还有几个；有执行失败的监听任务时后面接那一截', () => {
    expect(afterLine(14, 0)).toEqual({ rest: '之后还有 14 个', bad: null });
    expect(afterLine(14, 1)).toEqual({ rest: '之后还有 14 个', bad: '1 个监听执行失败' });
  });
  it('之后没有别的任务：只有执行失败时只写那一截；都没有时这一行不出', () => {
    expect(afterLine(0, 2)).toEqual({ rest: null, bad: '2 个监听执行失败' });
    expect(afterLine(0, 0)).toBeNull();
  });
});

describe('标题后面的小字里的数', () => {
  const list = [sched(1, 38 * MIN), sched(2, 3 * HOUR), mon(3)];
  it('大形态、大字是还有多久：写进行中的任务数', () => {
    expect(titleCount(list, 'large', false)).toBe(3);
  });
  it('小形态不写', () => {
    expect(titleCount(list, 'small', false)).toBeNull();
  });
  it('大字就是个数（只有监听任务）时不写，免得同一个数说两遍', () => {
    expect(titleCount([mon(1), mon(2)], 'large', false)).toBeNull();
    expect(titleCount([mon(1), mon(2)], 'small', false)).toBeNull();
  });
  it('全屏照旧写，不看形态、不看有没有定时任务', () => {
    expect(titleCount(list, 'large', true)).toBe(3);
    expect(titleCount([mon(1), mon(2)], 'large', true)).toBe(2);
  });
  it('没有任务：没有', () => {
    expect(titleCount([], 'large', false)).toBeNull();
    expect(titleCount([], 'large', true)).toBeNull();
  });
});
