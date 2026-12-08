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
  it('连不上 Telegram：云遮月，伴星散掉', () => {
    expect(desiredOf(snap('offline'))).toMatchObject({ main: 'idle', comps: 0, offline: true });
  });
  it('面板连不上核心服务：不管状态汇总停在什么状态，一律画成云遮月', () => {
    for (const s of ['idle', 'replying', 'error'] as const)
      expect(desiredOf(snap(s, 3), true)).toMatchObject({ main: 'idle', comps: 0, offline: true });
  });
  it('连得上时按状态画，几个会话同时回复多出伴星（最多三颗）', () => {
    expect(desiredOf(snap('replying', 3))).toMatchObject({ main: 'replying', comps: 2 });
    expect(desiredOf(snap('replying', 9))).toMatchObject({ main: 'replying', comps: 3 });
    expect(desiredOf(snap('idle'))).toMatchObject({ main: 'idle', offline: false });
  });
});
