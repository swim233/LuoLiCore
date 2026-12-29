import { describe, expect, it } from 'vitest';
import { hlTokens } from './Hl';

const mentions = { name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' };
const text = '第 3 张拍于 10:30，“阳台”，@nori 和洛璃看看，原图在 https://example.com/cat.jpg。';

describe('正文高亮的分段', () => {
  it('plain：只剩网址，别的都当普通文字，相邻的普通文字并成一段，合起来仍是原文', () => {
    const toks = hlTokens(text, true, mentions, true);
    expect(toks.filter((t) => t.c).map((t) => [t.t, t.c])).toEqual([
      ['https://example.com/cat.jpg', 'll-hi-url'],
    ]);
    expect(toks.map((t) => t.t).join('')).toBe(text);
    for (let i = 1; i < toks.length; i++) expect(toks[i - 1]!.c || toks[i]!.c).not.toBe('');
  });
});
