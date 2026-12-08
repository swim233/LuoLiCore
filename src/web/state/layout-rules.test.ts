import { describe, expect, it } from 'vitest';
import { parseLayout } from './layout-rules';
import type { Layout } from './layout-rules';

const DEFAULT: Layout = {
  order: ['sessions', 'chat', 'settings', 'today', 'tasks'],
  size: {},
  hidden: {},
  mini: {},
  extra: [],
};

describe('读存着的布局', () => {
  it('存着的布局里有「此刻」的（排序、隐藏、缩略、大小、额外），读的时候忽略掉，别的照旧', () => {
    const L = parseLayout(
      {
        order: ['now', 'chat', 'sessions', 'settings', 'today', 'tasks'],
        size: { now: '2x2', chat: '2x1' },
        hidden: { now: true, today: true },
        mini: { now: true, tasks: true },
        extra: ['now', 'today'],
      },
      DEFAULT,
      [],
      [],
    );
    expect(L.order).toEqual(['chat', 'sessions', 'settings', 'today', 'tasks']);
    expect(L.size).toEqual({ chat: '2x1' });
    expect(L.hidden).toEqual({ today: true });
    expect(L.mini).toEqual({ tasks: true });
    expect(L.extra).toEqual(['today']);
  });
  it('只有「此刻」被忽略：用户把别的部件收进收纳盒、缩成胶囊的状态都留着', () => {
    const L = parseLayout(
      { order: ['sessions', 'chat'], hidden: { chat: true }, mini: { sessions: true } },
      DEFAULT,
      [],
      [],
    );
    expect(L.hidden).toEqual({ chat: true });
    expect(L.mini).toEqual({ sessions: true });
  });
  it('存着的布局缺了默认部件时补在最后；后来新增的部件（late）没加过的加一次', () => {
    const L = parseLayout({ order: ['sessions'] }, DEFAULT, ['tasks'], ['tasks']);
    expect(L.order).toEqual(['sessions', 'chat', 'settings', 'today', 'tasks']);
    const again = parseLayout({ order: ['sessions'] }, DEFAULT, ['tasks'], []);
    expect(again.order).not.toContain('tasks');
  });
  it('没有存过、或者格式不对：用默认的', () => {
    expect(parseLayout(null, DEFAULT, [], [])).toBe(DEFAULT);
    expect(parseLayout({ order: 'x' }, DEFAULT, [], [])).toBe(DEFAULT);
  });
  it('字段不是对象、不是数组时不报错', () => {
    const L = parseLayout(
      { order: ['chat'], size: 5, hidden: null, mini: 'x', extra: {} },
      DEFAULT,
      [],
      [],
    );
    expect(L.size).toEqual({});
    expect(L.hidden).toEqual({});
    expect(L.mini).toEqual({});
    expect(L.extra).toEqual([]);
  });
});
