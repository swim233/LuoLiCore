import { describe, expect, it } from 'vitest';
import { dayBreaks } from './term-days';

/* 本地时间的日历：测试里的时间都按本地时间构造，不依赖运行的机器在哪个时区 */
const at = (mo: number, d: number, h = 12, mi = 0) => new Date(2026, mo - 1, d, h, mi).getTime();
const NOW = at(12, 9, 15, 30);
const ids = (ats: number[]) => dayBreaks(ats, NOW).map((b) => [b.before, b.id]);

describe('换日的分隔放在哪几行前面', () => {
  it('跨三四天：每换一天一条，最后一天是今天时也有一条', () => {
    expect(
      ids([at(12, 6), at(12, 7), at(12, 7, 20), at(12, 8), at(12, 9, 1), at(12, 9, 9)]),
    ).toEqual([
      [0, 'day:2026-12-06'],
      [1, 'day:2026-12-07'],
      [3, 'day:2026-12-08'],
      [4, 'day:2026-12-09'],
    ]);
  });

  it('按日历算，不按间隔的小时数：23:59 到 00:01 是两天，早上到晚上是一天', () => {
    expect(ids([at(12, 9, 8), at(12, 9, 23, 59)])).toEqual([]);
    expect(ids([at(12, 8, 23, 59), at(12, 9, 0, 1)])).toEqual([
      [0, 'day:2026-12-08'],
      [1, 'day:2026-12-09'],
    ]);
  });
});
