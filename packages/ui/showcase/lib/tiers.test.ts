import { describe, expect, it } from 'vitest';
import { isDedicated } from './tiers';

describe('isDedicated：专用值不算档位、不并', () => {
  it('气泡的各个值、统计数字的两个大字号都是专用值', () => {
    for (const n of ['--ll-bubble-radius', '--ll-text-figure-sm', '--ll-text-figure'])
      expect(isDedicated(n)).toBe(true);
  });
});
