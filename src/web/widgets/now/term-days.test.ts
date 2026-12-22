import { describe, expect, it } from 'vitest';
import { dayBreaks, dayKey, msToNextDay } from './term-days';

/* 本地时间的日历：测试里的时间都按本地时间构造，不依赖运行的机器在哪个时区 */
const at = (mo: number, d: number, h = 12, mi = 0, y = 2026) =>
  new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(12, 9, 15, 30);
const ids = (ats: number[], now = NOW) => dayBreaks(ats, now).map((b) => [b.before, b.id]);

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

  it('「现在」跨过零点：原来全是今天的，变成最上面一条', () => {
    const lines = [at(12, 9, 9), at(12, 9, 15)];
    expect(ids(lines, NOW)).toEqual([]);
    expect(ids(lines, at(12, 10, 0, 0))).toEqual([[0, 'day:2026-12-09']]);
  });

  it('分隔的 id 只由那一天决定：开头补进更早的行、挤掉最前面的行，那一天的 id 不变，位置跟着行走', () => {
    const base = [at(12, 7, 20), at(12, 8, 9), at(12, 8, 10)];
    expect(ids(base)).toEqual([
      [0, 'day:2026-12-07'],
      [1, 'day:2026-12-08'],
    ]);
    expect(ids([at(12, 7, 8), ...base])).toEqual([
      [0, 'day:2026-12-07'],
      [2, 'day:2026-12-08'],
    ]);
    expect(ids(base.slice(1))).toEqual([[0, 'day:2026-12-08']]);
  });

  it('时间无效的行不参与比较（跟着前面的）；不在今年的日子 id 里带年', () => {
    expect(ids([at(12, 8), NaN, at(12, 8, 18), at(12, 9)])).toEqual([
      [0, 'day:2026-12-08'],
      [3, 'day:2026-12-09'],
    ]);
    expect(ids([at(12, 31, 23, 59, 2025), at(12, 9, 8)])).toEqual([
      [0, 'day:2025-12-31'],
      [1, 'day:2026-12-09'],
    ]);
  });

  it('行的时间不按先后（很少见）：同一天出现两次时 id 不重复', () => {
    expect(ids([at(12, 8), at(12, 7), at(12, 8, 20)])).toEqual([
      [0, 'day:2026-12-08'],
      [1, 'day:2026-12-07'],
      [2, 'day:2026-12-08#2'],
    ]);
  });

  it('dayKey 补零，按本地时间', () => {
    expect(dayKey(new Date(2026, 0, 2, 23, 59).getTime())).toBe('2026-01-02');
  });
});

describe('过了零点重画', () => {
  it('离下一个本地零点后 1 秒：半夜前 30 秒是 31 秒，零点整是一天零 1 秒，零点后 1 秒时（还在同一天）是一天', () => {
    expect(msToNextDay(at(12, 9, 23, 59) + 30_000)).toBe(31_000);
    expect(msToNextDay(at(12, 10, 0, 0))).toBe(86_401_000);
    expect(msToNextDay(at(12, 10, 0, 0) + 1_000)).toBe(86_400_000);
    // 到点时的「现在」已经是新的一天，今天和昨天换了
    expect(dayKey(at(12, 9, 23, 59) + 30_000 + 31_000)).toBe('2026-12-10');
  });
});
