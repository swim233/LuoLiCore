import { describe, expect, it } from 'vitest';
import { startsDay } from './days';

const at = (day: number, h: number) => new Date(2026, 11, day, h).getTime();

describe('换日的一行', () => {
  it('比前面的晚了一天才放', () => {
    expect(startsDay(at(30, 0), at(29, 23), false)).toBe(true);
    expect(startsDay(at(30, 23), at(30, 0), false)).toBe(false);
    expect(startsDay(at(29, 23), at(30, 0), false)).toBe(false);
  });
  it('第一条：更早的取完了才放', () => {
    expect(startsDay(at(30, 9), undefined, false)).toBe(true);
    expect(startsDay(at(30, 9), undefined, true)).toBe(false);
  });
  it('时间无效的不放', () => {
    expect(startsDay(NaN, at(29, 0), false)).toBe(false);
  });
});
