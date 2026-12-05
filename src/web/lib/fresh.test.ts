import { describe, expect, it } from 'vitest';
import { FRESH_MS, isFresh, openFresh } from './fresh';

/* 新来的气泡「刚出现」：第一次见到起一小会儿内重渲染多少次都算，过了才不算；打开时已有的、取回的更早的不算 */
describe('刚出现的记账', () => {
  it('打开时已有的条目不是新的', () => {
    const s = openFresh('c:1', ['a', 'b'], 1);
    expect(isFresh(s, 'a', true, 0)).toBe(false);
    expect(isFresh(s, 'b', true, 0)).toBe(false);
  });

  it('打开以后第一次见到的是新的；动画放完之前重渲染多少次都还是新的（以前第二次就不是了）', () => {
    const s = openFresh('c:1', ['a'], 1);
    expect(isFresh(s, 'x', true, 1000)).toBe(true);
    expect(isFresh(s, 'x', true, 1040)).toBe(true);
    expect(isFresh(s, 'x', true, 1000 + FRESH_MS - 1)).toBe(true);
  });

  it('过了时限不再算；之后也不会又变成新的', () => {
    const s = openFresh('c:1', [], 1);
    expect(isFresh(s, 'x', true, 0)).toBe(true);
    expect(isFresh(s, 'x', true, FRESH_MS)).toBe(false);
    expect(isFresh(s, 'x', true, FRESH_MS + 5000)).toBe(false);
  });

  it('各条目各算各的时间', () => {
    const s = openFresh('c:1', [], 1);
    expect(isFresh(s, 'x', true, 0)).toBe(true);
    expect(isFresh(s, 'y', true, 400)).toBe(true);
    expect(isFresh(s, 'x', true, 700)).toBe(false);
    expect(isFresh(s, 'y', true, 700)).toBe(true);
  });

  it('比打开时最早一条还早的（往上翻取回的更早的消息）不是新的，以后也不是', () => {
    const s = openFresh('c:1', ['a'], 10);
    expect(isFresh(s, 'older', false, 0)).toBe(false);
    expect(isFresh(s, 'older', true, 10)).toBe(false);
  });

  it('重新打开（换了会话或批次）是一份新的账：之前新的现在都不是新的了', () => {
    const first = openFresh('c:1', [], 1);
    expect(isFresh(first, 'x', true, 0)).toBe(true);
    const again = openFresh('c:2', ['x'], 1);
    expect(isFresh(again, 'x', true, 10)).toBe(false);
  });
});
