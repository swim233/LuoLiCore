import { describe, expect, it } from 'vitest';
import { loadViewOf } from './link';

describe('loadViewOf：手上有没有数据决定显示什么', () => {
  it('取到过：连上、没连上、重连中都显示手上的', () => {
    for (const phase of ['loading', 'ready', 'down'] as const)
      expect(loadViewOf(phase, true)).toBe('data');
  });
});
