import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '../../server/types';
import { bus } from './bus';
import { applyHello, applyLive, resetLive } from './live-feed';
import { nowModel } from './nowModel';
import { bindApi } from './sync';
import type { MsgRow } from './types';

/* 「此刻」里能展开的内容：思考逐段到、工具的参数和结果记在行上，实时来的行默认展开、历史消息的不 */
let seq = 0;
const at = '2026-12-22T10:00:00.000Z';
const ev = (e: Record<string, unknown>) =>
  applyLive({
    seq: ++seq,
    conversationId: 'a',
    replyId: 'r1',
    at,
    state: 'thinking',
    ...e,
  } as LiveEvent);
const lines = () => nowModel.get('a')!.lines;
const output = { text: '结果', chars: 3000, truncated: true };

describe('「此刻」展开的内容', () => {
  beforeEach(() => {
    resetLive();
    seq = 0;
  });

  it('思考一段段接在那一行上，每段发 think 事件', () => {
    const seen: string[] = [];
    const off = nowModel.sub((type, _c, line) => {
      if (type === 'think') seen.push(line!.text!);
    });
    ev({ type: 'start' });
    ev({ type: 'reasoning-start', part: 0, step: 1 });
    ev({ type: 'reasoning-delta', part: 0, text: '先' });
    ev({ type: 'reasoning-delta', part: 0, text: '查' });
    off();
    expect(seen).toEqual(['先', '先查']);
    expect(lines()[0]).toMatchObject({ kind: 'think', done: false, live: true, text: '先查' });
  });

  it('中止时已经想出来的内容留着', () => {
    ev({ type: 'start' });
    ev({ type: 'reasoning-start', part: 0, step: 1 });
    ev({ type: 'reasoning-delta', part: 0, text: '想到一半' });
    bus.emit('reply:abort', { convId: 'a', replyId: 'r1' });
    expect(lines()[0]).toMatchObject({ done: true, aborted: true, text: '想到一半' });
  });

  it('工具行带参数，结束后带结果', () => {
    ev({ type: 'start' });
    ev({ type: 'tool-start', part: 0, step: 1, callId: 'c', name: 'fetch', input: '{"url":"x"}' });
    expect(lines()[0]).toMatchObject({ live: true, input: '{"url":"x"}' });
    ev({ type: 'tool-end', part: 0, callId: 'c', startedAt: at, ok: true, output });
    expect(lines()[0].output).toEqual(output);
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

  it('历史消息变成的行带参数和结果，不算实时的行', async () => {
    const row = {
      seq: 1,
      id: 'm1',
      role: 'assistant',
      createdAt: at,
      message: {
        id: 'm1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-fetch',
            toolCallId: 'c',
            state: 'output-available',
            input: { url: 'x' },
            output: '结果',
          },
        ],
      },
      tools: { c: { chars: 3000, truncated: true } },
      images: {},
    } as unknown as MsgRow;
    bindApi({ messages: async () => ({ messages: [row] }) } as unknown as Parameters<
      typeof bindApi
    >[0]);
    ev({ type: 'start' });
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toMatchObject({ input: { url: 'x' }, output });
    expect(lines()[0].live).toBeUndefined();
  });

  it('对象类的结果，实时的和历史里的是同一段文字；截短了的原样', async () => {
    const value = { items: [{ a: 1 }], next: null };
    const compact = JSON.stringify(value);
    ev({ type: 'start' });
    ev({ type: 'tool-start', part: 0, step: 1, callId: 'c', name: 'search', input: '{}' });
    const full = { text: compact, chars: compact.length, truncated: false };
    ev({ type: 'tool-end', part: 0, callId: 'c', startedAt: at, ok: true, output: full });
    const live = lines()[0].output!.text;
    ev({ type: 'tool-start', part: 1, step: 1, callId: 'd', name: 'search', input: '{}' });
    const cut = { text: '{"items":[', chars: 5000, truncated: true };
    ev({ type: 'tool-end', part: 1, callId: 'd', startedAt: at, ok: true, output: cut });
    expect(lines()[1].output!.text).toBe(cut.text);

    resetLive();
    seq = 0;
    const row = {
      seq: 1,
      id: 'm1',
      role: 'assistant',
      createdAt: at,
      message: {
        id: 'm1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-search',
            toolCallId: 'c',
            state: 'output-available',
            input: {},
            output: value,
          },
        ],
      },
      tools: { c: { chars: compact.length, truncated: false } },
      images: {},
    } as unknown as MsgRow;
    bindApi({ messages: async () => ({ messages: [row] }) } as unknown as Parameters<
      typeof bindApi
    >[0]);
    ev({ type: 'start' });
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0].output!.text).toBe(live);
    expect(live).toContain('\n  "items"');
  });

  it('开合记在行对象上，发 view 事件', () => {
    ev({ type: 'start' });
    ev({ type: 'reasoning-start', part: 0, step: 1 });
    const seen: string[] = [];
    const off = nowModel.sub((type) => seen.push(type));
    nowModel.setView('a', lines()[0], { open: false, all: false });
    off();
    expect(lines()[0].open).toBe(false);
    expect(seen).toEqual(['view']);
  });
});
