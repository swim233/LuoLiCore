import { describe, expect, it } from 'vitest';
import { displayText, freshTrack, inputSeen, textOnEnter, valueSeen } from './number-enter';
import type { EnterTrack } from './number-enter';

const fmt = (n: number) => new Intl.NumberFormat('en-US', { useGrouping: false }).format(n);

/** 模拟一次打字：先来输入事件，Base UI 解析成功时报值（value 为 undefined 表示解析不出来，不报） */
const type = (t: EnterTrack, value?: number | null): EnterTrack => {
  const after = inputSeen(t);
  return value === undefined ? after : valueSeen(after, value);
};

describe('数字输入回车时框里该显示什么', () => {
  it('输入 999、上限 200：值是 200，回车把框里的字换成 200', () => {
    let t = freshTrack();
    t = type(t, 9);
    t = type(t, 99);
    t = type(t, 200); // 打 999，Base UI 夹成 200
    expect(textOnEnter(t, '999', fmt)).toBe('200');
  });
  it('输入 0、下限 1：回车换成 1', () => {
    expect(textOnEnter(type(freshTrack(), 1), '0', fmt)).toBe('1');
  });
  it('打字中途的字（和值一样）不换：输入 99 时回车前后都是 99', () => {
    const t = type(type(freshTrack(), 9), 99);
    expect(textOnEnter(t, '99', fmt)).toBeNull();
  });
  it('前导的零、多余的小数：回车整理成失焦时的样子', () => {
    expect(textOnEnter(type(freshTrack(), 7), '007', fmt)).toBe('7');
    expect(textOnEnter(type(freshTrack(), 12.5), '12.50', fmt)).toBe('12.5');
  });
  it('空着回车：不换（值是 null）', () => {
    expect(textOnEnter(type(freshTrack(), null), '', fmt)).toBeNull();
  });
  it('什么都没打过：不换', () => {
    expect(textOnEnter(freshTrack(), '50', fmt)).toBeNull();
  });
  it('最后一次输入解析不出数字（只剩一个「-」）：不换，和失焦时一样', () => {
    let t = type(freshTrack(), 5);
    t = type(t); // 又打了一个字符，解析不出来，Base UI 没报值
    expect(textOnEnter(t, '5-', fmt)).toBeNull();
  });
  it('解析不出来的字后来又改成能解析的：照最后一次换', () => {
    let t = type(freshTrack(), 5);
    t = type(t);
    t = type(t, 200); // 改成 250，上限 200，Base UI 报的是夹住的 200
    expect(textOnEnter(t, '250', fmt)).toBe('200');
  });
  it('打完字又用方向键、加减钮改了值：Base UI 已经把字同步成值，算出来的字一样，不换', () => {
    let t = type(freshTrack(), 200);
    t = valueSeen(t, 199); // 方向键减一：没有输入事件，只有 onValueChange
    expect(textOnEnter(t, '199', fmt)).toBeNull();
  });
  it('同步以后再回车：不再换', () => {
    let t = type(freshTrack(), 200);
    expect(textOnEnter(t, '999', fmt)).toBe('200');
    // 换字走一次输入事件，Base UI 又报一次 200
    t = valueSeen(inputSeen(t), 200);
    expect(textOnEnter(t, '200', fmt)).toBeNull();
  });
  it('用的是调用方给的格式（比如带单位的、不同的小数位数）', () => {
    const twoDigits = (n: number) => n.toFixed(2);
    expect(textOnEnter(type(freshTrack(), 3), '3', twoDigits)).toBe('3.00');
  });
});

