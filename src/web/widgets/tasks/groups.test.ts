import { describe, expect, it } from 'vitest';
import { daySlots, dayLabel, flyingOf, groupTasks } from './groups';
import type { Slot, TaskLike } from './groups';

const MIN = 60_000;
const HOUR = 60 * MIN;
/* 假时钟：2026-12-02 周三 19:39:00（东八区，UTC 11:39），任务的时刻都从它往后推 */
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);
const TZ = 'Asia/Shanghai';
const timed = (id: number, afterMs: number, conv = 'a'): TaskLike => ({
  id,
  nextDueAt: new Date(NOW + afterMs).toISOString(),
  conversation: { id: conv },
});
const watch = (id: number, conv = 'a'): TaskLike => ({
  id,
  monitor: {},
  conversation: { id: conv },
});

describe('任务分组', () => {
  it('定时的在前、监听的在后，各照传进来的先后；只看一个会话时别的会话的不算，空的组也在', () => {
    const tasks = [watch(1), timed(2, HOUR, 'b'), watch(3, 'b'), timed(4, HOUR)];
    const ids = (conv: string | null) =>
      groupTasks(tasks, conv).map((g) => [g.label, g.tasks.map((t) => t.id)]);
    expect(ids(null)).toEqual([
      ['定时', [2, 4]],
      ['监听', [1, 3]],
    ]);
    expect(ids('b')).toEqual([
      ['定时', [2]],
      ['监听', [3]],
    ]);
    expect(ids('c')).toEqual([
      ['定时', []],
      ['监听', []],
    ]);
  });
});

describe('日期小标题', () => {
  it('按核心服务的时区算日子：东八区 19:39 的三小时后是今天，四小时多以后是明天', () => {
    expect(dayLabel(NOW + 3 * HOUR, TZ, NOW)).toBe('今天');
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, TZ, NOW)).toBe('明天');
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, 'America/Los_Angeles', NOW)).toBe('今天');
  });
});

describe('定时任务按日子排开', () => {
  const slotsAt = (tasks: TaskLike[], now: number) => daySlots(groupTasks(tasks)[0], TZ, now);
  const read = (slots: Slot<TaskLike>[]) =>
    slots.map((s) => ('task' in s ? `${s.task.id}${s.today ? ' 今天' : ''}` : s.label));

  it('每天一个小标题，下面从近到远；没有任务的日子不出现', () => {
    expect(read(slotsAt([timed(1, 30 * HOUR), timed(2, 2 * HOUR), timed(3, HOUR)], NOW))).toEqual([
      '今天',
      '3 今天',
      '2 今天',
      '12-04 周五',
      '1',
    ]);
  });
  it('过了零点名字跟着变，还是原来那几格', () => {
    const tasks = [timed(1, 6 * HOUR), timed(2, 30 * HOUR)];
    const before = slotsAt(tasks, NOW);
    const after = slotsAt(tasks, NOW + 5 * HOUR); // 12-03 00:39
    expect(read(before)).toEqual(['明天', '1', '12-04 周五', '2']);
    expect(read(after)).toEqual(['今天', '1 今天', '明天', '2']);
    expect(after.map((s) => s.key)).toEqual(before.map((s) => s.key));
  });
  it('到点了还没处理的算今天；下次触发换到别的日子是另一格', () => {
    const late = slotsAt([timed(1, -30 * HOUR)], NOW);
    expect(read(late)).toEqual(['今天', '1 今天']);
    expect(slotsAt([timed(1, 24 * HOUR)], NOW)[1].key).not.toBe(late[1].key);
  });
});

describe('从卡片打开整页时哪几行飞', () => {
  const rows = (groups: string) => [...groups].map((group, i) => ({ group, i }));
  it.each([
    ['ttw', 't'],
    ['tww', 'w'],
    ['tw', 't'],
    ['', ''],
  ])('露着 %s：只有占多数的一组飞，一样多时是靠上的', (shown, group) => {
    const flying = flyingOf(rows(shown));
    expect([...new Set(flying.map((r) => r.group))].join('')).toBe(group);
    expect(flying).toHaveLength(rows(shown).filter((r) => r.group === group).length);
  });
});
