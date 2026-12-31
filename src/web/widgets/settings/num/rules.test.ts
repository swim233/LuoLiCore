import { describe, expect, it } from 'vitest';
import { boxNext, cleanDigits, slideAt, slideOf, slidePos, stepTo, typedNumber } from './rules';

describe('数字框走一步', () => {
  const free = { min: 1, max: 9_999_999 };
  it.each([
    [7, 1, 8],
    [99, 1, 100],
    [100, 1, 110],
    [128, 1, 130],
    [130, -1, 120],
    [100, -1, 99],
    [10_000, 1, 11_000],
    [10_000, -1, 9990],
  ])('%d 走 %d 步是 %d', (from, d, to) => {
    expect(boxNext(from, d, free)).toBe(to);
  });

  it('步长写了的照步长，停在整数倍上', () => {
    expect(boxNext(12, 1, { min: 0, max: 60, step: 5 })).toBe(15);
    expect(stepTo(12, -1, 5)).toBe(10);
  });

  it('到上下限就停住；存着的值本来在范围外时往里走，不一下跳到边上', () => {
    expect(boxNext(10, 1, { min: 1, max: 10 })).toBe(10);
    expect(boxNext(1, -1, { min: 1, max: 10 })).toBe(1);
    expect(boxNext(50, -1, { min: 1, max: 10 })).toBe(49);
    expect(boxNext(50, 1, { min: 1, max: 10 })).toBe(50);
  });

  it('能空着的：空着时往上从 first 起，马上往下退回空着；减到最小再单按一下是空着，按住不放停在最小', () => {
    const range = { min: 1, max: 9_999_999, first: 128 };
    expect(boxNext(null, 1, range)).toBe(128);
    expect(boxNext(null, -1, range)).toBeNull();
    expect(boxNext(128, -1, range, { fresh: true })).toBeNull();
    expect(boxNext(128, -1, range)).toBe(120);
    expect(boxNext(1, -1, range)).toBeNull();
    expect(boxNext(1, -1, range, { held: true })).toBe(1);
  });
});

describe('滑杆', () => {
  const spec = { lo: 10, hi: 1000, step: 10 };
  it('停在格子上，不出两头；超出两头的数停在头上', () => {
    expect(slideAt(0.5, spec)).toBe(510);
    expect(slideAt(-1, spec)).toBe(10);
    expect(slideAt(2, spec)).toBe(1000);
    expect(slidePos(2500, spec)).toBe(1);
    expect(slidePos(slideAt(0.3, spec), spec)).toBeCloseTo(0.3, 1);
  });

  it('插件的整数项：两头都有、差得不太多的才用滑杆', () => {
    expect(slideOf(1, 20)).toEqual({ lo: 1, hi: 20, step: 1 });
    expect(slideOf(0, 100, 5)).toEqual({ lo: 0, hi: 100, step: 5 });
    expect(slideOf(100, 5000)).toEqual({ lo: 100, hi: 5000, step: 10 });
    expect(slideOf(1, undefined)).toBeUndefined();
    expect(slideOf(1, 10_000)).toBeUndefined();
  });
});

describe('打字', () => {
  it('只留数字；能打小数的留一个点、三位小数', () => {
    expect(cleanDigits('12a.5 ', false)).toBe('125');
    expect(cleanDigits('1.2.3456', true)).toBe('1.234');
  });
  it('空的、只有一个点的不是数', () => {
    expect(typedNumber('')).toBeNull();
    expect(typedNumber('.')).toBeNull();
    expect(typedNumber('300.5')).toBe(300.5);
  });
});
