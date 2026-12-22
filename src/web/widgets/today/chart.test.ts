import { describe, expect, it } from 'vitest';
import {
  axisGutter,
  axisTop,
  clampHour,
  clockLabel,
  dashFit,
  hourTicks,
  maxUpTo,
  roundTopPath,
} from './chart';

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

describe('dashFit：虚线两头都是短划', () => {
  it('空的宽度调过以后，n 个短划加 n − 1 个空正好是线长', () => {
    for (const [len, dash, gap] of [
      [600, 3, 5],
      [1234.5, 3, 5],
      [80, 2, 5],
    ] as const) {
      const [d, g] = dashFit(len, dash, gap).split(' ').map(Number);
      expect(d).toBe(dash);
      const n = Math.round((len + gap) / (dash + gap));
      expect(n * d + (n - 1) * g).toBeCloseTo(len, 1);
    }
  });
  it('放不下两段时没有虚线（none）', () => {
    expect(dashFit(5, 3, 5)).toBe('none');
    expect(dashFit(0, 3, 5)).toBe('none');
  });
});

describe('纵轴的数字的留白', () => {
  it('纵轴最宽的那个数的左边缘落在图的左边：左边按位数留，每位 6.11（11 的字）加右边隔开的 8', () => {
    expect(axisGutter(2)).toBe(14);
    expect(axisGutter(6)).toBe(14);
    expect(axisGutter(10)).toBe(20);
    expect(axisGutter(120)).toBe(26);
  });
  it('纵轴的顶是 10 以上时留的空比个位数宽一位', () => {
    expect(axisGutter(axisTop(9))).toBe(20); // 9 向上取偶是 10
    expect(axisGutter(axisTop(5))).toBe(14); // 5 向上取偶是 6
  });
});

describe('钟点的写法', () => {
  it('两位的时和分，一天的结尾写 24:00', () => {
    expect(clockLabel(0)).toBe('00:00');
    expect(clockLabel(14 * 60 + 20)).toBe('14:20');
    expect(clockLabel(24 * 60)).toBe('24:00');
  });
  it('每隔几小时一个，钟面铺满给的范围', () => {
    const t = hourTicks(6, 14, 414);
    expect(t.map((k) => k.x)).toEqual([14, 114, 214, 314, 414]);
    expect(t.map((k) => k.anchor)).toEqual(['middle', 'middle', 'middle', 'middle', 'end']);
  });
});

describe('roundTopPath：上端圆角的柱', () => {
  it('圆角不超过半宽和高', () => {
    expect(roundTopPath(0, 10, 4, 1, 4)).toBe('M0 10V10A1 1 0 0 1 1 9H3A1 1 0 0 1 4 10V10Z');
    expect(roundTopPath(0, 10, 2, 8, 4)).toBe('M0 10V3A1 1 0 0 1 1 2H1A1 1 0 0 1 2 3V10Z');
  });
});
