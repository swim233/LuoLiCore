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
});
