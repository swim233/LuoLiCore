import { describe, expect, it } from 'vitest';
import { clockInZone, wallNow } from './clock';

const hourInZone = (ms: number, timeZone: string) => clockInZone(ms, timeZone).hour;

/* 这些时区都不是测试机的时区（测试机的时区是什么都一样）：同一个时刻在不同的时区钟面不同 */
describe('clockInZone 的钟点：按指定时区算现在是几点', () => {
  const t = Date.UTC(2026, 10, 27, 18, 45); // 2026-11-27 18:45 UTC
  it('东八区、东九区、西五区', () => {
    expect(hourInZone(t, 'Asia/Singapore')).toBe(2); // 11-28 02:45
    expect(hourInZone(t, 'Asia/Tokyo')).toBe(3);
    expect(hourInZone(t, 'America/New_York')).toBe(13); // 冬令时 UTC−5
  });
  it('不是整点偏移的时区（印度 UTC+5:30）：18:45 UTC 是第二天 0:15', () => {
    expect(hourInZone(t, 'Asia/Kolkata')).toBe(0);
  });
  it('过了整点、过了 0 点跟着钟面走', () => {
    const tokyo = (h: number, m: number) =>
      hourInZone(Date.UTC(2026, 10, 27, h - 9, m), 'Asia/Tokyo');
    expect(tokyo(23, 59)).toBe(23);
    expect(tokyo(24, 0)).toBe(0);
    expect(tokyo(24, 30)).toBe(0);
    expect(tokyo(25, 0)).toBe(1);
  });
  it('夏令时：同一个 UTC 时刻，夏天和冬天纽约差的小时不一样', () => {
    expect(hourInZone(Date.UTC(2026, 6, 1, 12, 0), 'America/New_York')).toBe(8); // UTC−4
    expect(hourInZone(Date.UTC(2026, 0, 1, 12, 0), 'America/New_York')).toBe(7); // UTC−5
  });
  it('时区名认不出、是空的：退回浏览器的本地时区，不出错', () => {
    const local = new Date(t).getHours();
    expect(hourInZone(t, '')).toBe(local);
    expect(hourInZone(t, 'Not/AZone')).toBe(local);
  });
});

describe('clockInZone：按指定时区算现在是几点几分', () => {
  const t = Date.UTC(2026, 10, 27, 18, 45); // 2026-11-27 18:45 UTC
  it('分钟照钟面：整点偏移的时区分钟不变，印度（UTC+5:30）差半小时', () => {
    expect(clockInZone(t, 'Asia/Singapore')).toEqual({ hour: 2, minute: 45 });
    expect(clockInZone(t, 'Asia/Kolkata')).toEqual({ hour: 0, minute: 15 });
  });
  it('过了整点、过了 0 点时和分一起走', () => {
    const tokyo = (h: number, m: number) =>
      clockInZone(Date.UTC(2026, 10, 27, h - 9, m), 'Asia/Tokyo');
    expect(tokyo(23, 59)).toEqual({ hour: 23, minute: 59 });
    expect(tokyo(24, 0)).toEqual({ hour: 0, minute: 0 });
  });
  it('时区名认不出、是空的：退回浏览器的本地时区，不出错', () => {
    const d = new Date(t);
    expect(clockInZone(t, '')).toEqual({ hour: d.getHours(), minute: d.getMinutes() });
    expect(clockInZone(t, 'Not/AZone')).toEqual({ hour: d.getHours(), minute: d.getMinutes() });
  });
});

describe('wallNow：钟面先过 0 点、汇总后到', () => {
  const at = (day: number, h: number, m: number) => Date.UTC(2026, 11, day, h - 9, m);
  const now = (ms: number, date: string, tz = 'Asia/Tokyo') => wallNow(ms, tz, date);

  it('0 点以前照钟面', () => {
    expect(now(at(22, 23, 59), '2026-12-22')).toEqual({ hour: 23, minute: 59, nextDay: false });
  });
  it('过了 0 点、汇总还是昨天：停在昨天的 23:59', () => {
    expect(now(at(23, 0, 0), '2026-12-22')).toEqual({ hour: 23, minute: 59, nextDay: true });
    expect(now(at(23, 5, 30), '2026-12-22')).toEqual({ hour: 23, minute: 59, nextDay: true });
  });
  it('汇总换了：照钟面', () => {
    expect(now(at(23, 0, 1), '2026-12-23')).toEqual({ hour: 0, minute: 1, nextDay: false });
  });
  it('改时区后日期往回走：照钟面', () => {
    expect(now(at(23, 0, 30), '2026-12-23', 'America/New_York')).toEqual({
      hour: 10,
      minute: 30,
      nextDay: false,
    });
  });
  it('还没取到汇总、时区认不出：照钟面', () => {
    expect(now(at(23, 0, 30), '').nextDay).toBe(false);
    expect(now(at(23, 0, 30), '2026-12-22', 'x').nextDay).toBe(false);
  });
});
