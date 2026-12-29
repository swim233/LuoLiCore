import { describe, expect, it } from 'vitest';
import { isLocked, judgedWords } from './entries.js';
import { parse, partsOf } from './scan.js';

const file = (code: string) => parse('a.tsx', code);
const shown = (s: ReturnType<typeof file>['slots'][number]) =>
  partsOf(s)
    .map((p) => (typeof p === 'string' ? p : '…'))
    .join('');

describe('锁住', () => {
  const locked = (...codes: string[]) => {
    const files = codes.map((c) => file(c));
    const words = judgedWords(files);
    return files.flatMap((f) => f.slots.filter((s) => isLocked(s, words)).map(shown));
  };

  it.each(["x === '甲'", "x.startsWith('甲')", "['甲'].includes(x)", "({ '甲': 1 })"])(
    '拿来比较、判断的：%s',
    (code) => {
      expect(locked(`f(${code});`)).toContain('甲');
    },
  );

  it('case 也是；别处整句一模一样的也锁，只是包含的不锁', () => {
    expect(
      locked(
        "switch (x) { case '甲': break; }",
        'const a = <p title="甲">甲</p>; const b = \'甲乙\';',
      ),
    ).toEqual(['甲', '甲', '甲']);
  });

  it('选择器里写着的属性值也锁', () => {
    expect(
      locked(
        'el.querySelector(\'[aria-label="关闭"]\')',
        'const a = <b aria-label="关闭" title="关" />;',
      ),
    ).toEqual(['[aria-label="关闭"]', '关闭']);
  });
});
