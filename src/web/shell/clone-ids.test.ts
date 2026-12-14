import { describe, expect, it } from 'vitest';
import { renameRefs, refsOf } from './clone-ids';

describe('复制层里 SVG 的引用', () => {
  const ids = new Set(['a', 'grad-1']);

  it('引用复制层自己的 id 的，改成带后缀的那一份，三种引号的写法都认', () => {
    expect(renameRefs('fill', 'url(#a)', ids)).toBe('url(#a-mf)');
    expect(renameRefs('fill', "url('#a')", ids)).toBe("url('#a-mf')");
    expect(renameRefs('mask', 'url("#grad-1")', ids)).toBe('url("#grad-1-mf")');
    expect(renameRefs('style', 'fill: url(#a); stroke: url(#grad-1)', ids)).toBe(
      'fill: url(#a-mf); stroke: url(#grad-1-mf)',
    );
  });

  it('引用页面上别处的 id（不在复制层里）不动；不是引用的值不动', () => {
    expect(renameRefs('fill', 'url(#elsewhere)', ids)).toBe('url(#elsewhere)');
    expect(renameRefs('class', 'a grad-1', ids)).toBe('a grad-1');
    expect(renameRefs('fill', '#fff', ids)).toBe('#fff');
  });

  it('href 指向复制层里的 id 的也跟着改', () => {
    expect(renameRefs('href', '#a', ids)).toBe('#a-mf');
    expect(renameRefs('xlink:href', '#a', ids)).toBe('#a-mf');
    expect(renameRefs('href', 'https://example.com/#a', ids)).toBe('https://example.com/#a');
  });

  it('认出一个值里引用了哪些 id', () => {
    expect(refsOf('fill', 'url(#a)')).toEqual(['a']);
    expect(refsOf('style', 'fill: url(#a); mask: url("#b")')).toEqual(['a', 'b']);
    expect(refsOf('href', '#c')).toEqual(['c']);
    expect(refsOf('title', '#c')).toEqual([]);
  });
});
