import { describe, expect, it } from 'vitest';
import { startOfDay, wallHour, wallSlot } from './today.js';

const at = (iso: string) => new Date(iso);
const day = (iso: string, timeZone: string) => {
  const { date, since } = startOfDay(at(iso), timeZone);
  return { date, since: since.toISOString() };
};

describe('「今天」按时区算', () => {
  it('UTC+8：当地 0 点前后分属两天', () => {
    expect(day('2026-11-08T15:59:59.999Z', 'Asia/Singapore')).toEqual({
      date: '2026-11-08',
      since: '2026-11-07T16:00:00.000Z',
    });
    expect(day('2026-11-08T16:00:00.000Z', 'Asia/Singapore')).toEqual({
      date: '2026-11-09',
      since: '2026-11-08T16:00:00.000Z',
    });
  });

  it('UTC 与 UTC 以西的时区', () => {
    expect(day('2026-11-08T00:00:00.000Z', 'UTC')).toEqual({
      date: '2026-11-08',
      since: '2026-11-08T00:00:00.000Z',
    });
    // 纽约此时是 11 月 7 日晚上 7 点（冬令时 UTC−5）
    expect(day('2026-11-08T00:00:00.000Z', 'America/New_York')).toEqual({
      date: '2026-11-07',
      since: '2026-11-07T05:00:00.000Z',
    });
  });

  it('夏令时切换的那一天：0 点按那一天开始时的时差算', () => {
    // 纽约 2026-11-01 凌晨 2 点结束夏令时：这一天 0 点还是夏令时（UTC−4）
    expect(day('2026-11-01T20:00:00.000Z', 'America/New_York')).toEqual({
      date: '2026-11-01',
      since: '2026-11-01T04:00:00.000Z',
    });
    // 2026-03-08 凌晨 2 点开始夏令时：这一天 0 点还是冬令时（UTC−5）
    expect(day('2026-03-08T20:00:00.000Z', 'America/New_York')).toEqual({
      date: '2026-03-08',
      since: '2026-03-08T05:00:00.000Z',
    });
  });

  it('当地 0 点不存在（在 0 点拨钟）时取这一天最早的时刻', () => {
    // 圣地亚哥 2026-09-06 的 0 点直接拨到 1 点（UTC−4 → UTC−3）
    const { date, since } = day('2026-09-06T12:00:00.000Z', 'America/Santiago');
    expect(date).toBe('2026-09-06');
    expect(since).toBe('2026-09-06T04:00:00.000Z');
  });
});

describe('钟面小时按时区算', () => {
  const hour = (iso: string, timeZone: string) => wallHour(at(iso), timeZone);

  it('UTC+8：当地 0 点前后、上午 9 点半', () => {
    expect(hour('2026-11-07T15:59:59.999Z', 'Asia/Singapore')).toBe(23);
    expect(hour('2026-11-07T16:00:00.000Z', 'Asia/Singapore')).toBe(0);
    expect(hour('2026-11-08T01:30:00.000Z', 'Asia/Singapore')).toBe(9);
    expect(hour('2026-11-08T01:30:00.000Z', 'UTC')).toBe(1);
  });

  it('差半小时的时区：按当地的整点分', () => {
    // 加尔各答 UTC+5:30
    expect(hour('2026-11-08T01:29:59.999Z', 'Asia/Kolkata')).toBe(6);
    expect(hour('2026-11-08T01:30:00.000Z', 'Asia/Kolkata')).toBe(7);
  });

  /** 从 since 起一整天（到下一个当地 0 点），每 5 分钟取一次钟面小时，数每个钟点出现几次 */
  function countHours(dayIso: string, timeZone: string): number[] {
    const { since } = startOfDay(at(dayIso), timeZone);
    const next = startOfDay(new Date(since.getTime() + 26 * 3_600_000), timeZone).since;
    const counts = Array.from({ length: 24 }, () => 0);
    for (let t = since.getTime(); t < next.getTime(); t += 5 * 60_000) {
      const h = wallHour(new Date(t), timeZone);
      counts[h] = (counts[h] ?? 0) + 1;
    }
    return counts;
  }

  it('夏令时结束：凌晨 1 点出现两次，两段给出同一个钟点', () => {
    // 纽约 2026-11-01 凌晨 2 点（夏令时）拨回 1 点：01:30 EDT 与 01:30 EST 相隔一小时
    expect(hour('2026-11-01T05:30:00.000Z', 'America/New_York')).toBe(1);
    expect(hour('2026-11-01T06:30:00.000Z', 'America/New_York')).toBe(1);
    expect(hour('2026-11-01T07:30:00.000Z', 'America/New_York')).toBe(2);
    // 这一天 25 小时：1 点占两小时，其余各一小时
    const counts = countHours('2026-11-01T20:00:00.000Z', 'America/New_York');
    expect(counts[1]).toBe(24);
    expect(counts.filter((n, h) => h !== 1 && n !== 12)).toEqual([]);
  });

  it('夏令时开始：凌晨 2 点被跳过', () => {
    // 纽约 2026-03-08 凌晨 2 点直接拨到 3 点
    expect(hour('2026-03-08T06:59:59.999Z', 'America/New_York')).toBe(1);
    expect(hour('2026-03-08T07:00:00.000Z', 'America/New_York')).toBe(3);
    // 这一天 23 小时：2 点一次都不出现，其余各一小时
    const counts = countHours('2026-03-08T20:00:00.000Z', 'America/New_York');
    expect(counts[2]).toBe(0);
    expect(counts.filter((n, h) => h !== 2 && n !== 12)).toEqual([]);
  });
});

