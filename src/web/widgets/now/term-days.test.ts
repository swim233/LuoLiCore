import { describe, expect, it } from 'vitest';
import { dayBreaks, dayKey, msToNextDay, withDays } from './term-days';

/* 本地时间的日历：测试里的时间都按本地时间构造，不依赖运行的机器在哪个时区 */
const at = (mo: number, d: number, h = 12, mi = 0, y = 2026) =>
  new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(12, 9, 15, 30);
const ids = (ats: number[], now = NOW) => dayBreaks(ats, now).map((b) => [b.before, b.id]);

describe('换日的分隔放在哪几行前面', () => {
  it('全是今天的：一条都没有；没有行也没有', () => {
    expect(ids([at(12, 9, 0, 5), at(12, 9, 9), at(12, 9, 15)])).toEqual([]);
    expect(ids([])).toEqual([]);
  });

  it('相邻两行不在同一天：后面那一天的第一行上面一条；最上面的行是今天的就不另放', () => {
    // 昨天 14:21 排在今天 14:00 的前面：最上面一条（昨天），今天的第一行上面一条（今天）
    expect(ids([at(12, 8, 14, 21), at(12, 9, 14, 0), at(12, 9, 15)])).toEqual([
      [0, 'day:2026-12-08'],
      [1, 'day:2026-12-09'],
    ]);
  });

  it('最上面的行不是今天的：最上面放一条；之后同一天的行不再放', () => {
    expect(ids([at(12, 6), at(12, 6, 18), at(12, 6, 23, 59)])).toEqual([[0, 'day:2026-12-06']]);
  });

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

describe('把分隔插进行里', () => {
  const line = (id: string, ms: number) => ({ id, at: ms });
  it('分隔排在那一天第一行的前面，行原样、顺序不变；全是今天时就是行本身', () => {
    const a = line('a', at(12, 8, 14, 21));
    const b = line('b', at(12, 9, 14));
    const c = line('c', at(12, 9, 15));
    expect(withDays([a, b, c], NOW)).toEqual([
      { id: 'day:2026-12-08', day: a.at },
      { id: 'a', line: a },
      { id: 'day:2026-12-09', day: b.at },
      { id: 'b', line: b },
      { id: 'c', line: c },
    ]);
    expect(withDays([b, c], NOW)).toEqual([
      { id: 'b', line: b },
      { id: 'c', line: c },
    ]);
  });

  it('最后一项总是一行（分隔后面一定跟着它那一天的第一行）；id 都不重复', () => {
    const lines = [at(12, 6), at(12, 7), at(12, 8), at(12, 9)].map((t, i) => line('l' + i, t));
    const items = withDays(lines, NOW);
    expect(items.length).toBe(lines.length + 4);
    expect('line' in items[items.length - 1]).toBe(true);
    expect(new Set(items.map((x) => x.id)).size).toBe(items.length);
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
