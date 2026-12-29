import { describe, expect, it } from 'vitest';
import { cleanValue, sameValue } from './settings-rules';
import type { ValueItem } from './settings-rules';

const base = { group: 'telegram', source: 'env', required: false } as const;
const words = { ...base, name: 'LUOLI_WAKE_WORDS', kind: 'words', value: ['nori'] } as ValueItem;

describe('cleanValue', () => {
  it('唤醒词转小写、去掉空的、去重', () => {
    expect(cleanValue(words, [' NORI ', 'nori', '', '洛璃'])).toEqual(['nori', '洛璃']);
  });
});

describe('sameValue', () => {
  it('列表按内容比', () => {
    expect(sameValue(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameValue(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameValue(['a'], 'a')).toBe(false);
    expect(sameValue(undefined, '')).toBe(false);
  });
});
