import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Term, TermDay, TermResult, TermRow, TermSum, TermTool } from './index';

/* 终端的一行只是拼结构和属性：样子（列宽、抬起的面、光标闪）在展示页的真实浏览器里验 */
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('终端的一行', () => {
  it('四格：时间、名字、记号、正文，按这个顺序；种类写成 data-kind', () => {
    const out = html(h(TermRow, { kind: 'user', time: '14:20', who: '小雨', mark: '›' }, '你好'));
    expect(out).toBe(
      '<div class="ll-trow" data-kind="user"><span class="ll-trow-time">14:20</span><span class="ll-trow-who">小雨</span><span class="ll-trow-mark" aria-hidden="true">›</span><span class="ll-trow-body">你好</span></div>',
    );
  });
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
  it('名字的颜色写在 --ll-term-who 上，自己的 style 保留；出错写 data-tone', () => {
    const out = html(h(TermRow, { kind: 'user', whoColor: '#9fe0c8', style: { margin: 1 } }, 'x'));
    expect(out).toContain('--ll-term-who:#9fe0c8');
    expect(out).toContain('margin:1');
    expect(html(h(TermRow, { kind: 'dim', tone: 'danger' }, '出错：回复中断'))).toContain(
      'data-tone="danger"',
    );
  });
  it('live 才在正文后面放光标，光标是装饰（aria-hidden）', () => {
    expect(html(h(TermRow, { kind: 'luoli' }, '好的'))).not.toContain('ll-term-cursor');
    const out = html(h(TermRow, { kind: 'luoli', live: true }, '好的'));
    expect(out).toContain('好的<i class="ll-term-cursor" aria-hidden="true"></i></span>');
  });
  it('名字一列的宽写在 Term 上；正文里的小件各有类名', () => {
    expect(html(h(Term, { whoWidth: '5em' }))).toBe(
      '<div class="ll-term" style="--ll-term-who-w:5em"></div>',
    );
    expect(html(h(Term))).toBe('<div class="ll-term"></div>');
    expect(html(h(TermTool, null, '抓取网页'))).toBe('<span class="ll-term-tool">抓取网页</span>');
    expect(html(h(TermSum, null, 'cafe.example.com'))).toBe(
      '<span class="ll-term-sum">cafe.example.com</span>',
    );
    expect(html(h(TermResult, null, '✓ 0.6s'))).toBe('<span class="ll-term-result">✓ 0.6s</span>');
    expect(html(h(TermResult, { bad: true }, '× 出错'))).toContain('data-bad=""');
  });
});

describe('终端里换日的分隔', () => {
  const now = new Date(2026, 11, 9, 15, 30);
  it('居中写日期（写法同 formatDay），悬停和 dateTime 是完整的年月日；占位是装饰（aria-hidden）', () => {
    const out = html(h(TermDay, { value: new Date(2026, 11, 6, 16, 48), now }));
    expect(out).toContain('class="ll-term-day"');
    expect(out).toContain('>12-06</time>');
    expect(out).toContain('title="2026-12-06"');
    expect(out).toContain('dateTime="2026-12-06"');
    expect(out).toContain('<span class="ll-term-day-ph" aria-hidden="true">');
  });
  it('今天写「今天」、昨天写「昨天」，不在今年的带年；传进来的「现在」跨过零点它就跟着变', () => {
    const text = (value: Date, at: Date) =>
      />([^<]*)<\/time>/.exec(html(h(TermDay, { value, now: at })))?.[1];
    expect(text(new Date(2026, 11, 9, 8, 0), now)).toBe('今天');
    expect(text(new Date(2026, 11, 8, 8, 0), now)).toBe('昨天');
    expect(text(new Date(2025, 11, 6, 8, 0), now)).toBe('2025-12-06');
    expect(text(new Date(2026, 11, 9, 8, 0), new Date(2026, 11, 10, 0, 0, 1))).toBe('昨天');
  });
  it('时间无效时日期是空的，没有 title 和 dateTime，不抛错；自己的类名和属性保留', () => {
    const out = html(h(TermDay, { value: NaN, className: 'x', 'data-k': 'v' } as never));
    expect(out).toContain('class="ll-term-day x"');
    expect(out).toContain('data-k="v"');
    expect(out).toContain('></time>');
    expect(out).not.toContain('title=');
    expect(out).not.toContain('dateTime');
  });
});
