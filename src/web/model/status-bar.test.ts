import { describe, expect, it } from 'vitest';
import { barView } from './status-bar';
import type { Snap, State } from './status';

const snap = (state: State, over: Partial<Snap> = {}): Snap => ({
  state,
  count: 0,
  list: [],
  tgEnabled: true,
  ended: null,
  ...over,
});
const NOW = new Date(2026, 11, 9, 15, 30).getTime();
const input = (s: Snap, over: { down?: boolean } = {}) => ({
  snap: s,
  down: false,
  lastReplyAt: 0,
  now: NOW,
  ...over,
});

describe('状态钮的五种样子', () => {
  it('连接中断优先于别的状态', () => {
    for (const s of ['idle', 'offline', 'replying', 'error'] as const) {
      const v = barView(input(snap(s, { count: 1 }), { down: true }));
      expect(v).toMatchObject({ kind: 'down', text: '连接中断', tone: 'red' });
    }
  });
});
