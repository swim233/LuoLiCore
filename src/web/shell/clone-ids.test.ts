import { describe, expect, it } from 'vitest';
import { renameRefs } from './clone-ids';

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
});
