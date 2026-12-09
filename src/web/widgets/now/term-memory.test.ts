import { describe, expect, it } from 'vitest';
import { memoryToKeep } from './term-memory';

describe('终端记下的位置', () => {
  const anchor = { id: 'l-3', off: 12 };
  it('往上翻着时记：视野里的第一行和最后一行是哪行', () => {
    expect(memoryToKeep(false, anchor, 'l-9')).toEqual({ anchor, lastId: 'l-9' });
  });
  it('贴底的不记，回来就是从底部开始', () => {
    expect(memoryToKeep(true, anchor, 'l-9')).toBeNull();
  });
  it('往上翻着但还没有视野里的第一行（行还没量过）时不记', () => {
    expect(memoryToKeep(false, null, 'l-9')).toBeNull();
  });
});
