import { describe, expect, it } from 'vitest';
import { captionQueueOf, createSlot, createSlots } from './slots.js';

describe('登记的口子', () => {
  it('同时只有一方登记：再登记抛错；撤掉以后可以换别的登记，撤掉的只是自己的那一份', () => {
    const slot = createSlot<string>('头像来源');
    expect(slot.current()).toBeUndefined();
    const undo = slot.register('甲');
    expect(slot.current()).toBe('甲');
    expect(() => slot.register('乙')).toThrow('头像来源已登记，不可重复登记');
    expect(slot.current()).toBe('甲');

    undo();
    expect(slot.current()).toBeUndefined();
    slot.register('甲');
    undo();
    expect(slot.current()).toBe('甲');
  });

  it('没有图片描述的队列：当作开关关着，放进去的不管，查不到描述，不用等', async () => {
    const captions = captionQueueOf(createSlots());
    expect(captions.enabled()).toBe(false);
    expect(captions.request([{ url: 'luoli-file:a.png', kind: 'image' }], {} as never)).toBe(0);
    expect(await captions.lookup(['luoli-file:a.png'])).toEqual(new Map());
    expect(await captions.wait(['luoli-file:a.png'])).toBe('settled');
  });

  it('登记了图片描述的队列：等它的结果', async () => {
    const slots = createSlots();
    const captions = captionQueueOf(slots);
    slots.captionQueue.register({
      enabled: () => true,
      request: () => 1,
      lookup: async () => new Map(),
      wait: async () => 'timeout',
    } as never);
    expect(await captions.wait(['luoli-file:a.png'])).toBe('timeout');
  });
});
