import { describe, expect, it } from 'vitest';
import { foldSlots } from './fold-rules';

const items = (keys: string) => [...keys].map((key) => ({ key, item: key }));
const show = (s: ReturnType<typeof foldSlots>) =>
  s.map((x) => (x.out ? `(${x.key})` : x.key)).join('');

describe('会增减的行', () => {
  it('没了的留在原处收起来，连着没了几行的次序不变', () => {
    const was = foldSlots([], items('abcd'));
    const cut = foldSlots(was, items('ad'));
    expect(show(cut)).toBe('a(b)(c)d');
    expect(show(foldSlots(cut, items('d')))).toBe('(a)(b)(c)d');
  });
  it('还没收完又回来了：还是那一行', () => {
    const cut = foldSlots(foldSlots([], items('abc')), items('ac'));
    expect(show(foldSlots(cut, items('abc')))).toBe('abc');
  });
});
