import { describe, expect, it } from 'vitest';
import type { Entry, State } from './api';
import { textKey } from './parts';
import { buildRows, filterRows, follow } from './rows';

/** 一个文件里依次是这几句 */
const file = (...texts: string[]): Entry[] =>
  texts.map((text, i) => ({
    id: `a.tsx#${i}`,
    rev: 'r',
    file: 'a.tsx',
    line: i + 1,
    area: 'other',
    parts: [text],
    original: [text],
    vars: [],
    context: text,
    same: 0,
    service: [],
    tests: [],
  }));

/** 原来的第 i 句现在是第几句 */
const moved = (before: Entry[], after: Entry[]) => {
  const found = follow(before, after);
  return before.map((e) => found.get(e.id)?.id.split('#')[1] ?? '-').join(' ');
};

describe('文件被别的东西改过以后，原来的句子跟到哪一句（草稿、选中的跟着它走）', () => {
  it('前面插了、删了一句，跟着字走', () => {
    expect(moved(file('甲', '乙', '甲'), file('新', '甲', '乙', '甲'))).toBe('1 2 3');
    expect(moved(file('甲', '乙', '丙'), file('乙', '丙'))).toBe('- 0 1');
  });

  it('自己这一处被改了，不跳到别处字一样的句子上', () => {
    expect(moved(file('甲', '乙', '甲'), file('甲', '乙', '丙'))).toBe('0 1 2');
    expect(moved(file('甲', '甲'), file('丙', '甲'))).toBe('0 1');
    expect(moved(file('甲', '乙', '丙'), file('甲', '丁', '丙'))).toBe('0 1 2');
  });

  it('两句换了次序', () => {
    expect(moved(file('甲', '乙', '丙'), file('改', '丙', '乙'))).toBe('0 2 1');
  });
});

const state = (entries: Entry[]): State => ({
  entries,
  changes: [],
  areas: [],
  check: { state: 'idle', errors: [] },
  root: '/w',
});

/** 共 {变量} 个 */
const counted = (id: number, label: string): Entry => ({
  ...file('')[0]!,
  id: `a.tsx#${id}`,
  parts: ['共 ', { v: 0 }, ' 个'],
  original: ['共 ', { v: 0 }, ' 个'],
  vars: [{ label, code: label.slice(1, -1) }],
});

describe('列表里列哪几行', () => {
  it('「查看」按字加变量的位置列，变量叫什么不管', () => {
    const other = { ...file('共 个')[0]!, id: 'a.tsx#2' };
    const entries = [counted(0, '{convs.length}'), counted(1, '{rows.length}'), other];
    const rows = buildRows(state(entries), {});
    const exact = textKey(entries[0]!.parts);
    const shown = filterRows(rows, { query: '个', area: '', only: 'all', exact });
    expect(shown.map((r) => r.key)).toEqual(['a.tsx#0', 'a.tsx#1']);
  });

  it('存成空的一句，搜原文搜得到', () => {
    const rows = buildRows(state([{ ...file('甲句')[0]!, parts: [] }, ...file('乙句')]), {});
    const shown = filterRows(rows, { query: '甲', area: '', only: 'all', exact: null });
    expect(shown.map((r) => r.original)).toEqual([['甲句']]);
  });

  it('「已修改」里也有没保存的，找不回位置的草稿排在最前', () => {
    const [a, b] = file('甲', '乙');
    const rows = buildRows(state([a!, b!]), {
      'a.tsx#1': { seq: 1, text: '乙改', entry: b! },
      'lost:a.tsx#5': { seq: 2, text: '丙改', entry: { ...a!, id: 'a.tsx#5', parts: ['丙'] } },
    });
    expect(rows.changed.map((r) => r.key)).toEqual(['lost:a.tsx#5', 'a.tsx#1']);
  });
});
