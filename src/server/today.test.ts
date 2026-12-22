import { describe, expect, it } from 'vitest';
import { daysBefore, hoursOf, startOfDay, wallHour, wallSlot } from './today.js';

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

  it('最早的那一刻就在今天（含正好 0 点）：没有', () => {
    const now = '2026-11-09T03:00:00.000Z';
    expect(days(now, '2026-11-08T18:15:00.000Z', 'Asia/Kathmandu')).toEqual([]);
    expect(days(now, '2026-11-09T02:00:00.000Z', 'Asia/Kathmandu')).toEqual([]);
  });

  it('夏令时开始、结束的那天是 23、25 小时，前后仍然接着', () => {
    expect(
      days('2026-03-09T20:00:00.000Z', '2026-03-07T20:00:00.000Z', 'America/New_York'),
    ).toEqual([
      ['2026-03-07', '2026-03-07T05:00:00.000Z', '2026-03-08T05:00:00.000Z'],
      ['2026-03-08', '2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z'],
    ]);
    expect(
      days('2026-11-02T20:00:00.000Z', '2026-10-31T20:00:00.000Z', 'America/New_York'),
    ).toEqual([
      ['2026-10-31', '2026-10-31T04:00:00.000Z', '2026-11-01T04:00:00.000Z'],
      ['2026-11-01', '2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z'],
    ]);
  });

  it('0 点不存在的那天从 1 点起；0 点出现两次的那天，中间那一小时归前一天还是这一天看时区，不漏', () => {
    // 圣地亚哥 2026-09-06 的 0 点直接拨到 1 点
    expect(
      days('2026-09-07T12:00:00.000Z', '2026-09-05T12:00:00.000Z', 'America/Santiago'),
    ).toEqual([
      ['2026-09-05', '2026-09-05T04:00:00.000Z', '2026-09-06T04:00:00.000Z'],
      ['2026-09-06', '2026-09-06T04:00:00.000Z', '2026-09-07T03:00:00.000Z'],
    ]);
    // 加沙 2015-10-23 从 1 点拨回 0 点。最早的那一刻钟面是 23 日 0:30（第一次），算在 22 日
    expect(days('2015-10-24T12:00:00.000Z', '2015-10-22T21:30:00.000Z', 'Asia/Gaza')).toEqual([
      ['2015-10-22', '2015-10-21T21:00:00.000Z', '2015-10-22T22:00:00.000Z'],
      ['2015-10-23', '2015-10-22T22:00:00.000Z', '2015-10-23T22:00:00.000Z'],
    ]);
    // 哈瓦那 2024-11-03 从 1 点拨回 0 点。最早的那一刻钟面是 3 日 0:30（第一次），算在 3 日
    expect(days('2024-11-04T12:00:00.000Z', '2024-11-03T04:30:00.000Z', 'America/Havana')).toEqual([
      ['2024-11-03', '2024-11-03T04:00:00.000Z', '2024-11-04T05:00:00.000Z'],
    ]);
  });
});

describe('一天的各个钟点', () => {
  /** 昨天（now 的前一天）的各段：钟点和它有几小时 */
  const hours = (now: string, timeZone: string) => {
    const today = startOfDay(at(now), timeZone);
    const day = daysBefore(today, new Date(today.since.getTime() - 1), timeZone)[0]!;
    const parts = hoursOf(day, timeZone);
    // 从那天的 0 点到下一天的 0 点，首尾相接
    expect(parts[0]!.since).toEqual(day.since);
    expect(parts.at(-1)!.until).toEqual(day.until);
    parts.slice(1).forEach((part, i) => expect(part.since).toEqual(parts[i]!.until));
    return parts.map((p) => [p.hour, (p.until.getTime() - p.since.getTime()) / 3_600_000]);
  };
  const plain = Array.from({ length: 24 }, (_, h) => [h, 1]);

  it('平常的一天：24 个钟点各一小时，差 45 分钟的时区也是', () => {
    expect(hours('2026-11-09T03:00:00.000Z', 'Asia/Singapore')).toEqual(plain);
    expect(hours('2026-11-09T03:00:00.000Z', 'Asia/Kathmandu')).toEqual(plain);
  });

  it('夏令时：跳过的那一小时没有，重复的那一小时是两小时；只拨半小时的也对', () => {
    expect(hours('2026-03-09T20:00:00.000Z', 'America/New_York')).toEqual(
      plain.filter(([h]) => h !== 2),
    );
    expect(hours('2026-11-02T20:00:00.000Z', 'America/New_York')).toEqual(
      plain.map(([h, n]) => (h === 1 ? [1, 2] : [h, n])),
    );
    // 豪勋爵岛 2026-04-05 从 2 点拨回 1:30
    expect(hours('2026-04-06T00:00:00.000Z', 'Australia/Lord_Howe')).toEqual(
      plain.map(([h, n]) => (h === 1 ? [1, 1.5] : [h, n])),
    );
  });

  it('下一天的 0 点出现两次：第一个 0 点后的一小时接在这一天末尾，仍是 0 点', () => {
    expect(hours('2015-10-23T12:00:00.000Z', 'Asia/Gaza')).toEqual([...plain, [0, 1]]);
  });
});
