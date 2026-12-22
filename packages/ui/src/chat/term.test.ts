import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TermDay, TermRow } from './index';

/* 终端的一行只是拼结构和属性：样子（列宽、抬起的面、光标闪）在展示页的真实浏览器里验 */
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('终端的一行', () => {
  it('记号不写时按种类画内联的 SVG（不靠机器上的字体），写了照写', () => {
    const glyph = (kind: 'user' | 'luoli' | 'tool' | 'dim') =>
      /<svg class="ll-trow-glyph" data-glyph="(\w+)"/.exec(html(h(TermRow, { kind }, 'x')))?.[1];
    expect(glyph('user')).toBe('user');
    expect(glyph('luoli')).toBe('luoli');
    expect(glyph('tool')).toBe('tool');
    expect(glyph('dim')).toBe('dim');
    const custom = html(h(TermRow, { kind: 'luoli', mark: '★' }, 'x'));
    expect(custom).toContain('>★<');
    expect(custom).not.toContain('<svg');
    expect(html(h(TermRow, { kind: 'dim', mark: '' }, 'x'))).not.toContain('<svg');
  });
});

describe('终端里换日的分隔', () => {
  it('时间无效时日期是空的，没有 title 和 dateTime，不抛错；自己的类名和属性保留', () => {
    const out = html(h(TermDay, { value: NaN, className: 'x', 'data-k': 'v' } as never));
    expect(out).toContain('class="ll-term-day x"');
    expect(out).toContain('data-k="v"');
    expect(out).toContain('></time>');
    expect(out).not.toContain('title=');
    expect(out).not.toContain('dateTime');
  });
});
