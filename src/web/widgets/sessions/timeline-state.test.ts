import { beforeEach, describe, expect, it } from 'vitest';
import type { Open, Place } from './timeline-rules';
import {
  getOpen,
  handFullPlaceToCard,
  initialPlace,
  placeOf,
  resetTimelineState,
  savePlace,
  setOpen,
  tlSync,
} from './timeline-state';

const at = (conv: string, key: string, top: number): Place => ({ conv, at: { key, top } });
const OPEN: Open = {
  conv: 'c1',
  token: 1,
  web: false,
  hadUnread: true,
  readSeq: 4,
  anchorId: 'm5',
};

beforeEach(() => {
  resetTimelineState();
});

describe('时间线的模块级状态', () => {
  it('「打开」那一刻定下的两边共用：设一次，读到的是同一份；数据整批换了就清掉', () => {
    expect(getOpen()).toBeNull();
    setOpen(OPEN);
    expect(getOpen()).toBe(OPEN);
    resetTimelineState();
    expect(getOpen()).toBeNull();
  });

  it('卡片从自己记的位置摆好；全屏先取自己记的，没有就取卡片的（从桌面进全屏）', () => {
    savePlace('card', at('c1', 'a', -10));
    expect(initialPlace('card')).toEqual(at('c1', 'a', -10));
    expect(initialPlace('full')).toEqual(at('c1', 'a', -10));
    savePlace('full', at('c1', 'b', -30));
    expect(initialPlace('full')).toEqual(at('c1', 'b', -30));
    // 卡片的不受全屏的影响
    expect(initialPlace('card')).toEqual(at('c1', 'a', -10));
  });

  it('还原回桌面：全屏的位置交给卡片，全屏自己的作废，通知卡片重摆（rev 变了）', () => {
    savePlace('card', at('c1', 'a', -10));
    savePlace('full', at('c2', 'z', -4));
    const rev = tlSync.get().rev;
    expect(handFullPlaceToCard()).toBe(true);
    expect(placeOf('card')).toEqual(at('c2', 'z', -4));
    expect(placeOf('full')).toBeNull();
    expect(tlSync.get().rev).toBe(rev + 1);
  });

  it('全屏里停在最底下的，交给卡片以后卡片也回到最底下', () => {
    savePlace('full', { conv: 'c1', at: 'bottom' });
    handFullPlaceToCard();
    expect(placeOf('card')).toEqual({ conv: 'c1', at: 'bottom' });
  });

  it('全屏没记位置（没打开过会话的全屏）：卡片不动，也不通知重摆', () => {
    savePlace('card', at('c1', 'a', -10));
    const rev = tlSync.get().rev;
    expect(handFullPlaceToCard()).toBe(false);
    expect(placeOf('card')).toEqual(at('c1', 'a', -10));
    expect(tlSync.get().rev).toBe(rev);
  });

  it('打开到一半又关（apply 为假）：卡片的位置和 rev 都不动，全屏记的作废，下次打开不会用过期的', () => {
    savePlace('card', at('c1', 'a', -10));
    savePlace('full', at('c1', 'b', -30));
    const rev = tlSync.get().rev;
    expect(handFullPlaceToCard(false)).toBe(false);
    expect(placeOf('card')).toEqual(at('c1', 'a', -10));
    expect(placeOf('full')).toBeNull();
    expect(tlSync.get().rev).toBe(rev);
    expect(initialPlace('full')).toEqual(at('c1', 'a', -10));
  });
});
