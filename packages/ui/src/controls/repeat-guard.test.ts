import { describe, expect, it } from 'vitest';
import { createRepeatGuard } from './repeat-guard';

/* 没有 DOM：只看元素的 tagName、isContentEditable，用假的；真的按住在浏览器里验 */
const el = (tagName: string, isContentEditable = false) =>
  ({ tagName, isContentEditable }) as unknown as EventTarget;
const press = (target: EventTarget, repeat = false, key = 'Enter', isComposing = false) => ({
  key,
  repeat,
  isComposing,
  target,
  defaultPrevented: false,
});

describe('按住回车只算一次', () => {
  it('钮、单行输入框：第一下算，重复的都不算；松开再按又算', () => {
    for (const at of [el('BUTTON'), el('INPUT'), el('DIV')]) {
      const counts = createRepeatGuard();
      expect([counts(press(at)), counts(press(at, true)), counts(press(at, true))]).toEqual([
        true,
        false,
        false,
      ]);
      expect(counts(press(at))).toBe(true);
    }
  });

  it('按着的时候焦点换了地方：不算，换到多行的框里也不算', () => {
    const counts = createRepeatGuard();
    counts(press(el('BUTTON')));
    expect(counts(press(el('BUTTON'), true))).toBe(false);
    expect(counts(press(el('TEXTAREA'), true))).toBe(false);
  });

  it('在多行的框里按住：连续换行', () => {
    for (const at of [el('TEXTAREA'), el('DIV', true)]) {
      const counts = createRepeatGuard();
      counts(press(at));
      expect(counts(press(at, true))).toBe(true);
    }
  });

  it('回车就发送的多行框：第一下的默认动作被用掉了，重复的不算', () => {
    const counts = createRepeatGuard();
    const at = el('TEXTAREA');
    const first = press(at);
    counts(first);
    first.defaultPrevented = true;
    expect(counts(press(at, true))).toBe(false);
  });

  it('别的键、组词中的回车不管', () => {
    const counts = createRepeatGuard();
    const at = el('INPUT');
    for (const key of ['Backspace', 'ArrowUp', ' '])
      expect(counts(press(at, true, key))).toBe(true);
    expect(counts(press(at, true, 'Enter', true))).toBe(true);
  });
});
