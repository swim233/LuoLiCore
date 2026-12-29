import { describe, expect, it } from 'vitest';
import { freshTrack, inputSeen, textOnEnter, valueSeen } from './number-enter';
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
