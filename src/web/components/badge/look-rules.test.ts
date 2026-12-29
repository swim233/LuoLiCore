import { describe, expect, it } from 'vitest';
import { desiredOf } from './look-rules';
import type { Snap, State } from '../../model/status';

const snap = (state: State, count = 0): Snap => ({
  state,
  count,
  list: [],
  tgEnabled: true,
  ended: null,
});

describe('徽记想要的样子', () => {
  it('面板连不上核心服务：不管状态汇总停在什么状态，一律画成云遮月', () => {
    for (const s of ['idle', 'replying', 'error'] as const)
      expect(desiredOf(snap(s, 3), true)).toMatchObject({ main: 'idle', comps: 0, offline: true });
  });
});
