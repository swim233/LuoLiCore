import { describe, expect, it } from 'vitest';
import { openPlan, slotOf } from './open-groups';
import type { ChatPart } from './types';

const img = (src: string, w = 100, h = 80): ChatPart => ({
  kind: 'image',
  info: { src, width: w, height: h },
});
const tool = (name: string, srcs: string[]): ChatPart => ({
  kind: 'tool',
  name,
  label: '',
  state: 'ok',
  input: {},
  images: srcs.map((src) => ({ src })),
});

describe('点开看大图：一组图怎么取', () => {
  it('图片块和工具结果里的图连着按先后排成一组，中间的文字、思考不打断', () => {
    const plan = openPlan([
      img('a'),
      { kind: 'text', text: '看看这个' },
      img('b'),
      tool('抓取网页', ['c', 'd']),
    ]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.map((g) => g.src)).toEqual(['a', 'b', 'c', 'd']);
    expect(plan.at.get(slotOf(0))).toEqual([0, 0]);
    expect(plan.at.get(slotOf(2))).toEqual([0, 1]);
    expect(plan.at.get(slotOf(3, 0))).toEqual([0, 2]);
    expect(plan.at.get(slotOf(3, 1))).toEqual([0, 3]);
  });
});
