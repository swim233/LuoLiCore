import { describe, expect, it } from 'vitest';
import { isDedicated } from './tiers';

describe('isDedicated：专用值不算档位、不并', () => {
  it('窗口的圆角、光面的圆角、气泡的各个值、统计数字的两个大字号都是专用值', () => {
    for (const n of [
      '--ll-radius-window',
      '--ll-radius-lit',
      '--ll-bubble-radius',
      '--ll-bubble-radius-tail',
      '--ll-text-figure',
      '--ll-text-figure-lg',
    ])
      expect(isDedicated(n)).toBe(true);
  });
  it('圆角的各档和别的变量不是专用值', () => {
    for (const n of [
      '--ll-radius-xs',
      '--ll-radius-sm',
      '--ll-radius-md',
      '--ll-radius-lg',
      '--ll-radius-xl',
      '--ll-radius-full',
      '--ll-text-md',
      '--ll-space-4',
      '--ll-lit-hue',
    ])
      expect(isDedicated(n)).toBe(false);
  });
});
