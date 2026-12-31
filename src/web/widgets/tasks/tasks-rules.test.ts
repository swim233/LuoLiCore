import { describe, expect, it } from 'vitest';
import { convCounts, resolveConv, sheetOf } from './tasks-rules';

const task = (id: number, conv: string) => ({ id, conversation: { id: conv } });

describe('按会话筛选', () => {
  const counts = convCounts([task(1, 'x'), task(2, 'b'), task(3, 'a'), task(4, 'b')], ['a', 'b']);
  it('只列有进行中任务的会话，先后照会话列表，列表里没有的排最后', () => {
    expect(counts).toEqual([
      { id: 'a', count: 1 },
      { id: 'b', count: 2 },
      { id: 'x', count: 1 },
    ]);
  });
  it('选着的会话没有进行中的任务了，回到全部', () => {
    expect(resolveConv('b', counts)).toBe('b');
    expect(resolveConv('gone', counts)).toBeNull();
    expect(resolveConv(null, counts)).toBeNull();
  });
  it('选着的会话没有任务了，自己回到全部：和手点一样换一份新的，其余的行不算新来的', () => {
    const left = counts.filter((c) => c.id !== 'b');
    const opened = sheetOf(null, resolveConv('b', counts));
    const back = sheetOf(opened, resolveConv('b', left));
    expect(back).toEqual({ conv: null, n: opened.n + 1 });
    expect(sheetOf(opened, null)).toEqual(back);
  });
  it('会话没换，来了、走了任务都还是那一份', () => {
    const opened = sheetOf(null, resolveConv('b', counts));
    const more = convCounts([task(2, 'b'), task(5, 'b'), task(6, 'c')], []);
    expect(sheetOf(opened, resolveConv('b', more))).toBe(opened);
  });
});