describe('displayText：按格式显示会不会丢精度', () => {
  const dflt = { useGrouping: false };
  it('默认格式（最多显示 3 位小数）：整数、少于 3 位的小数照显示，多于 3 位的不换', () => {
    expect(displayText(200, 'en-US', dflt)).toBe('200');
    expect(displayText(7, 'en-US', dflt)).toBe('7');
    expect(displayText(12.5, 'en-US', dflt)).toBe('12.5');
    expect(displayText(0.125, 'en-US', dflt)).toBe('0.125');
    expect(displayText(1.23456, 'en-US', dflt)).toBeNull();
    expect(displayText(0.0004, 'en-US', dflt)).toBeNull();
    expect(displayText(1.9999, 'en-US', dflt)).toBeNull();
  });
  it('千分位', () => {
    const grouped = { useGrouping: true };
    expect(displayText(1234567, 'en-US', grouped)).toBe('1,234,567');
    expect(displayText(1234.56789, 'en-US', grouped)).toBeNull();
  });
  it('百分比（默认 0 位）：整数个百分点照显示，带小数的不换；写了位数的照位数', () => {
    expect(displayText(0.5, 'en-US', { style: 'percent' })).toBe('50%');
    expect(displayText(0.12, 'en-US', { style: 'percent' })).toBe('12%');
    expect(displayText(0.12345, 'en-US', { style: 'percent' })).toBeNull();
    expect(displayText(0.005, 'en-US', { style: 'percent' })).toBeNull();
    expect(displayText(-0.016, 'en-US', { style: 'percent' })).toBeNull();
    expect(displayText(0.125, 'en-US', { style: 'percent', maximumFractionDigits: 1 })).toBe(
      '12.5%',
    );
    expect(
      displayText(0.12345, 'en-US', { style: 'percent', maximumFractionDigits: 1 }),
    ).toBeNull();
  });
  it('货币（默认 2 位）', () => {
    const cny = { style: 'currency', currency: 'CNY', useGrouping: false } as const;
    expect(displayText(12.35, 'en-US', cny)).toBe('CN¥12.35');
    expect(displayText(1234.5, 'en-US', cny)).toBe('CN¥1234.50');
    expect(displayText(12.345, 'en-US', cny)).toBeNull();
    expect(displayText(1234.567, 'en-US', cny)).toBeNull();
  });
  it('写了小数位数：最多 0 位、最多 1 位、最少 2 位', () => {
    expect(displayText(7, 'en-US', { maximumFractionDigits: 0 })).toBe('7');
    expect(displayText(7.5, 'en-US', { maximumFractionDigits: 0 })).toBeNull();
    expect(displayText(7.5, 'en-US', { maximumFractionDigits: 1 })).toBe('7.5');
    expect(displayText(7.25, 'en-US', { maximumFractionDigits: 1 })).toBeNull();
    expect(displayText(3, 'en-US', { minimumFractionDigits: 2 })).toBe('3.00');
    expect(displayText(3.456, 'en-US', { minimumFractionDigits: 2 })).toBe('3.456');
    expect(displayText(3.4567, 'en-US', { minimumFractionDigits: 2 })).toBeNull();
  });
  it('写了有效数字', () => {
    const sig = { maximumSignificantDigits: 3 };
    expect(displayText(1.23, 'en-US', sig)).toBe('1.23');
    expect(displayText(1230, 'en-US', sig)).toBe('1,230');
    expect(displayText(1.2345, 'en-US', sig)).toBeNull();
  });
  it('别的语言的小数点', () => {
    expect(displayText(1.5, 'de-DE', dflt)).toBe('1,5');
    expect(displayText(1.23456, 'de-DE', dflt)).toBeNull();
  });
  it('格式的选项不合法时当成会丢精度（null），不抛错', () => {
    expect(
      displayText(1, 'en-US', { minimumFractionDigits: 5, maximumFractionDigits: 2 }),
    ).toBeNull();
    expect(displayText(1, 'en-US', { style: 'currency' })).toBeNull();
  });
  it('textOnEnter 和 displayText 连起来：丢精度的不换，没丢的照换', () => {
    const show = (n: number) => displayText(n, 'en-US', dflt);
    expect(textOnEnter(type(freshTrack(), 1.23456), '1.23456', show)).toBeNull();
    expect(textOnEnter(type(freshTrack(), 200), '999', show)).toBe('200');
    expect(textOnEnter(type(freshTrack(), 12.5), '12.50', show)).toBe('12.5');
    expect(textOnEnter(type(freshTrack(), 7), '007', show)).toBe('7');
  });
});
