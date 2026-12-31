import type { KeyboardEvent, MouseEvent } from 'react';
import { describe, expect, it } from 'vitest';
import { closedGuard } from './closed-guard';

/* 没有 DOM：窗体只要 hasAttribute、contains 两样，用假的；真的连按两下在浏览器里验 */
function popup(attrs: string[], inside = true) {
  const at = { hasAttribute: (n: string) => attrs.includes(n), contains: () => inside };
  /** 这一下还会不会传到里面的钮 */
  return (key?: string) => {
    let stopped = false;
    let prevented = false;
    const e = {
      key,
      currentTarget: at,
      target: {},
      stopPropagation: () => (stopped = true),
      preventDefault: () => (prevented = true),
    };
    if (key === undefined) closedGuard.onClickCapture(e as unknown as MouseEvent);
    else closedGuard.onKeyDownCapture(e as unknown as KeyboardEvent);
    expect(stopped).toBe(prevented);
    return !stopped;
  };
}

describe('浮层关了以后不再认里面的钮', () => {
  it('开着时点击、回车、空格都认；关了、还在淡出时都不认；又打开了照常', () => {
    const attrs = ['data-open'];
    const press = popup(attrs);
    expect([press(), press('Enter'), press(' ')]).toEqual([true, true, true]);
    attrs[0] = 'data-closed';
    expect([press(), press('Enter'), press(' ')]).toEqual([false, false, false]);
    attrs[0] = 'data-open';
    expect([press(), press('Enter'), press(' ')]).toEqual([true, true, true]);
  });
  it('关了以后 Esc、Tab 照常', () => {
    const press = popup(['data-closed']);
    expect([press('Escape'), press('Tab')]).toEqual([true, true]);
  });
  it('从里面再开的浮层不受影响', () => {
    const press = popup(['data-closed'], false);
    expect([press(), press('Enter')]).toEqual([true, true]);
  });
});
