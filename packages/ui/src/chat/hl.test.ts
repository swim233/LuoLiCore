import { describe, expect, it } from 'vitest';
import { hlTokens } from './Hl';

const mentions = { name: '洛璃', wakeWords: ['nori'], username: 'luoli_bot' };
const text = '第 3 张拍于 10:30，“阳台”，@nori 和洛璃看看，原图在 https://example.com/cat.jpg。';

describe('正文高亮的分段', () => {
  it('默认：网址、@提及、引号里的话、提到她、数字各一种', () => {
    const classes = new Set(hlTokens(text, true, mentions).map((t) => t.c));
    expect(classes.has('ll-hi-url')).toBe(true);
    expect(classes.has('ll-hi-q')).toBe(true);
    expect(classes.has('ll-hi-num')).toBe(true);
    expect([...classes].some((c) => c.startsWith('ll-hi-at'))).toBe(true);
    expect(classes.has('ll-hi-hit')).toBe(true);
  });

  it('plain：只剩网址，别的都当普通文字，相邻的普通文字并成一段，合起来仍是原文', () => {
    const toks = hlTokens(text, true, mentions, true);
    expect(toks.filter((t) => t.c).map((t) => [t.t, t.c])).toEqual([
      ['https://example.com/cat.jpg', 'll-hi-url'],
    ]);
    expect(toks.map((t) => t.t).join('')).toBe(text);
    for (let i = 1; i < toks.length; i++) expect(toks[i - 1]!.c || toks[i]!.c).not.toBe('');
  });

  it('plain：没有网址时整段是一个普通文字；空文字没有分段', () => {
    expect(hlTokens('共 12 张，@nori 看看', false, mentions, true)).toEqual([
      { t: '共 12 张，@nori 看看', c: '' },
    ]);
    expect(hlTokens('', false, mentions, true)).toEqual([]);
  });

  it('plain：没写协议的域名也认成网址，和别处一样', () => {
    expect(hlTokens('看 example.com/a 吧', false, null, true).filter((t) => t.c)).toEqual([
      { t: 'example.com/a', c: 'll-hi-url' },
    ]);
  });
  it('plain：引号里的网址也认成网址，引号和邮箱照旧是普通文字；不是 plain 时引号里的网址仍被圈在引号那一段里', () => {
    for (const q of [
      ['「', '」'],
      ['“', '”'],
      ['"', '"'],
      ['‘', '’'],
    ] as const) {
      const quoted = `看${q[0]}https://example.com/a${q[1]}吧`;
      const toks = hlTokens(quoted, false, null, true);
      expect(toks.filter((t) => t.c)).toEqual([{ t: 'https://example.com/a', c: 'll-hi-url' }]);
      expect(toks.map((t) => t.t).join('')).toBe(quoted);
      expect(hlTokens(quoted, false, null).map((t) => t.c)).toContain('ll-hi-q');
      expect(hlTokens(quoted, false, null).filter((t) => t.c === 'll-hi-url')).toEqual([]);
    }
    expect(hlTokens('写给 user@example.com 吧', false, null, true).filter((t) => t.c)).toEqual([]);
  });
});
