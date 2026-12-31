import { describe, expect, it } from 'vitest';
import { mergeSlots, swapSlots } from './slots';
import type { Shown } from './slots';

type S = { key: string };
const slots = (keys: string): S[] => [...keys].map((key) => ({ key }));
const start = (keys: string): Shown<S>[] => slots(keys).map((slot) => ({ key: slot.key, slot }));
/** 一格写成名字，走了的后面加 -，新来的后面加 + */
const read = (list: Shown<S>[]) =>
  list.map((w) => w.slot.key + (w.gone ? '-' : w.fresh ? '+' : '')).join(' ');

describe('列表里来了又走的格子', () => {
  it.each([
    ['abc', 'ac', 'a b- c', '走了的留在原处收起来'],
    ['ac', 'abc', 'a b+ c', '新来的在自己的位置长出来'],
    ['abc', '', 'a- b- c-', '全走了'],
    ['', 'ab', 'a+ b+', '全是新来的'],
  ])('%s 换成 %s：%s（%s）', (was, next, shown) => {
    expect(read(mergeSlots(start(was), slots(next)))).toBe(shown);
  });
  it('挪了次序的在旧处收、在新处长，两格的名字不一样', () => {
    const out = mergeSlots(start('abc'), slots('bca'));
    expect(out.filter((w) => w.slot.key === 'a')).toHaveLength(2);
    expect(new Set(out.map((w) => w.key)).size).toBe(out.length);
    expect(
      out
        .filter((w) => !w.gone)
        .map((w) => w.slot.key)
        .join(''),
    ).toBe('bca');
  });
  it('还在收着又回来了：接着用原来那一格', () => {
    const going = mergeSlots(start('abc'), slots('ac'));
    const back = mergeSlots(going, slots('abc'));
    expect(read(back)).toBe('a b c');
    expect(back[1].key).toBe('b');
  });
  it('没动的格子名字不变，里面换成新的内容', () => {
    const fresh = slots('ab');
    const out = mergeSlots(start('ab'), fresh);
    expect(out.map((w) => w.key)).toEqual(['a', 'b']);
    expect(out[0].slot).toBe(fresh[0]);
  });
  it('换了一批：没有了的当场拿掉、新有的当场放好，还在的名字不变', () => {
    const moved = mergeSlots(start('abc'), slots('bca'));
    const a = moved.find((w) => w.slot.key === 'a' && !w.gone)!;
    const out = swapSlots(moved, slots('ad'));
    expect(read(out)).toBe('a d');
    expect(out[0].key).toBe(a.key);
  });
});