describe('钟面 5 分钟段按时区算', () => {
  const slot = (iso: string, timeZone: string) => wallSlot(at(iso), timeZone);

  it('UTC+8：段的边界在 5 分钟的整点上', () => {
    expect(slot('2026-11-07T16:00:00.000Z', 'Asia/Singapore')).toBe(0);
    expect(slot('2026-11-07T16:04:59.999Z', 'Asia/Singapore')).toBe(0);
    expect(slot('2026-11-07T16:05:00.000Z', 'Asia/Singapore')).toBe(1);
    // 9:30 是 9 × 12 + 6
    expect(slot('2026-11-08T01:30:00.000Z', 'Asia/Singapore')).toBe(114);
    expect(slot('2026-11-08T01:34:59.999Z', 'Asia/Singapore')).toBe(114);
    expect(slot('2026-11-08T01:35:00.000Z', 'Asia/Singapore')).toBe(115);
    expect(slot('2026-11-07T15:59:59.999Z', 'Asia/Singapore')).toBe(287);
  });

  it('差半小时的时区：按当地的钟面分', () => {
    // 加尔各答 UTC+5:30：当地 07:00 是 84，UTC 01:30
    expect(slot('2026-11-08T01:29:59.999Z', 'Asia/Kolkata')).toBe(83);
    expect(slot('2026-11-08T01:30:00.000Z', 'Asia/Kolkata')).toBe(84);
  });

  /** 从 since 起一整天（到下一个当地 0 点），每 5 分钟取一次，数每一段出现几次 */
  function countSlots(dayIso: string, timeZone: string): number[] {
    const { since } = startOfDay(at(dayIso), timeZone);
    const next = startOfDay(new Date(since.getTime() + 26 * 3_600_000), timeZone).since;
    const counts = Array.from({ length: 288 }, () => 0);
    for (let t = since.getTime(); t < next.getTime(); t += 5 * 60_000) {
      const i = wallSlot(new Date(t), timeZone);
      counts[i] = (counts[i] ?? 0) + 1;
    }
    return counts;
  }

  it('夏令时结束：凌晨 1 点那一小时的 12 段各出现两次', () => {
    const counts = countSlots('2026-11-01T20:00:00.000Z', 'America/New_York');
    expect(counts.slice(12, 24)).toEqual(Array.from({ length: 12 }, () => 2));
    expect(counts.filter((n, i) => (i < 12 || i >= 24) && n !== 1)).toEqual([]);
  });

  it('夏令时开始：凌晨 2 点那一小时的 12 段一次都不出现', () => {
    const counts = countSlots('2026-03-08T20:00:00.000Z', 'America/New_York');
    expect(counts.slice(24, 36)).toEqual(Array.from({ length: 12 }, () => 0));
    expect(counts.filter((n, i) => (i < 24 || i >= 36) && n !== 1)).toEqual([]);
  });
});
