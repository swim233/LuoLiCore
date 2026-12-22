import { describe, expect, it } from 'vitest';
import { replayOnly, swapFirst, swapPush, swapSettle } from './swap-rules';
import type { Mark } from './swap-rules';

const mark = (live: number, replay: number): Mark => ({ live, replay });

describe('什么时候放换字的动画', () => {
  it('什么都没变：不算补发的', () => {
    expect(replayOnly(mark(2, 2), mark(2, 2))).toBe(false);
  });
});

describe('换字时的一叠', () => {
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
});
