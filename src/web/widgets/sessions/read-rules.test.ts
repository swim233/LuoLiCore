import { describe, expect, it } from 'vitest';
import { followsNew, readTarget, settledOf } from './read-rules';
import type { ReadState } from './read-rules';

/** 满足全部条件的状态：停稳了、有人在看、在最底下、最后一条 50、已读到 40、50 已经取到 */
const ready: ReadState = {
  atBottom: true,
  lastSeq: 50,
  readSeq: 40,
  loadedSeq: 50,
  active: true,
  settled: true,
};
const with_ = (over: Partial<ReadState>): ReadState => ({ ...ready, ...over });

describe('什么时候把会话标成已读', () => {
  it('停稳了、有人在看、滚到最底下、已读位置落后：标到最后一条', () => {
    expect(readTarget(ready)).toBe(50);
  });

  it('打开、切换过来、还原的形变还没走完（或这个时间线不是现在看得见的那个）：不标，哪怕已经在最底下', () => {
    expect(readTarget(with_({ settled: false }))).toBeNull();
  });

  it('标签页不在前台，或浏览器窗口没有焦点：不标', () => {
    expect(readTarget(with_({ active: false }))).toBeNull();
  });

  it('没滚到最底下：不标，只看了上面几条不算', () => {
    expect(readTarget(with_({ atBottom: false }))).toBeNull();
  });

  it('会话里没有消息：不标', () => {
    expect(readTarget(with_({ lastSeq: null, readSeq: 0, loadedSeq: 0 }))).toBeNull();
  });

  it('已读位置已经到了最后一条（或更后）：不标，已读只往前走', () => {
    expect(readTarget(with_({ readSeq: 50 }))).toBeNull();
    expect(readTarget(with_({ readSeq: 60 }))).toBeNull();
  });

  it('页面里还没取到最后一条：不标，没看到最后一条不能说读到了', () => {
    expect(readTarget(with_({ loadedSeq: 49 }))).toBeNull();
    expect(readTarget(with_({ loadedSeq: 0 }))).toBeNull();
  });
});

describe('新消息来的那一刻，时间线会不会跟着它到底', () => {
  const still = { sliding: false, fromBottom: 0, wheelDir: 0 as const };
  it('停在最底下、离底很近、正在往底下滑：会', () => {
    expect(followsNew(still)).toBe(true);
    expect(followsNew({ ...still, fromBottom: 79 })).toBe(true);
    expect(followsNew({ ...still, sliding: true, fromBottom: 600 })).toBe(true);
  });
  it('往上翻开了、滚轮正往上走（哪怕离底还很近）：不会', () => {
    expect(followsNew({ ...still, fromBottom: 80 })).toBe(false);
    expect(followsNew({ ...still, fromBottom: 20, wheelDir: -1 })).toBe(false);
  });
});

describe('时间线停稳了没有', () => {
  it('卡片的：桌面上没有开着的全屏，形变也走完了', () => {
    expect(settledOf('card', null, false)).toBe(true);
  });
  it('卡片的：开着全屏时被盖在下面，不算，不论开着的是哪个全屏', () => {
    expect(settledOf('card', 'sessions', false)).toBe(false);
    expect(settledOf('card', 'now', false)).toBe(false);
  });
  it('卡片的：还原的形变没走完时不算（真卡片还没露出来）', () => {
    expect(settledOf('card', null, true)).toBe(false);
  });
  it('全屏的：开着的是「会话」，形变走完了', () => {
    expect(settledOf('full', 'sessions', false)).toBe(true);
  });
  it('全屏的：形变没走完、换到了别的全屏、已经还原回桌面，都不算', () => {
    expect(settledOf('full', 'sessions', true)).toBe(false);
    expect(settledOf('full', 'today', false)).toBe(false);
    expect(settledOf('full', null, false)).toBe(false);
  });
});
