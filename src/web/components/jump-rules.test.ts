import { describe, expect, it } from 'vitest';
import { jumpCount, jumpHop, jumpShown } from './jump-rules';

describe('「到底部」钮什么时候出现', () => {
  it('离最底下超过可见高度的三分之一：出现；刚好三分之一以内：不出现', () => {
    expect(jumpShown(301, 900)).toBe(true);
    expect(jumpShown(300, 900)).toBe(false);
    expect(jumpShown(0, 900)).toBe(false);
  });
  it('滚动区还没量出高度：不出现', () => {
    expect(jumpShown(500, 0)).toBe(false);
  });
});

describe('点了「到底部」以后怎么走', () => {
  it('离底不超过两屏：不用跳，直接平滑滚到底', () => {
    expect(jumpHop(1000, 600)).toBe(0);
    expect(jumpHop(1800, 900)).toBe(0);
  });
  it('刚好两屏：仍是平滑滚；超过两屏：先跳到离底一屏的地方（再平滑滚完）', () => {
    expect(jumpHop(1200, 600)).toBe(0);
    expect(jumpHop(1201, 600)).toBe(601);
    expect(jumpHop(5000, 800)).toBe(4200);
  });
  it('跳完以后离底正好一屏', () => {
    const from = 7300;
    const view = 650;
    expect(from - jumpHop(from, view)).toBe(view);
  });
  it('滚动区还没量出高度：不跳', () => {
    expect(jumpHop(9999, 0)).toBe(0);
  });
});

describe('钮上的数字', () => {
  it('没有未读不写；超过 99 写 99+，和列表里的一样', () => {
    expect(jumpCount(0)).toBe('');
    expect(jumpCount(7)).toBe('7');
    expect(jumpCount(99)).toBe('99');
    expect(jumpCount(100)).toBe('99+');
  });
});
