import { describe, expect, it } from 'vitest';
import type { Part } from './api';
import { isEmpty, problems, spaceHints, toParts } from './parts';

const v = (i: number): Part => ({ v: i });

describe('输入框的字和 Part[] 互相换', () => {
  it('变量缺了、重了都说出是哪一个', () => {
    const labels = ['{n}', '{name}'];
    expect(problems(toParts('共 {n} 条', labels), labels)).toEqual(['缺少变量 {name}']);
    expect(problems(toParts('{n}{n} 个 {name}', labels), labels)).toEqual(['变量 {n} 重复']);
    expect(problems(toParts('共 条', labels), labels)).toEqual(['缺少变量 {n}', '缺少变量 {name}']);
    expect(problems(toParts('{name} 有 {n} 条', labels), labels)).toEqual([]);
  });

  it('空的、只剩变量的都能存；没有字、只有空白的是空的，只剩变量的不是', () => {
    for (const text of ['', ' \n　']) {
      expect(problems(toParts(text, []), [])).toEqual([]);
      expect(isEmpty(toParts(text, []))).toBe(true);
    }
    expect(problems(toParts(' {n} ', ['{n}']), ['{n}'])).toEqual([]);
    expect(isEmpty(toParts('{n}', ['{n}']))).toBe(false);
    expect(problems(toParts('', ['{n}']), ['{n}'])).toEqual(['缺少变量 {n}']);
  });

  it('原文首尾的空格丢了会提示；新文是空的不提示，只剩变量的照旧', () => {
    expect(spaceHints([' 条'], ['条'])).toEqual(['原文以空格开头，新文没有。']);
    expect(spaceHints(['共 '], ['共'])).toEqual(['原文以空格结尾，新文没有。']);
    expect(spaceHints([v(0), ' 条'], [v(0), '条'])).toEqual([]);
    expect(spaceHints([' 条 '], [' 个 '])).toEqual([]);
    expect(spaceHints([' 条 '], [])).toEqual([]);
    expect(spaceHints(['共 ', v(0), ' '], [v(0)])).toEqual(['原文以空格结尾，新文没有。']);
  });
});
