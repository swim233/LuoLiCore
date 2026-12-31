import { createStore } from '@luoli/ui/store';
import { expect, it, vi } from 'vitest';
import { morphStore } from '../../shell/morph';
import { nowState, pickNowConv } from './nowState';

/* 真的 shell/morph.ts 要有页面才能加载 */
vi.mock('../../shell/morph', () => ({ morphStore: createStore({ busy: false, rev: 0 }) }));

it('整页还在动时点的会话，停稳了才换，只换成最后点的那个', () => {
  pickNowConv('a');
  morphStore.set({ busy: true });
  pickNowConv('b');
  pickNowConv('c');
  expect(nowState.get()).toEqual({ cur: 'a', card: 'a', next: 'c' });
  morphStore.set({ busy: false });
  expect(nowState.get()).toEqual({ cur: 'c', card: 'c', next: null });
});
