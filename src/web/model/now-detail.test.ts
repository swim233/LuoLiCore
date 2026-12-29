import { beforeEach, describe, expect, it } from 'vitest';
import { applyHello, resetLive } from './live-feed';
import { nowModel } from './nowModel';

/* 「此刻」里能展开的内容：思考、工具的参数和结果都记在行上 */
const at = '2026-12-22T10:00:00.000Z';
const lines = () => nowModel.get('a')!.lines;
const output = { text: '结果', chars: 3000, truncated: true };

describe('「此刻」展开的内容', () => {
  beforeEach(() => {
    resetLive();
  });

  it('按现场重建进行中的回复：思考的内容、参数、结果都在，算实时的行', () => {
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
              {
                type: 'tool',
                step: 1,
                callId: 'c',
                name: 'fetch',
                input: '{"url":"x"}',
                startedAt: at,
                endedAt: at,
                ok: true,
                output,
              },
              { type: 'reasoning', step: 2, text: '还在想', startedAt: at },
            ],
          },
        ],
      },
    });
    const [tool, think] = lines();
    expect(tool).toMatchObject({ live: true, input: '{"url":"x"}', output });
    expect(think).toMatchObject({ live: true, done: false, text: '还在想' });
  });
});
