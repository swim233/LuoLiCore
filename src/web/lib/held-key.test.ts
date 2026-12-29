import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusWhileHeld } from './held-key';

/* 焦点换到别的钮上时回车、空格还按着：松开以前的自动重复不按下它 */

let doc: EventTarget;
let win: EventTarget;
let to: HTMLElement;
beforeEach(() => {
  doc = new EventTarget();
  win = new EventTarget();
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  to = Object.assign(new EventTarget(), { focus: vi.fn() }) as unknown as HTMLElement;
});
afterEach(() => vi.unstubAllGlobals());

const send = (at: EventTarget, type: string, key?: string, repeat = false) => {
  const e = Object.assign(new Event(type, { cancelable: true }), { key, repeat });
  at.dispatchEvent(e);
  return e.defaultPrevented;
};
/** 按住时来的一下自动重复被拦了没有 */
const blocked = (key = 'Enter') => send(to, 'keydown', key, true);

describe('按着回车、空格时接手焦点', () => {
  it('松开以前的自动重复拦下，新按的一下照常', () => {
    focusWhileHeld(to);
    expect(to.focus).toHaveBeenCalled();
    expect(blocked()).toBe(true);
    expect(blocked(' ')).toBe(true);
    expect(send(to, 'keydown', 'Enter')).toBe(false);
    expect(send(to, 'keydown', 'ArrowDown', true)).toBe(false);
  });
});
