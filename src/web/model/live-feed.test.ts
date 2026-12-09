import { beforeEach, describe, expect, it } from 'vitest';
import type { LiveEvent } from '../../server/types';
import { applyLive, resetLive } from './live-feed';
import { nowModel } from './nowModel';

/* 服务推来的 live 事件里的 step（第几步）带进「此刻」：思考、输出、工具调用的事件各自带着，「此刻」右栏的步数取最大的那一步 */
let seq = 0;
const at = '2026-12-05T10:00:00.000Z';
const ev = (e: Record<string, unknown>) =>
  applyLive({
    seq: ++seq,
    conversationId: 'a',
    replyId: 'r1',
    at,
    state: 'thinking',
    ...e,
  } as LiveEvent);

describe('live 事件里的步数', () => {
  beforeEach(() => {
    resetLive();
    nowModel.reset();
    seq = 0;
  });

  it('思考、工具调用、输出的事件里的 step 都算，取最大的', () => {
    ev({ type: 'start' });
    ev({ type: 'reasoning-start', part: 0, step: 1 });
    ev({ type: 'reasoning-end', part: 0, startedAt: at });
    ev({
      type: 'tool-start',
      part: 1,
      step: 1,
      callId: 'c1',
      name: 'fetch',
      input: '{}',
    });
    ev({ type: 'tool-end', part: 1, callId: 'c1', startedAt: at, ok: true });
    ev({ type: 'text-delta', part: 2, step: 2, text: '好' });
    expect(nowModel.get('a')!.steps).toBe(2);
  });
});
