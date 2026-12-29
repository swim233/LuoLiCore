import { describe, expect, it } from 'vitest';
import { formatTime, formatTimeAt } from './time';

/* 本地时间的日历：测试里的时间都按本地时间构造，不依赖运行的机器在哪个时区 */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const now = at(2026, 12, 9, 15, 30);

describe('formatTime：短的写法（列表行右上角）', () => {
  it('昨天、今天按日历算，不按过去了多少个小时：刚过零点时，一小时前已经是「昨天」', () => {
    const justAfterMidnight = at(2026, 12, 9, 0, 20);
    expect(formatTime(at(2026, 12, 8, 23, 40), justAfterMidnight)).toBe('昨天');
    expect(formatTime(at(2026, 12, 9, 0, 10), justAfterMidnight)).toBe('00:10');
  });

  it('跨年的（不在今年）写年月日', () => {
    expect(formatTime(at(2025, 12, 31, 23, 59), now)).toBe('2025-12-31');
    expect(formatTime(at(2025, 12, 31, 23, 59), at(2026, 1, 1, 0, 5))).toBe('昨天');
  });
});

describe('formatTimeAt：带钟点的写法（时间线里每一条）', () => {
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
});
