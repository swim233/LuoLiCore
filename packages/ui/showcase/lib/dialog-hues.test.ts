import { describe, expect, it } from 'vitest';
import { PART_HUES } from '../data/part-hues';
import { DIALOG_HUES, dialogHueOf } from './dialog-hues';

describe('对话框窗体光的颜色', () => {
  it('「默认」不给颜色（库用 --ll-dialog-hue），别的给面板里部件的颜色', () => {
    expect(dialogHueOf('default')).toBeUndefined();
    expect(dialogHueOf('sessions')).toBe(PART_HUES.sessions);
    expect(dialogHueOf('settings')).toBe(PART_HUES.settings);
    expect(dialogHueOf('tasks')).toBe(PART_HUES.tasks);
  });
  it('认不出的名字当默认', () => {
    expect(dialogHueOf('nope')).toBeUndefined();
  });
  it('清单里每一种的名字不重复、颜色不重复', () => {
    expect(new Set(DIALOG_HUES.map((h) => h.key)).size).toBe(DIALOG_HUES.length);
    const colors = DIALOG_HUES.map((h) => h.hue).filter((h) => h !== undefined);
    expect(new Set(colors).size).toBe(colors.length);
  });
});
