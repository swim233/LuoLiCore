import { describe, expect, it } from 'vitest';
import { formatDay, formatTime, formatTimeAt, fullDay, fullTime, validTime } from './time';

/* 本地时间的日历：测试里的时间都按本地时间构造，不依赖运行的机器在哪个时区 */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const now = at(2026, 12, 9, 15, 30);

describe('formatTime：短的写法（列表行右上角）', () => {
  it('今天的写时分，补零', () => {
    expect(formatTime(at(2026, 12, 9, 19, 24), now)).toBe('19:24');
    expect(formatTime(at(2026, 12, 9, 0, 5), now)).toBe('00:05');
    expect(formatTime(at(2026, 12, 9, 9, 0), now)).toBe('09:00');
  });

  it('昨天的写「昨天」，不带时分', () => {
    expect(formatTime(at(2026, 12, 8, 16, 48), now)).toBe('昨天');
    expect(formatTime(at(2026, 12, 8, 0, 0), now)).toBe('昨天');
  });

  it('昨天、今天按日历算，不按过去了多少个小时：刚过零点时，一小时前已经是「昨天」', () => {
    const justAfterMidnight = at(2026, 12, 9, 0, 20);
    expect(formatTime(at(2026, 12, 8, 23, 40), justAfterMidnight)).toBe('昨天');
    expect(formatTime(at(2026, 12, 9, 0, 10), justAfterMidnight)).toBe('00:10');
  });

  it('更早的只写月日，不带时分', () => {
    expect(formatTime(at(2026, 12, 6, 16, 48), now)).toBe('12-06');
    expect(formatTime(at(2026, 1, 2, 3, 4), now)).toBe('01-02');
  });

  it('跨年的（不在今年）写年月日', () => {
    expect(formatTime(at(2025, 12, 31, 23, 59), now)).toBe('2025-12-31');
    expect(formatTime(at(2025, 12, 31, 23, 59), at(2026, 1, 1, 0, 5))).toBe('昨天');
  });

  it('还没到的日子和更早的一样写月日（明天的也是）；今天晚些的写时分', () => {
    expect(formatTime(at(2026, 12, 10, 8, 30), now)).toBe('12-10');
    expect(formatTime(at(2027, 1, 3, 8, 30), now)).toBe('2027-01-03');
    expect(formatTime(at(2026, 12, 9, 22, 30), now)).toBe('22:30');
  });

  it('毫秒时间戳和 Date 一样；now 不写取当前时间（刚刚的是时分）', () => {
    expect(formatTime(at(2026, 12, 6, 16, 48).getTime(), now.getTime())).toBe('12-06');
    expect(formatTime(Date.now())).toMatch(/^\d\d:\d\d$/);
  });
});

describe('formatTimeAt：带钟点的写法（时间线里每一条）', () => {
  it('昨天写「昨天 21:05」，不丢钟点', () => {
    expect(formatTimeAt(at(2026, 12, 8, 16, 48), now)).toBe('昨天 16:48');
    expect(formatTimeAt(at(2026, 12, 8, 0, 0), now)).toBe('昨天 00:00');
    // 按日历算：刚过零点时，一小时前已经是昨天
    expect(formatTimeAt(at(2026, 12, 8, 23, 40), at(2026, 12, 9, 0, 20))).toBe('昨天 23:40');
  });

  it('今天和短的写法一样；更早的写月日加时分，跨年的写年月日加时分，还没到的日子和更早的一样', () => {
    for (const t of [at(2026, 12, 9, 19, 24), at(2026, 12, 9, 0, 5), at(2026, 12, 9, 22, 30)])
      expect(formatTimeAt(t, now)).toBe(formatTime(t, now));
    expect(formatTimeAt(at(2026, 12, 9, 19, 24), now)).toBe('19:24');
    expect(formatTimeAt(at(2026, 12, 6, 16, 48), now)).toBe('12-06 16:48');
    expect(formatTimeAt(at(2026, 1, 2, 3, 4), now)).toBe('01-02 03:04');
    expect(formatTimeAt(at(2025, 12, 31, 23, 59), now)).toBe('2025-12-31 23:59');
    expect(formatTimeAt(at(2026, 12, 10, 8, 30), now)).toBe('12-10 08:30');
    expect(formatTimeAt(at(2027, 1, 3, 8, 30), now)).toBe('2027-01-03 08:30');
    // 跨年的昨天（1 月 1 日看 12 月 31 日）也是「昨天 …」
    expect(formatTimeAt(at(2025, 12, 31, 23, 59), at(2026, 1, 1, 0, 5))).toBe('昨天 23:59');
  });

  it('毫秒时间戳和 Date 一样；无效的时间、无效的「现在」是空串', () => {
    expect(formatTimeAt(at(2026, 12, 8, 16, 48).getTime(), now.getTime())).toBe('昨天 16:48');
    expect(formatTimeAt(NaN, now)).toBe('');
    expect(formatTimeAt(at(2026, 12, 8, 16, 48), NaN)).toBe('');
  });
});

