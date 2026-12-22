import { describe, expect, it } from 'vitest';
import type { fx } from '../../src/fx';
import { definePage, methodsTable, named, propsTable, typing } from './types';

/* 页面定义的小工具函数在运行时做的事；类型上的守卫在 types-guard.ts（只给类型检查用） */

describe('页面定义的小工具', () => {
  it('没写的字段有默认：没有引入、只有 styles.css、没有相关条目和表、舞台高度不写', () => {
    const page = definePage({ zoom: 1, controls: [], Stage: () => null, usage: () => '' });
    expect(page.imports({})).toBe('');
    expect(page.styles).toEqual(['@luoli/ui/styles.css']);
    expect(page.related).toEqual([]);
    expect(page.tables).toEqual([]);
    expect(page.stageHeight).toBeUndefined();
  });

  it('propsTable、methodsTable 记下表的种类；named 加上组件名，不改原来的表', () => {
    const table = propsTable([], 'Rest');
    expect(table).toEqual({ kind: 'props', rows: [], rest: 'Rest' });
    expect(methodsTable<typeof fx, 'fx'>([])).toEqual({ kind: 'methods', rows: [] });
    expect(named('Tabs', table)).toEqual({ ...table, of: 'Tabs' });
    expect(table.of).toBeUndefined();
  });

  it('typing 给出一个字一个字出现的步骤', () => {
    expect(typing('text', '甲乙', 100)).toEqual([
      { wait: 100, set: { text: '甲' } },
      { wait: 100, set: { text: '甲乙' } },
    ]);
  });
});
