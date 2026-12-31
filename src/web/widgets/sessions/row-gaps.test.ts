import { describe, expect, it } from 'vitest';
import { estOf, gapsOf } from './row-gaps';
import type { GapRow } from './row-gaps';

const peer: GapRow = { kind: 'peer' };
const more: GapRow = { kind: 'peer', joined: true };
const her: GapRow = { kind: 'her' };

describe('两条之间的空', () => {
  it('同一个人连着说的最近，人和人之间其次，和洛璃、居中的行之间最远', () => {
    expect(gapsOf([peer, more, peer, her, peer, { kind: 'line' }, { kind: 'seg' }, her])).toEqual([
      3, 14, 20, 20, 20, 24, 24, 0,
    ]);
  });
  it('收着的不占地方，隔着它看下一条', () => {
    const shut: GapRow = { ...peer, hidden: true };
    expect(gapsOf([peer, { kind: 'line' }, shut, shut, peer, shut])).toEqual([20, 20, 0, 0, 0, 0]);
  });
  it('展开着的一组：第一条上面按居中的一行算，下面按它自己算', () => {
    expect(gapsOf([peer, { ...peer, lined: true }, more, peer])).toEqual([20, 3, 14, 0]);
  });
});

it('估高：带名字的多一行，洛璃的总带着，收着的是 0，下面的空算在里面', () => {
  expect(estOf({ ...peer, head: true }, 14)).toBe(76);
  expect(estOf({ ...more, head: false }, 3)).toBe(43);
  expect(estOf({ ...her, head: false }, 20)).toBe(84);
  expect(estOf({ kind: 'line', head: false }, 20)).toBe(48);
  expect(estOf({ ...peer, head: true, hidden: true }, 0)).toBe(0);
});
