import { describe, expect, it } from 'vitest';
import { convCounts, resolveConv, resolveTask, sectionsOf } from './tasks-rules';
import type { TaskLike } from './tasks-rules';

const t = (id: number, conv: string, monitor = false): TaskLike => ({
  id,
  conversation: { id: conv },
  ...(monitor ? { monitor: {} } : {}),
});

describe('sectionsOf：主栏的三节', () => {
  const active = [t(1, 'a'), t(2, 'b', true), t(3, 'a', true), t(4, 'b'), t(5, 'a')];
  const ended = [t(9, 'a'), t(8, 'b'), t(7, 'a', true)];
  it('定时和监听分开，各自保持传进来的先后', () => {
    const s = sectionsOf(active, ended, null);
    expect(s.timed.map((x) => x.id)).toEqual([1, 4, 5]);
    expect(s.monitors.map((x) => x.id)).toEqual([2, 3]);
    expect(s.ended.map((x) => x.id)).toEqual([9, 8, 7]);
  });
  it('筛了会话，三节都只留这个会话的', () => {
    const s = sectionsOf(active, ended, 'a');
    expect(s.timed.map((x) => x.id)).toEqual([1, 5]);
    expect(s.monitors.map((x) => x.id)).toEqual([3]);
    expect(s.ended.map((x) => x.id)).toEqual([9, 7]);
  });
  it('没有这个会话的任务：三节都是空的', () => {
    const s = sectionsOf(active, ended, 'zzz');
    expect([s.timed.length, s.monitors.length, s.ended.length]).toEqual([0, 0, 0]);
  });
  it('每一项加起来等于进行中的数、结束的数（不筛时不丢不重）', () => {
    const s = sectionsOf(active, ended, null);
    expect(s.timed.length + s.monitors.length).toBe(active.length);
    expect(s.ended.length).toBe(ended.length);
  });
});

describe('convCounts：左栏的会话', () => {
  it('只列有进行中任务的会话，带个数，先后照会话列表', () => {
    const rows = convCounts([t(1, 'b'), t(2, 'a'), t(3, 'b'), t(4, 'c')], ['c', 'a', 'x', 'b']);
    expect(rows).toEqual([
      { id: 'c', count: 1 },
      { id: 'a', count: 1 },
      { id: 'b', count: 2 },
    ]);
  });
  it('会话列表里找不到的排在最后，照任务出现的先后', () => {
    const rows = convCounts([t(1, 'q'), t(2, 'a'), t(3, 'p'), t(4, 'q')], ['a']);
    expect(rows.map((r) => r.id)).toEqual(['a', 'q', 'p']);
    expect(rows.find((r) => r.id === 'q')!.count).toBe(2);
  });
  it('各会话的个数加起来等于进行中的任务数；没有任务是空的', () => {
    const active = [t(1, 'a'), t(2, 'b'), t(3, 'a')];
    expect(convCounts(active, ['a', 'b']).reduce((n, r) => n + r.count, 0)).toBe(3);
    expect(convCounts([], ['a'])).toEqual([]);
  });
});

describe('resolveConv、resolveTask：选中的还在不在', () => {
  it('选中的会话不在左栏的列表里（任务都结束了）：回到全部', () => {
    const rows = [{ id: 'a', count: 2 }];
    expect(resolveConv('a', rows)).toBe('a');
    expect(resolveConv('b', rows)).toBeNull();
    expect(resolveConv(null, rows)).toBeNull();
  });
  it('选中的任务不在了（超出 30 天、数据整批换了）：没有选中', () => {
    const list = [{ id: 1 }, { id: 2 }];
    expect(resolveTask(2, list)).toEqual({ id: 2 });
    expect(resolveTask(3, list)).toBeNull();
    expect(resolveTask(null, list)).toBeNull();
  });
});
