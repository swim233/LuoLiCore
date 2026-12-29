import { describe, expect, it } from 'vitest';
import { pushAmount } from './push';
import type { PushInput } from './push';

/* 「此刻」终端的上推：不是新行带来的高度变化不推 */
const EST = 22;
const GAP = 2;
function run(o: {
  rows: [id: string, size: number][];
  prev: Record<string, number>;
  born: Record<string, number>;
  no: number;
}) {
  const input: PushInput = {
    ids: o.rows.map(([id]) => id),
    sizes: new Map(o.rows),
    prev: new Map(Object.entries(o.prev)),
    live: new Set(),
    born: new Map(Object.entries(o.born)),
    no: o.no,
    gap: GAP,
  };
  return pushAmount(input);
}

describe('pushAmount', () => {
  it('挂载后第一次量出真实行高：不推（挂上时按估计的 22 算，下一次提交里量到真实的）', () => {
    const rows: [string, number][] = [
      ['a', 22],
      ['b', 66],
      ['c', 44],
    ];
    expect(
      run({
        rows,
        prev: { a: EST, b: EST, c: EST },
        born: { a: 0, b: 0, c: 0 },
        no: 1,
      }),
    ).toBe(0);
  });
});
