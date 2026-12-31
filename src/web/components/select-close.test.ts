import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/* 没有浏览器，版面是假的：钮在 (300, 200)，120 × 34；浮层 200 × 100；别的都是整个窗口，1000 × 800 */
const boxOf = (el: Element) =>
  el.classList.contains('ll-select')
    ? { x: 300, y: 200, width: 120, height: 34 }
    : {
        x: 0,
        y: 0,
        ...(el.closest('.ll-menu-pos')
          ? { width: 200, height: 100 }
          : { width: 1000, height: 800 }),
      };

beforeEach(() => {
  const { window, document } = parseHTML(
    '<!doctype html><html><body><div id="at"></div></body></html>',
  );
  const proto = window.HTMLElement.prototype;
  for (const k of ['offset', 'client', 'scroll']) {
    for (const s of ['Width', 'Height'] as const)
      Object.defineProperty(proto, k + s, {
        configurable: true,
        get(this: Element) {
          return boxOf(this)[s === 'Width' ? 'width' : 'height'];
        },
      });
    for (const s of ['Left', 'Top'])
      Object.defineProperty(proto, k + s, { configurable: true, writable: true, value: 0 });
  }
  Object.assign(proto, {
    getBoundingClientRect(this: Element) {
      const { x, y, width, height } = boxOf(this);
      return { x, y, width, height, left: x, top: y, right: x + width, bottom: y + height };
    },
    /* 淡出一直没走完，停在收起的途中 */
    getAnimations: () => [{ finished: new Promise(() => {}), playState: 'running', pending: true }],
  });
  class Watch {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const css = {
    getPropertyValue: () => '',
    position: 'static',
    display: 'block',
    overflow: 'visible',
  };
  const fakes = {
    navigator: { userAgent: '', platform: '', maxTouchPoints: 0 },
    getComputedStyle: () => css,
    ResizeObserver: Watch,
    IntersectionObserver: Watch,
    requestAnimationFrame: (f: (t: number) => void) => setTimeout(() => f(performance.now()), 1),
    cancelAnimationFrame: (id: number) => clearTimeout(id),
    innerWidth: 1000,
    innerHeight: 800,
    devicePixelRatio: 1,
    scrollX: 0,
    scrollY: 0,
  };
  for (const [k, v] of Object.entries(fakes)) {
    vi.stubGlobal(k, v);
    Object.defineProperty(window, k, { configurable: true, value: v });
  }
  const { Element, HTMLElement, Node, MutationObserver } = window;
  for (const [k, v] of Object.entries({
    window,
    document,
    Element,
    HTMLElement,
    Node,
    MutationObserver,
  }))
    vi.stubGlobal(k, v);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(() => vi.unstubAllGlobals());

it('下拉收起的途中，浮层还在原处', async () => {
  const { createRoot } = await import('react-dom/client');
  const { Select } = await import('@luoli/ui/forms');
  const root = createRoot(document.getElementById('at')!);
  const show = (open: boolean) =>
    act(async () => {
      root.render(
        createElement(Select, { options: [{ value: 'a', label: '甲' }], value: 'a', open }),
      );
      await new Promise((r) => setTimeout(r, 30));
    });
  const place = () => {
    const { left, top } = document.querySelector<HTMLElement>('.ll-menu-pos')!.style;
    return { left, top };
  };
  await show(false);
  await show(true);
  const open = place();
  expect(open.top).toBe('240px');
  expect(open.left).not.toBe('0px');
  await show(false);
  expect(document.querySelector('.ll-menu')!.hasAttribute('data-ending-style')).toBe(true);
  expect(place()).toEqual(open);
  await act(async () => root.unmount());
});
