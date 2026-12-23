import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, LiveEvent } from '../../server/types';
import { partsOfChat } from './bubble';
import { bus } from './bus';
import { applyLive, resetLive } from './live-feed';
import { failureOfReq, failureOfRow, replyInfo } from './replyInfo';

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
function completed(conv: string, replyId: string) {
  applyLive({
    seq: ++seq,
    type: 'end',
    conversationId: conv,
    replyId,
    outcome: 'completed',
    startedAt: at,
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

  it('事件里没带（或只有空白）：不记，面板不自己拼', () => {
    start('a', 'r1');
    failed('a', 'r1');
    expect(replyInfo.failureOfRow('a', 'r1')).toBeUndefined();
    start('a', 'r2');
    failed('a', 'r2', '   ');
    expect(replyInfo.failureOfRow('a', 'r2')).toBeUndefined();
  });

  it('这个会话又开始了一次回复：清掉；别的会话开始不影响', () => {
    start('a', 'r1');
    failed('a', 'r1', '请求失败（429）');
    start('b', 'r9');
    expect(replyInfo.failureOfRow('a', 'r1')).toBe('请求失败（429）');
    start('a', 'r2');
    expect(replyInfo.failureOfRow('a', 'r1')).toBeUndefined();
  });

  it('只记最近一次：后一次出错换掉前一次；后一次没带原因就清掉前一次的', () => {
    start('a', 'r1');
    failed('a', 'r1', '请求失败（429）');
    start('a', 'r2');
    failed('a', 'r2', '请求失败（500）');
    expect(replyInfo.failureOfRow('a', 'r1')).toBeUndefined();
    expect(replyInfo.failureOfRow('a', 'r2')).toBe('请求失败（500）');
    start('a', 'r3');
    failed('a', 'r3');
    expect(replyInfo.failureOfRow('a', 'r2')).toBeUndefined();
  });

  it('正常完成、被中止不记；没有 start 事件的回复出错也记得下来（回复 id 没带时只有请求认得）', () => {
    start('a', 'r1');
    completed('a', 'r1');
    expect(replyInfo.failureOfRow('a', 'r1')).toBeUndefined();
    failed('c', undefined, '请求失败（400）');
    expect(replyInfo.failureOfRow('c', 'x')).toBeUndefined();
    expect(replyInfo.failureOfReq('c', undefined)).toBe('请求失败（400）');
  });

  it('推给面板：出错时发 reply:info，对话里的气泡据此重画', async () => {
    const { bus } = await import('./bus');
    let n = 0;
    const off = bus.on('reply:info', () => void n++);
    start('a', 'r1');
    const before = n;
    failed('a', 'r1', '请求失败（429）');
    off();
    expect(n).toBeGreaterThan(before);
  });
});

describe('对得上哪条回复的规则', () => {
  const f = { replyId: 'r1', text: '请求失败（429）' };
  it('历史里的消息：回复 id 都知道，要一样；记下的没有回复 id 时不给', () => {
    expect(failureOfRow(f, 'r1')).toBe('请求失败（429）');
    expect(failureOfRow(f, 'r2')).toBeUndefined();
    expect(failureOfRow({ replyId: '', text: '原因' }, 'r1')).toBeUndefined();
    expect(failureOfRow(undefined, 'r1')).toBeUndefined();
  });
  it('这个标签页发的请求：两边都知道要一样，有一边不知道就算对得上', () => {
    expect(failureOfReq(f, 'r1')).toBe('请求失败（429）');
    expect(failureOfReq(f, 'r2')).toBeUndefined();
    expect(failureOfReq(f, undefined)).toBe('请求失败（429）');
    expect(failureOfReq({ replyId: '', text: '原因' }, 'r2')).toBe('原因');
    expect(failureOfReq(undefined, 'r1')).toBeUndefined();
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
      label: '烟花 · 未执行（已达 3 次上限）',
      skipped: true,
    });
  });
});
