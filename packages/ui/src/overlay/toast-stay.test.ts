import { describe, expect, it } from 'vitest';
import { toastStay } from './toast-stay';

describe('提示条停多久', () => {
  it('12 个字以内 2.6 秒，每多一个字加 0.1 秒，最长 5 秒', () => {
    expect(['', '已复制', '字'.repeat(12)].map((s) => toastStay(s, false))).toEqual([
      2600, 2600, 2600,
    ]);
    expect(toastStay('字'.repeat(13), false)).toBe(2700);
    expect(toastStay('已保存，自下一次回复 起生效', false)).toBe(2800);
    expect(toastStay('字'.repeat(36), false)).toBe(5000);
    expect(toastStay('字'.repeat(80), false)).toBe(5000);
  });

  it('带钮的一律 6 秒', () => {
    expect(toastStay('已删除', true)).toBe(6000);
    expect(toastStay('字'.repeat(80), true)).toBe(6000);
  });
});
