import { describe, expect, it } from 'vitest';
import { agendaDays, dayLabel } from './agenda';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/* 假时钟：2026-12-02 周三 19:39:00（东八区，UTC 11:39） */
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);
const TZ = 'Asia/Shanghai';
const task = (id: number, afterMs: number) => ({
  id,
  nextDueAt: new Date(NOW + afterMs).toISOString(),
});

describe('日程里一组的名字', () => {
  it('今天、明天，再远的写月-日加星期', () => {
    expect(dayLabel(NOW + 38 * MIN, TZ, NOW)).toBe('今天');
    expect(dayLabel(NOW + 6 * HOUR, TZ, NOW)).toBe('明天');
    expect(dayLabel(NOW + 2 * DAY, TZ, NOW)).toBe('12-04 周五');
    expect(dayLabel(NOW + 10 * DAY, TZ, NOW)).toBe('12-12 周六');
  });
  it('按核心服务的时区算日子：东八区 19:39 的三小时后已经是明天', () => {
    expect(dayLabel(NOW + 3 * HOUR, TZ, NOW)).toBe('今天');
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, TZ, NOW)).toBe('明天');
    // 同一个时刻在西八区还是当天
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, 'America/Los_Angeles', NOW)).toBe('今天');
  });
  it('不是今年的带上年', () => {
    expect(dayLabel(NOW + 40 * DAY, TZ, NOW)).toBe('2027-01-11 周一');
  });
});

describe('定时任务按日子分组', () => {
  it('按日子从近到远，同一天按触发的先后，没有任务的日子不出现', () => {
    const groups = agendaDays(
      [
        task(1, 2 * DAY),
        task(2, 38 * MIN),
        task(3, 3 * HOUR),
        task(4, 6 * HOUR),
        task(5, 10 * DAY),
      ],
      TZ,
      NOW,
    );
    expect(groups.map((g) => [g.label, g.items.map((t) => t.id)])).toEqual([
      ['今天', [2, 3]],
      ['明天', [4]],
      ['12-04 周五', [1]],
      ['12-12 周六', [5]],
    ]);
  });
  it('同一时刻触发的按 id', () => {
    const [g] = agendaDays([task(9, HOUR), task(4, HOUR)], TZ, NOW);
    expect(g.items.map((t) => t.id)).toEqual([4, 9]);
  });
  it('已经过了触发的时刻、服务还没处理的算今天', () => {
    const groups = agendaDays([task(1, -5 * MIN), task(2, HOUR)], TZ, NOW);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('今天');
    expect(groups[0].items.map((t) => t.id)).toEqual([1, 2]);
  });
  it('没有任务：没有分组', () => {
    expect(agendaDays([], TZ, NOW)).toEqual([]);
  });
  it('过了零点，原来的明天变成今天，后天变成明天', () => {
    const tasks = [task(1, 6 * HOUR), task(2, 30 * HOUR)];
    const later = NOW + 5 * HOUR; // 现在是 12-03 00:39
    expect(agendaDays(tasks, TZ, NOW).map((g) => g.label)).toEqual(['明天', '12-04 周五']);
    expect(agendaDays(tasks, TZ, later).map((g) => g.label)).toEqual(['今天', '明天']);
  });
});
