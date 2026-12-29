import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, LiveEvent } from '../../server/types';
import { partsOfChat } from './bubble';
import { bus } from './bus';
import { applyLive, resetLive } from './live-feed';
import { replyInfo } from './replyInfo';

/* 对话里出错的原因：取自服务推来的「回复结束」里带的那一句，按会话记最近一次，这个会话的下一次回复开始就清掉；
   气泡里的原因由它来：历史里的助手消息按回复 id 对，这个标签页发的请求（一开始就失败的没有回复 id）宽一点 */
let seq = 0;
const at = '2026-12-05T10:00:00.000Z';
function start(conv: string, replyId: string) {
  applyLive({
    seq: ++seq,
    type: 'start',
    conversationId: conv,
    replyId,
    at,
    state: 'thinking',
  } as LiveEvent);
}
function failed(conv: string, replyId: string | undefined, error?: string) {
  applyLive({
    seq: ++seq,
    type: 'end',
    conversationId: conv,
    ...(replyId ? { replyId } : {}),
    outcome: 'failed',
    startedAt: at,
    ...(error !== undefined ? { error } : {}),
  } as LiveEvent);
}
const hello = () => {
  resetLive();
  seq = 0;
};

describe('出错的原因：按会话记，对得上回复才给', () => {
  beforeEach(hello);

  it('回复出错、事件里带了一句话：历史里这条助手消息（回复 id 一样）有原因，别的消息、别的会话没有', () => {
    start('a', 'r1');
    failed('a', 'r1', '请求失败（429）');
    expect(replyInfo.failureOfRow('a', 'r1')).toBe('请求失败（429）');
    expect(replyInfo.failureOfRow('a', 'r0')).toBeUndefined();
    expect(replyInfo.failureOfRow('b', 'r1')).toBeUndefined();
  });

  it('这个会话又开始了一次回复：清掉；别的会话开始不影响', () => {
    start('a', 'r1');
    failed('a', 'r1', '请求失败（429）');
    start('b', 'r9');
    expect(replyInfo.failureOfRow('a', 'r1')).toBe('请求失败（429）');
    start('a', 'r2');
    expect(replyInfo.failureOfRow('a', 'r1')).toBeUndefined();
  });
});

describe('没有执行的调用', () => {
  it('正在流的气泡在摘要后面写原因，不画成败', () => {
    hello();
    start('c1', 'r1');
    bus.emit('tool:end', {
      convId: 'c1',
      replyId: 'r1',
      callId: 't1',
      ms: 0,
      ok: true,
      summary: '烟花',
      skipped: { limit: 3 },
    });
    const call = {
      type: 'tool-web_search',
      toolCallId: 't1',
      state: 'output-available',
      input: { query: '烟花' },
      output: '',
    };
    const message = { id: 'r1', role: 'assistant', parts: [call] } as unknown as ChatMessage;
    expect(partsOfChat(message, replyInfo.details('c1'))[0]).toMatchObject({
      label: '烟花 · 未执行（超出 3 次上限）',
      skipped: true,
    });
  });
});
