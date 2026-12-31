import { describe, expect, it } from 'vitest';
import { seenOf, thumbFrame } from './morph-math';

const seen = { x: 0, y: 100, w: 500, h: 400 };

describe('小图露出来的那一段', () => {
  it('被标题挡住一半：图还是原来的位置和大小，只裁掉挡住的', () => {
    const f = thumbFrame({ x: 50, y: 40, w: 200, h: 100 }, 8, { w: 400, h: 200 }, seen);
    expect(f.box).toEqual({ x: 50, y: 40, w: 200, h: 100 });
    expect(f.vis).toEqual({ x: 50, y: 100, w: 200, h: 40 });
  });

  it('整个滚出去：收成近的那条边上没有面积的一条', () => {
    expect(seenOf({ x: 50, y: -300, w: 200, h: 100 }, seen)).toEqual({
      x: 50,
      y: 100,
      w: 200,
      h: 0,
    });
    expect(seenOf({ x: 50, y: 900, w: 200, h: 100 }, seen)).toEqual({
      x: 50,
      y: 500,
      w: 200,
      h: 0,
    });
  });
});
