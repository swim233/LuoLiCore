import { describe, expect, it } from 'vitest';
import type { Entry, State } from './api';
import { buildRows, filterRows } from './rows';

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

const state = (entries: Entry[]): State => ({
  entries,
  changes: [],
  areas: [],
  check: { state: 'idle', errors: [] },
  root: '/w',
});

describe('列表里列哪几行', () => {
  it('存成空的一句，搜原文搜得到', () => {
    const rows = buildRows(state([{ ...file('甲句')[0]!, parts: [] }, ...file('乙句')]), {});
    const shown = filterRows(rows, { query: '甲', area: '', only: 'all', exact: null });
    expect(shown.map((r) => r.original)).toEqual([['甲句']]);
  });
});
