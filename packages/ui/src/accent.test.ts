import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ACCENT_SCOPE, AccentProvider, useAccentAttrs } from './accent';

/* 换强调色：写在元素上的是 --ll-accent 和 --ll-state 两个变量加一个类名，浮层从上下文取打开它的地方的颜色（服务端渲染看属性）；
   由强调色算出来的变量怎么重算是 CSS 的事，在展示页的「变量」页用真实浏览器看 */
describe('换强调色', () => {
  it('浮层从上下文里取颜色：包在 AccentProvider 里有类名和变量，外面的、值是 null 的什么都没有', () => {
    function Probe() {
      const a = useAccentAttrs();
      return h('i', { className: a.className, style: a.style });
    }
    const inside = renderToStaticMarkup(
      h(AccentProvider, { value: { accent: '#f29fd0', state: '#d69afd' }, children: h(Probe) }),
    );
    expect(inside).toContain(`class="${ACCENT_SCOPE}"`);
    expect(inside).toContain('--ll-accent:#f29fd0');
    expect(inside).toContain('--ll-state:#d69afd');
    expect(renderToStaticMarkup(h(Probe))).toBe('<i></i>');
    expect(renderToStaticMarkup(h(AccentProvider, { value: null, children: h(Probe) }))).toBe(
      '<i></i>',
    );
  });
});
