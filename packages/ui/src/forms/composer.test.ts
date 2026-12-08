import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Composer, MiniInput } from './index';

/* 输入区只是拼结构和属性：服务端渲染看对不对。长高、聚焦的一圈、禁用时不能打字在展示页的真实浏览器里验 */
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('Composer：输入区', () => {
  it('只有框时没有附件那一块和下面一行', () => {
    const out = html(h(Composer, { placeholder: '和洛璃说点什么…', 'aria-label': '输入' }));
    expect(out).toContain('class="ll-composer"');
    expect(out).toContain('<textarea');
    expect(out).toContain('rows="1"');
    expect(out).toContain('placeholder="和洛璃说点什么…"');
    expect(out).not.toContain('ll-composer-atts');
    expect(out).not.toContain('ll-composer-foot');
    expect(out).not.toContain('data-disabled');
  });
  it('框、附件、下面一行（左提示右钮）按这个顺序', () => {
    const out = html(
      h(Composer, {
        hint: 'Enter 发送',
        action: h('button', null, '发送'),
        attachments: h('i', { className: 'att' }),
      }),
    );
    const order = [
      'll-composer-el',
      'll-composer-atts',
      'll-composer-foot',
      'll-composer-hint',
      '<button',
    ].map((c) => out.indexOf(c));
    expect(order.every((n) => n >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it('disabled 时框是禁用的，外层写 data-disabled；其余属性给框，className 给外层', () => {
    const out = html(
      h(Composer, {
        disabled: true,
        className: 'mine',
        name: 'msg',
        value: '',
        onChange: () => {},
      }),
    );
    expect(out).toContain('class="ll-composer mine"');
    expect(out).toContain('data-disabled=""');
    expect(out).toMatch(/<textarea[^>]*disabled=""/);
    expect(out).toMatch(/<textarea[^>]*name="msg"/);
  });
});

describe('MiniInput：紧凑的一行', () => {
  it('一句字加右边的钮；没有钮时只有字', () => {
    expect(html(h(MiniInput, null, '和洛璃说点什么…'))).toBe(
      '<div class="ll-mini-input"><span class="ll-mini-input-text">和洛璃说点什么…</span></div>',
    );
    expect(html(h(MiniInput, { action: h('button', null, '发送') }, '字'))).toContain(
      '</span><button>发送</button></div>',
    );
  });
});
