import { describe, expect, it } from 'vitest';
import { daysBefore, startOfDay, wallHour, wallSlot } from './today.js';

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
});

describe('钟面小时按时区算', () => {
  const hour = (iso: string, timeZone: string) => wallHour(at(iso), timeZone);

  it('差半小时的时区：按当地的整点分', () => {
    // 加尔各答 UTC+5:30
    expect(hour('2026-11-08T01:29:59.999Z', 'Asia/Kolkata')).toBe(6);
    expect(hour('2026-11-08T01:30:00.000Z', 'Asia/Kolkata')).toBe(7);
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
});

describe('今天以前的每一天', () => {
  /** now 那天以前、从 first 起的每一天：日期、起止时刻 */
  const days = (now: string, first: string, timeZone: string) =>
    daysBefore(startOfDay(at(now), timeZone), at(first), timeZone).map(
      ({ date, since, until }) => [date, since.toISOString(), until.toISOString()] as const,
    );

  it('从最早那一刻所在的那天到昨天，一天不缺、首尾相接；正好 0 点算新的一天', () => {
    // 加德满都 UTC+5:45：当地 0 点是 18:15Z
    const list = [
      ['2026-11-06', '2026-11-05T18:15:00.000Z', '2026-11-06T18:15:00.000Z'],
      ['2026-11-07', '2026-11-06T18:15:00.000Z', '2026-11-07T18:15:00.000Z'],
      ['2026-11-08', '2026-11-07T18:15:00.000Z', '2026-11-08T18:15:00.000Z'],
    ];
    const now = '2026-11-09T03:00:00.000Z';
    expect(days(now, '2026-11-05T18:15:00.000Z', 'Asia/Kathmandu')).toEqual(list);
    expect(days(now, '2026-11-06T18:14:59.999Z', 'Asia/Kathmandu')).toEqual(list);
    expect(days(now, '2026-11-06T18:15:00.000Z', 'Asia/Kathmandu')).toEqual(list.slice(1));
    expect(days(now, '2026-11-08T18:14:59.999Z', 'Asia/Kathmandu')).toEqual(list.slice(2));
  });
});
