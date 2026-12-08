import { describe, expect, it } from 'vitest';
import { firstShown } from './clip-top';

describe('firstShown：消息贴底往上排，上边落在淡出带里的整条藏掉', () => {
  const none = [false, false, false, false];
  it('都在淡出带下面：一条不藏', () => {
    expect(firstShown([40, 100, 160, 220], none, 40, false)).toBe(0);
  });
  it('上边在淡出带里（含刚好差一点）的整条藏，从上往下数到第一条完整的', () => {
    expect(firstShown([-80, 10, 39, 90], none, 40, false)).toBe(3);
    expect(firstShown([-80, 10, 39.6, 90], none, 40, false)).toBe(2);
  });
  it('最后一条再高、再靠上也留着', () => {
    expect(firstShown([-300, -200, -100], [false, false, false], 40, false)).toBe(2);
    expect(firstShown([-300], [false], 40, false)).toBe(0);
  });
  it('没有消息：从 0 起', () => {
    expect(firstShown([], [], 40, true)).toBe(0);
  });
  it('预览开头不能是「接着上一条说」的：藏过以后再往后藏到有头的那条', () => {
    const conts = [false, true, true, false, true];
    expect(firstShown([-50, 10, 60, 120, 180], conts, 40, true)).toBe(3);
    // 不要求时（对话）开头是什么都行
    expect(firstShown([-50, 10, 60, 120, 180], conts, 40, false)).toBe(2);
  });
  it('「接着上一条说」的藏到最后一条为止', () => {
    expect(firstShown([60, 120], [true, true], 40, true)).toBe(1);
  });
});
