import { describe, expect, it } from 'vitest';
import { axisTop, clampHour, maxUpTo } from './chart';

describe('clampHour、maxUpTo', () => {
  it('现在这一小时收到 0～23', () => {
    expect(clampHour(-3)).toBe(0);
    expect(clampHour(19.7)).toBe(19);
    expect(clampHour(40)).toBe(23);
    expect(clampHour(Number.NaN)).toBe(0);
  });
  it('最大的数只看到「现在」', () => {
    expect(maxUpTo([1, 5, 2, 9], 2)).toBe(5);
    expect(maxUpTo([], 5)).toBe(0);
  });
});

describe('axisTop：纵轴的顶', () => {
  it('最多的那一小时向上取到偶数，至少 2，一半也是整数', () => {
    expect(axisTop(0)).toBe(2);
    expect(axisTop(1)).toBe(2);
    expect(axisTop(2)).toBe(2);
    expect(axisTop(3)).toBe(4);
    expect(axisTop(6)).toBe(6);
    expect(axisTop(7)).toBe(8);
    for (let m = 0; m < 50; m++) expect(Number.isInteger(axisTop(m) / 2)).toBe(true);
  });
});
