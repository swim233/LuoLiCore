import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ACCENT_SCOPE, AccentProvider, accentAttrs, accentStyle, useAccentAttrs } from './accent';
import { Badge, Dot, Spinner, Tag } from './controls';

/* 换强调色：写在元素上的是 --ll-accent 和 --ll-state 两个变量加一个类名，浮层从上下文取打开它的地方的颜色（服务端渲染看属性）；
   由强调色算出来的变量怎么重算是 CSS 的事，QA 在展示页的「变量」页用真实浏览器验收 */
describe('换强调色', () => {
  it('变量里写强调色和状态色，没给状态色时状态色同强调色', () => {
    expect(accentStyle({ accent: '#f29fd0', state: '#d69afd' })).toEqual({
      '--ll-accent': '#f29fd0',
      '--ll-state': '#d69afd',
    });
    expect(accentStyle({ accent: '#f29fd0' })).toEqual({
      '--ll-accent': '#f29fd0',
      '--ll-state': '#f29fd0',
    });
  });

  it('要加的类名和变量：给了颜色才有，null 是空的', () => {
    expect(accentAttrs(null)).toEqual({});
    expect(accentAttrs({ accent: '#6fb6ff' })).toEqual({
      className: ACCENT_SCOPE,
      style: { '--ll-accent': '#6fb6ff', '--ll-state': '#6fb6ff' },
    });
  });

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

  it('嵌套的窗口用里面一层的颜色', () => {
    function Probe() {
      const a = useAccentAttrs();
      return h('i', { style: a.style });
    }
    const out = renderToStaticMarkup(
      h(AccentProvider, {
        value: { accent: '#111111' },
        children: h(AccentProvider, { value: { accent: '#222222' }, children: h(Probe) }),
      }),
    );
    expect(out).toContain('--ll-accent:#222222');
    expect(out).not.toContain('#111111');
  });

  it('Tag、Dot、Spinner 有状态色：色调写成 data-tone="state"', () => {
    expect(renderToStaticMarkup(h(Tag, { tone: 'state' }, '未保存'))).toContain(
      'data-tone="state"',
    );
    expect(renderToStaticMarkup(h(Dot, { tone: 'state' }))).toContain('data-tone="state"');
    expect(renderToStaticMarkup(h(Spinner, { tone: 'state' }))).toContain('data-tone="state"');
    expect(renderToStaticMarkup(h(Badge, { tone: 'state' }, '2'))).toContain('data-tone="state"');
  });
});
