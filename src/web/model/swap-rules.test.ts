import { describe, expect, it } from 'vitest';
import { replayOnly, swapAnimates, swapEnded, swapFirst, swapPush, swapSettle } from './swap-rules';
import type { Mark } from './swap-rules';

const mark = (live: number, replay: number): Mark => ({ live, replay });

describe('什么时候放换字的动画', () => {
  it('实时的变化放', () => {
    expect(swapAnimates(mark(3, 1), mark(4, 1), true, true)).toBe(true);
  });
  it('只是按现场补发的（刷新、重连）：不放', () => {
    const a = mark(0, 0),
      b = mark(0, 2);
    expect(replayOnly(a, b)).toBe(true);
    expect(swapAnimates(a, b, true, true)).toBe(false);
  });
  it('补发之外同时还有实时的变化：照常放', () => {
    const a = mark(0, 0),
      b = mark(1, 2);
    expect(replayOnly(a, b)).toBe(false);
    expect(swapAnimates(a, b, true, true)).toBe(true);
  });
  it('内容没换、关动画：不放', () => {
    const a = mark(0, 0),
      b = mark(1, 0);
    expect(swapAnimates(a, b, false, true)).toBe(false);
    expect(swapAnimates(a, b, true, false)).toBe(false);
  });
  it('什么都没变：不算补发的', () => {
    expect(replayOnly(mark(2, 2), mark(2, 2))).toBe(false);
  });
});

describe('换字时的一叠', () => {
  it('刚挂上：只有一项，在场、不放进场的动画', () => {
    expect(swapFirst('空闲', 1)).toEqual([{ id: 1, value: '空闲', on: true, enter: false }]);
  });
  it('换成新的：旧的退场，新的浮上来；退场完了只剩新的', () => {
    let s = swapFirst('空闲', 1);
    s = swapPush(s, '回复中', 2);
    expect(s.map((x) => [x.value, x.on, x.enter])).toEqual([
      ['空闲', false, false],
      ['回复中', true, true],
    ]);
    expect(swapSettle(s).map((x) => x.value)).toEqual(['回复中']);
  });
  it('快速连着换：每一项只有最后一项在场，前面的都在退场，不叠字', () => {
    let s = swapFirst('等待合并', 1);
    for (const [i, v] of ['思考中', '回复中', '调用工具', '回复中', '空闲'].entries())
      s = swapPush(s, v, i + 2);
    expect(s.filter((x) => x.on)).toHaveLength(1);
    expect(s.filter((x) => x.enter)).toHaveLength(1);
    expect(s.at(-1)!.value).toBe('空闲');
    expect(swapSettle(s)).toHaveLength(1);
  });
  it('浮上来的动画走完：进场的标记去掉，值和在场的不变；没有标记时原样返回', () => {
    let s = swapFirst('空闲', 1);
    expect(swapEnded(s)).toBe(s);
    s = swapSettle(swapPush(s, '回复中', 2));
    const done = swapEnded(s);
    expect(done.map((x) => [x.value, x.on, x.enter])).toEqual([['回复中', true, false]]);
    expect(swapEnded(done)).toBe(done);
  });
  it('浮上来的动画走完以后又换了：新的一项照样带进场的标记', () => {
    let s = swapEnded(swapPush(swapFirst('空闲', 1), '回复中', 2));
    s = swapPush(s, '思考中', 3);
    expect(s.filter((x) => x.enter).map((x) => x.value)).toEqual(['思考中']);
  });
});