describe('fullTime：完整的年月日时分秒', () => {
  it('补零，秒也写', () => {
    expect(fullTime(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02 03:04:05');
  });
});

describe('无效的时间写成空串，不抛错', () => {
  it('NaN、无效的 Date：formatTime、fullTime 都是空串', () => {
    for (const bad of [NaN, new Date(NaN), new Date('不是时间')]) {
      expect(formatTime(bad, now)).toBe('');
      expect(fullTime(bad)).toBe('');
      expect(validTime(bad)).toBe(false);
    }
  });
  it('「现在」无效时 formatTime 也是空串，不写成 NaN', () => {
    expect(formatTime(at(2026, 12, 9, 19, 24), NaN)).toBe('');
  });
  it('有效的时间（含 0，1970 年）validTime 为真', () => {
    expect(validTime(0)).toBe(true);
    expect(validTime(now)).toBe(true);
  });
});

describe('formatDay：日期的写法（终端里换日的分隔）', () => {
  it('今天写「今天」、昨天写「昨天」，不带钟点', () => {
    expect(formatDay(at(2026, 12, 9, 0, 0), now)).toBe('今天');
    expect(formatDay(at(2026, 12, 9, 23, 59), now)).toBe('今天');
    expect(formatDay(at(2026, 12, 8, 16, 48), now)).toBe('昨天');
  });

  it('按日历算，不按过去了多少个小时：刚过零点时，一小时前已经是「昨天」', () => {
    const justAfterMidnight = at(2026, 12, 9, 0, 20);
    expect(formatDay(at(2026, 12, 8, 23, 40), justAfterMidnight)).toBe('昨天');
    expect(formatDay(at(2026, 12, 9, 0, 10), justAfterMidnight)).toBe('今天');
    // 页面开着过了零点：同一个时间，「今天」变成「昨天」
    expect(formatDay(at(2026, 12, 9, 15, 0), now)).toBe('今天');
    expect(formatDay(at(2026, 12, 9, 15, 0), at(2026, 12, 10, 0, 0))).toBe('昨天');
  });

  it('更早的写月日（补零），不在今年的写年月日；跨年的昨天仍是「昨天」', () => {
    expect(formatDay(at(2026, 12, 6, 16, 48), now)).toBe('12-06');
    expect(formatDay(at(2026, 1, 2, 3, 4), now)).toBe('01-02');
    expect(formatDay(at(2025, 12, 31, 23, 59), now)).toBe('2025-12-31');
    expect(formatDay(at(2025, 12, 31, 23, 59), at(2026, 1, 1, 0, 5))).toBe('昨天');
  });

  it('还没到的日子和更早的一样写（明天写月日）', () => {
    expect(formatDay(at(2026, 12, 10, 8, 30), now)).toBe('12-10');
    expect(formatDay(at(2027, 1, 3, 8, 30), now)).toBe('2027-01-03');
  });

  it('毫秒时间戳和 Date 一样；无效的时间、无效的「现在」是空串', () => {
    expect(formatDay(at(2026, 12, 6, 16, 48).getTime(), now.getTime())).toBe('12-06');
    expect(formatDay(NaN, now)).toBe('');
    expect(formatDay(at(2026, 12, 6), NaN)).toBe('');
  });
});

describe('fullDay：完整的年月日', () => {
  it('补零，不写时分秒；无效的时间是空串', () => {
    expect(fullDay(new Date(2026, 0, 2, 3, 4, 5))).toBe('2026-01-02');
    expect(fullDay(NaN)).toBe('');
  });
});
