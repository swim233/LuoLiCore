import { describe, expect, it } from 'vitest';
import { agendaDays, dayLabel } from './agenda';

const MIN = 60_000;
const HOUR = 60 * MIN;
/* 假时钟：2026-12-02 周三 19:39:00（东八区，UTC 11:39） */
const NOW = Date.UTC(2026, 11, 2, 11, 39, 0);
const TZ = 'Asia/Shanghai';
const task = (id: number, afterMs: number) => ({
  id,
  nextDueAt: new Date(NOW + afterMs).toISOString(),
});

describe('日程里一组的名字', () => {
  it('按核心服务的时区算日子：东八区 19:39 的三小时后已经是明天', () => {
    expect(dayLabel(NOW + 3 * HOUR, TZ, NOW)).toBe('今天');
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, TZ, NOW)).toBe('明天');
    // 同一个时刻在西八区还是当天
    expect(dayLabel(NOW + 4 * HOUR + 21 * MIN, 'America/Los_Angeles', NOW)).toBe('今天');
  });
});

describe('定时任务按日子分组', () => {
  it('过了零点，原来的明天变成今天，后天变成明天', () => {
    const tasks = [task(1, 6 * HOUR), task(2, 30 * HOUR)];
    const later = NOW + 5 * HOUR; // 现在是 12-03 00:39
    expect(agendaDays(tasks, TZ, NOW).map((g) => g.label)).toEqual(['明天', '12-04 周五']);
    expect(agendaDays(tasks, TZ, later).map((g) => g.label)).toEqual(['今天', '明天']);
  });
});
