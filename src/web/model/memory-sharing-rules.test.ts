import { describe, expect, it } from 'vitest';
import { sharingChanged } from './memory-sharing-rules';

describe('确认框开着时要不要关', () => {
  const asked = {
    joined: {
      at: '2026-01-01T00:00:00.000Z',
      places: [],
      undo: { id: 2, until: '2026-01-31T00:00:00.000Z' },
    },
    owner: { userId: '6161', joined: true },
  };

  it('撤销了、又合并了、换了所有者、私聊不在其中了、不能合并了都要关', () => {
    const { joined, owner } = asked;
    for (const after of [
      { owner },
      { joined: { ...joined, at: '2026-01-02T00:00:00.000Z' }, owner },
      { joined: { ...joined, undo: { ...joined.undo, id: 1 } }, owner },
      { joined, owner: { ...owner, userId: '7171' } },
      { joined, owner: { ...owner, joined: false } },
      { ...asked, blocked: 'memory-off' as const },
    ]) {
      expect(sharingChanged(asked, after)).toBe(true);
    }
  });
});
