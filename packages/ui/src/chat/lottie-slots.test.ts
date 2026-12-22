import { describe, expect, it } from 'vitest';
import { createSlots } from './lottie-slots';
import type { Slot } from './lottie-slots';

function setup(max: number) {
  const log = { evicted: [] as string[], freed: 0 };
  const take = createSlots(max, () => log.freed++);
  const ask = (name: string): Slot | null => take(() => log.evicted.push(name));
  return { log, ask };
}

describe('createSlots', () => {
  it('没满就给', () => {
    const { ask, log } = setup(2);
    expect(ask('a')).not.toBeNull();
    expect(ask('b')).not.toBeNull();
    expect(log.evicted).toEqual([]);
  });
  it('满了先收回看不见最久的', () => {
    const { ask, log } = setup(3);
    const a = ask('a')!;
    const b = ask('b')!;
    ask('c');
    b.seen(false);
    a.seen(false);
    b.seen(false);
    expect(ask('d')).not.toBeNull();
    expect(ask('e')).not.toBeNull();
    expect(log.evicted).toEqual(['b', 'a']);
  });
  it('回到视野的不再收回', () => {
    const { ask, log } = setup(2);
    const a = ask('a')!;
    const b = ask('b')!;
    a.seen(false);
    b.seen(false);
    a.seen(true);
    ask('c');
    expect(log.evicted).toEqual(['b']);
  });
  it('都看得见时不给，有空位了告一声', () => {
    const { ask, log } = setup(2);
    const a = ask('a')!;
    const b = ask('b')!;
    expect(ask('c')).toBeNull();
    expect(log).toEqual({ evicted: [], freed: 0 });
    a.free();
    a.free();
    expect(log.freed).toBe(1);
    ask('c');
    expect(ask('d')).toBeNull();
    b.seen(false);
    expect(log.freed).toBe(2);
    expect(ask('d')).not.toBeNull();
    expect(log.evicted).toEqual(['b']);
  });
  it('没人等时让出不用告', () => {
    const { ask, log } = setup(2);
    ask('a')!.free();
    expect(log.freed).toBe(0);
  });
});
