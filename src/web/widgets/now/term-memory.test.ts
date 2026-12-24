import { describe, expect, it } from 'vitest';
import { memoryToKeep, usableMemory } from './term-memory';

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
  it('记着的那一行不在终端里了（这个会话重连后换过对象，行都是新的）就不用，从底部开始', () => {
    const memory = { anchor, lastId: 'l-9' };
    expect(usableMemory(memory, [{ id: 'l-3' }, { id: 'l-4' }])).toBe(memory);
    expect(usableMemory(memory, [{ id: 'l-23' }])).toBeUndefined();
    expect(usableMemory(undefined, [{ id: 'l-3' }])).toBeUndefined();
  });
});
