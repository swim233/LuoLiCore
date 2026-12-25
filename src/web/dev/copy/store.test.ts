import { describe, expect, it, vi } from 'vitest';
import type { Entry, State } from './api';
import { api } from './client';
import { discard, edit, refresh, rowsNow, select, store } from './store';

/** 一个文件里依次是这几句时的状态 */
const state = (...texts: string[]): State => ({
  entries: texts.map((text, i): Entry => ({
    id: `a.tsx#${i}`,
    rev: texts.join(),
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
  })),
  changes: [],
  areas: [],
  check: { state: 'idle', errors: [] },
  root: '/w',
});

const read = async (next: State) => {
  vi.spyOn(api, 'state').mockResolvedValueOnce(next);
  await refresh();
};

/** 「已修改」里列着的草稿 */
const listed = () => rowsNow()!.changed.map((r) => store.get().drafts[r.key]?.text);

describe('正在改的句子被别的东西删掉', () => {
  it('前后丢了两份（后一句接过了前一句的编号），两份都在，各自能看、能放弃', async () => {
    const typeAt = (id: string, text: string) => {
      select(id);
      edit(rowsNow()!.byKey.get(id)!, text);
    };
    await read(state('甲', '乙', '丙'));
    typeAt('a.tsx#1', '乙改');
    await read(state('甲', '丙'));
    typeAt('a.tsx#1', '丙改');
    await read(state('甲'));

    expect(listed()).toEqual(['乙改', '丙改']);
    const [first, second] = rowsNow()!.changed;
    expect(store.get().selected).toBe(second!.key);
    expect([first!.parts, second!.parts]).toEqual([['乙'], ['丙']]);
    discard(first!.key);
    expect(listed()).toEqual(['丙改']);
    discard(second!.key);
    expect(listed()).toEqual([]);
  });
});
