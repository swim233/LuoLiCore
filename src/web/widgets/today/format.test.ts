import { describe, expect, it } from 'vitest';
import { abbrCount, heroScale } from './format';

describe('abbrCount：token 数的缩写（同 Telegram 回复尾部的写法）', () => {
  it('不到 1000 原样', () => {
    expect(abbrCount(0)).toBe('0');
    expect(abbrCount(135)).toBe('135');
    expect(abbrCount(999)).toBe('999');
  });
  it('1000 以上写 k，四舍五入到一位小数，小数是 0 不写', () => {
    expect(abbrCount(1000)).toBe('1k');
    expect(abbrCount(4096)).toBe('4.1k');
    expect(abbrCount(5000)).toBe('5k');
    expect(abbrCount(203792)).toBe('203.8k');
    expect(abbrCount(12560)).toBe('12.6k');
  });
  it('进位：四舍五入后到了 1000k 的写 M', () => {
    expect(abbrCount(999949)).toBe('999.9k');
    expect(abbrCount(999950)).toBe('1M');
    expect(abbrCount(1_000_000)).toBe('1M');
    expect(abbrCount(1_234_567)).toBe('1.2M');
    expect(abbrCount(12_500_000)).toBe('12.5M');
  });
  it('负数、小数、不是数的不出错', () => {
    expect(abbrCount(-5)).toBe('0');
    expect(abbrCount(1499.4)).toBe('1.5k');
    expect(abbrCount(Number.NaN)).toBe('0');
  });
});

describe('heroScale：回复数的大字按位数缩一点', () => {
  it('4 位以内不缩，两种形态都是', () => {
    for (const n of [0, 7, 52, 999, 1000, 1234, 9999]) {
      expect(heroScale(n, 'large')).toBe(1);
      expect(heroScale(n, 'small')).toBe(1);
    }
  });
  it('大形态：5 位起缩（逗号也占宽度）', () => {
    expect(heroScale(12345, 'large')).toBe(0.82);
    expect(heroScale(99999, 'large')).toBe(0.82);
    expect(heroScale(123456, 'large')).toBe(0.69);
    expect(heroScale(1234567, 'large')).toBe(0.56);
  });
  it('小形态：要让数字加「次回复」排在右边的小标签左边，缩得更多', () => {
    expect(heroScale(12345, 'small')).toBe(0.64);
    expect(heroScale(123456, 'small')).toBe(0.54);
    expect(heroScale(1234567, 'small')).toBe(0.44);
    for (const n of [12345, 123456, 1234567])
      expect(heroScale(n, 'small')).toBeLessThan(heroScale(n, 'large'));
  });
  it('位数越多越小、有下限；不是有限的数、负数当 0', () => {
    expect(heroScale(10 ** 12, 'large')).toBe(0.4);
    expect(heroScale(10 ** 12, 'small')).toBe(0.3);
    expect(heroScale(12345, 'large')).toBeGreaterThan(heroScale(123456, 'large'));
    expect(heroScale(NaN, 'small')).toBe(1);
    expect(heroScale(-50000, 'large')).toBe(1);
  });
});
