import { describe, expect, it } from 'vitest';
import { formatRef, newRef, parseRef } from './index.js';

describe('编号', () => {
  it('生成：6 位小写十六进制，不带 #；每次不一样', () => {
    const refs = Array.from({ length: 200 }, () => newRef());

    for (const ref of refs) expect(ref).toMatch(/^[0-9a-f]{6}$/);
    // 2^24 种里取 200 个，全都相同的可能可以不计
    expect(new Set(refs).size).toBeGreaterThan(1);
  });

  it('写成给人看的样子：前面加 #', () => {
    expect(formatRef('a3f9c2')).toBe('#a3f9c2');
  });

  it('认编号：带不带 #、大写小写、前后有空白都认，认出来的是 6 位小写', () => {
    for (const text of [
      'a3f9c2',
      '#a3f9c2',
      'A3F9C2',
      '#A3f9C2',
      '  #a3f9c2  ',
      '\ta3f9c2\n',
      ' #A3F9C2 ',
    ]) {
      expect(parseRef(text)).toBe('a3f9c2');
    }
    expect(parseRef('000000')).toBe('000000');
  });

  it('认编号：不是 6 位十六进制的认不出', () => {
    for (const text of [
      '',
      '   ',
      '#',
      'a3f9c',
      '#a3f9c',
      'a3f9c2a',
      'g3f9c2',
      '##a3f9c2',
      '# a3f9c2',
      'a3f9c2#',
      'a3 f9c2',
      '0xa3f9c2',
      '＃a3f9c2',
      't7',
      '7',
    ]) {
      expect(parseRef(text)).toBeUndefined();
    }
  });

  it('生成的编号写成给人看的样子以后还认得回来', () => {
    for (let i = 0; i < 50; i++) {
      const ref = newRef();
      expect(parseRef(formatRef(ref))).toBe(ref);
      expect(parseRef(formatRef(ref).toUpperCase())).toBe(ref);
    }
  });
});
