import { describe, expect, it } from 'vitest';
import { goneLabel, gonePositions } from './gone-rules';
import type { GoneMember } from './gone-rules';

const person = (name: string, extra: Partial<GoneMember> = {}): GoneMember => ({
  name,
  who: name,
  assistant: false,
  album: false,
  ...extra,
});
const luoli = person('洛璃', { who: '@assistant', assistant: true });

describe('移出了上下文的消息分组', () => {
  it('挨着的是一组，中间隔着别的条目就分开', () => {
    const at = gonePositions([true, true, false, true, false, true, true, true]);
    expect(at.map((p) => p?.group)).toEqual([
      [0, 1],
      [0, 1],
      undefined,
      [3, 3],
      undefined,
      [5, 7],
      [5, 7],
      [5, 7],
    ]);
    expect(at.map((p) => p && [p.groupFirst, p.groupLast])).toEqual([
      [true, false],
      [false, true],
      undefined,
      [true, true],
      undefined,
      [true, false],
      [false, false],
      [false, true],
    ]);
  });
});

describe('那一行的字', () => {
  it('一条：按消息、相册、回复分开写', () => {
    expect(goneLabel([person('小明')])).toEqual({ name: '小明', text: '的消息已移出上下文' });
    expect(goneLabel([person('小雨', { album: true })])).toEqual({
      name: '小雨',
      text: '的相册已移出上下文',
    });
    expect(goneLabel([{ ...luoli, album: true }])).toEqual({
      name: '洛璃',
      text: '的回复已移出上下文',
    });
  });
  it('一个人的几条：写条数，相册也算消息', () => {
    expect(goneLabel([person('书虫'), person('书虫', { album: true }), person('书虫')])).toEqual({
      name: '书虫',
      text: '的 3 条消息已移出上下文',
    });
    expect(goneLabel([luoli, luoli])).toEqual({ name: '洛璃', text: '的 2 条回复已移出上下文' });
  });
  it('几个人的：只写条数', () => {
    expect(goneLabel([person('小明'), luoli, person('小雨')])).toEqual({
      text: '3 条消息已移出上下文',
    });
  });
});
