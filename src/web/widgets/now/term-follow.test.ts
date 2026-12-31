import { describe, expect, it } from 'vitest';
import { comesBack, stayOf } from './term-follow';

describe('终端跟不跟着新内容走', () => {
  /* 从卡片带着位置打开的整页放得下全部内容：没有在跟，但就停在最底 */
  it('停在最底的一定跟；没停在最底、又不跟的一定出「回到最新」，离得再近也出', () => {
    expect(stayOf(false, 0)).toBe('follow');
    expect(stayOf(false, 1.4)).toBe('follow');
    expect(stayOf(false, 3)).toBe('away');
    expect(stayOf(false, 90)).toBe('away');
  });

  it('本来就在跟的，一次来很多内容也还在跟', () => {
    expect(stayOf(true, 600)).toBe('follow');
  });
});

describe('卡片停在上面时，自己回到最底', () => {
  it('同一次回复里停着；又开始过另一次才回去', () => {
    expect(comesBack({ leftIn: 1000, latest: 1000, inUse: false })).toBe(false);
    expect(comesBack({ leftIn: 1000, latest: 2000, inUse: false })).toBe(true);
    /* 离开时还没有回复过 */
    expect(comesBack({ latest: 1000, inUse: false })).toBe(true);
  });

  it('没有回复过、有人正在用卡片时不动', () => {
    expect(comesBack({ inUse: false })).toBe(false);
    expect(comesBack({ leftIn: 1000, latest: 2000, inUse: true })).toBe(false);
  });
});
