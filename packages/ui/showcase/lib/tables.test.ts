import { describe, expect, it } from 'vitest';
import type { Table } from '../pages/types';
import { tableCards } from './tables';

const props: Table = {
  kind: 'props',
  rows: [
    { name: 'variant', type: `'a' | 'b'`, def: `'a'` },
    { name: 'pressed', type: 'boolean' },
  ],
  rest: 'HTMLAttributes<HTMLDivElement>',
};

describe('属性表、方法表的卡片', () => {
  it('没有表时没有卡片', () => {
    expect(tableCards([])).toEqual([]);
  });

  it('一张属性表：标题「属性」，「其余属性」排在最后，计入行数；没有默认值的是 undefined', () => {
    const [card] = tableCards([props]);
    expect(card!.title).toBe('属性');
    expect(card!.of).toBeUndefined();
    expect(card!.rows.map((r) => r.name)).toEqual(['variant', 'pressed', '其余属性']);
    expect(card!.rows[1]!.def).toBeUndefined();
    expect(card!.rows[2]).toEqual({
      key: '其余属性',
      name: '其余属性',
      type: 'HTMLAttributes<HTMLDivElement>',
      def: undefined,
    });
  });

  it('没写「其余属性」的表没有那一行', () => {
    const [card] = tableCards([{ kind: 'props', rows: [{ name: 'a', type: 'x' }] }]);
    expect(card!.rows).toHaveLength(1);
  });

  it('方法表：标题「方法」，名称那一格是显示用的写法', () => {
    const [card] = tableCards([
      { kind: 'methods', rows: [{ name: 'burst', sig: 'fx.burst(x, y)', type: 'T' }] },
    ]);
    expect(card!.title).toBe('方法');
    expect(card!.rows[0]!.name).toBe('fx.burst(x, y)');
  });

  it('几张表各成一张卡片，各带自己的组件名，次序照写的', () => {
    const cards = tableCards([
      { ...props, of: 'Tabs' },
      { ...props, of: 'Tab' },
    ]);
    expect(cards.map((c) => c.of)).toEqual(['Tabs', 'Tab']);
  });
});
