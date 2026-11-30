import { describe, expect, it } from 'vitest';
import { hourInZone } from './clock';

/* 这些时区都不是测试机的时区（测试机的时区是什么都一样）：同一个时刻在不同的时区钟面不同 */
describe('hourInZone：按指定时区算现在是几点', () => {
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
