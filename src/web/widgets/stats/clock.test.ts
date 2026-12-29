import { describe, expect, it } from 'vitest';
import { clockInZone, wallNow } from './clock';

/* 这些时区都不是测试机的时区（测试机的时区是什么都一样）：同一个时刻在不同的时区钟面不同 */
describe('clockInZone：按指定时区算现在是几点几分', () => {
  const t = Date.UTC(2026, 10, 27, 18, 45); // 2026-11-27 18:45 UTC
  it('分钟照钟面：整点偏移的时区分钟不变，印度（UTC+5:30）差半小时', () => {
    expect(clockInZone(t, 'Asia/Singapore')).toEqual({ hour: 2, minute: 45 });
    expect(clockInZone(t, 'Asia/Kolkata')).toEqual({ hour: 0, minute: 15 });
  });
});

describe('wallNow：钟面先过 0 点、汇总后到', () => {
  const at = (day: number, h: number, m: number) => Date.UTC(2026, 11, day, h - 9, m);
  const now = (ms: number, date: string) => wallNow(ms, 'Asia/Tokyo', date);

  it('过了 0 点、汇总还是昨天：停在昨天的 23:59', () => {
    expect(now(at(23, 0, 0), '2026-12-22')).toEqual({ hour: 23, minute: 59, nextDay: true });
    expect(now(at(23, 5, 30), '2026-12-22')).toEqual({ hour: 23, minute: 59, nextDay: true });
  });
  it('汇总换了：照钟面', () => {
    expect(now(at(23, 0, 1), '2026-12-23')).toEqual({ hour: 0, minute: 1, nextDay: false });
  });
});
