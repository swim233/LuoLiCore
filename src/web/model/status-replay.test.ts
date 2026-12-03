import { beforeEach, describe, expect, it } from 'vitest';
import type { Hello, ServiceStatus } from '../../server/types';
import { bus } from './bus';
import { applyHello, applyStatus, resetLive } from './live-feed';
import { replayOnly } from './swap-rules';
import { status } from './status';

/* 「此刻」卡片按现场补发的状态变化（刷新、重连、整批换数据）不放切换的动画：补发的和实时的在同一拍里到时，也要分得出来 */
const base = (lastReplyAt?: string): ServiceStatus => ({
  startedAt: '2026-12-01T00:00:00.000Z',
  uptimeSeconds: 10,
  telegram: { enabled: true, connected: true },
  assistant: { name: '洛璃', wakeWords: ['nori'] },
  web: { author: '小明' },
  ...(lastReplyAt ? { lastReply: { conversationId: 'a', at: lastReplyAt } } : {}),
});
const hello = (lastReplyAt?: string): Hello => ({
  ...base(lastReplyAt),
  live: { seq: 0, replies: [] },
});

describe('状态汇总的补发与实时', () => {
  beforeEach(() => resetLive());

  it('连上（hello）时上次回复换了：算补发的，实时的次数不变', () => {
    applyHello(hello('2026-12-01T08:00:00.000Z'));
    const prev = status.fxMark();
    applyHello(hello('2026-12-01T09:00:00.000Z'));
    const next = status.fxMark();
    expect(next.replay).toBeGreaterThan(prev.replay);
    expect(next.live).toBe(prev.live);
    expect(replayOnly(prev, next)).toBe(true);
  });

  it('hello 以外推来的状态（status 事件）里上次回复换了：算实时的', () => {
    applyHello(hello('2026-12-01T08:00:00.000Z'));
    const prev = status.fxMark();
    applyStatus(base('2026-12-01T09:00:00.000Z'));
    const next = status.fxMark();
    expect(next.live).toBeGreaterThan(prev.live);
    expect(replayOnly(prev, next)).toBe(false);
  });

  it('hello 里 Telegram 的连接状态变了：同样算补发的', () => {
    applyHello(hello());
    const prev = status.fxMark();
    applyHello({ ...hello(), telegram: { enabled: true, connected: false } });
    const next = status.fxMark();
    expect(replayOnly(prev, next)).toBe(true);
  });

  it('会话列表整批换了（data:reset）：算补发的', () => {
    const prev = status.fxMark();
    bus.emit('data:reset', {});
    const next = status.fxMark();
    expect(next.replay).toBeGreaterThan(prev.replay);
    expect(next.live).toBe(prev.live);
  });

  it('asReplay 可以嵌套，里面抛错也会恢复；外面的变化照旧算实时的', () => {
    const prev = status.fxMark();
    status.asReplay(() => {
      status.asReplay(() => status.emit());
      status.emit();
      expect(status.replaying).toBe(true);
    });
    expect(status.replaying).toBe(false);
    expect(() =>
      status.asReplay(() => {
        throw new Error('x');
      }),
    ).toThrow('x');
    expect(status.replaying).toBe(false);
    const mid = status.fxMark();
    expect(replayOnly(prev, mid)).toBe(true);
    status.emit();
    const next = status.fxMark();
    expect(replayOnly(mid, next)).toBe(false);
  });
});
