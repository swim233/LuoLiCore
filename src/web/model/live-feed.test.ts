import { beforeEach, describe, expect, it } from 'vitest';
import type { LiveEvent, LiveReply } from '../../server/types';
import { applyHello, applyLive, resetLive } from './live-feed';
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

describe('换模型来源的几行', () => {
  const later = (sec: number) => `2026-12-05T10:00:0${sec}.000Z`;
  /* 一行行地写成：换来源那一句、「重试」，别的是它的种类 */
  const rows = () =>
    nowModel
      .get('a')!
      .lines.map((l) => (l.text?.startsWith('换到') ? l.text : l.retry ? '重试' : l.kind));
  const restore = (reply: Partial<LiveReply>) =>
    applyHello({
      startedAt: at,
      uptimeSeconds: 1,
      telegram: { enabled: false, connected: false },
      assistant: { name: '洛璃', wakeWords: [] },
      web: { author: '星河' },
      live: {
        seq: 0,
        replies: [
          {
            conversationId: 'a',
            replyId: 'r1',
            state: 'thinking',
            startedAt: at,
            again: false,
            parts: [
              { type: 'reasoning', step: 1, text: '想', startedAt: at, endedAt: at },
              { type: 'text', step: 2, text: '好' },
            ],
            ...reply,
          },
        ],
      },
    });
  const retry = (sec: number) =>
    ({ phase: 'request', attempt: 2, maxRetries: 2, at: later(sec) }) as const;

  beforeEach(() => {
    resetLive();
    nowModel.reset();
    seq = 0;
  });

  it('按现场重建时插在各自的位置，最近一次重试比某次换来源早的画在它上面', () => {
    const switches = [
      { text: '换到乙', at: later(1), part: 0 },
      { text: '换到丙', at: later(3), part: 1 },
    ];
    restore({ switches, retry: retry(2) });
    expect(rows()).toEqual(['换到乙', 'think', '重试', '换到丙', 'luoli']);
    restore({ switches: [{ text: '换到乙', at: later(1), part: 2 }], retry: retry(2) });
    expect(rows()).toEqual(['think', 'luoli', '换到乙', '重试']);
    // 同一毫秒的算在换来源之前
    restore({ switches: [{ text: '换到乙', at: later(1), part: 0 }], retry: retry(1) });
    expect(rows()).toEqual(['重试', '换到乙', 'think', 'luoli']);
  });

  it('说到一半换的：半截由后面的 reset 收回，换来源那一行留着', () => {
    ev({ type: 'start' });
    ev({ type: 'text-delta', part: 0, step: 1, text: '半截' });
    ev({ type: 'switch', switch: { text: '换到乙', at: later(1), part: 1 } });
    ev({ type: 'reset', step: 1, keep: 0 });
    ev({ type: 'text-delta', part: 0, step: 1, text: '重新说' });
    expect(rows()).toEqual(['换到乙', 'luoli']);
  });
});
