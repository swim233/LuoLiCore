import { beforeEach, describe, expect, it } from 'vitest';
import type { ConversationRow } from '../../server/types';
import { convFx } from './conv-fx';
import { db } from './db';
import { replayOnly } from './swap-rules';
import { applyReset, applyResync, applyRow } from './sync';
import type { TodaySummary } from './types';

/* 会话列表的变化：整批换（第一次连上、重连）算按现场补发的，SSE 推来的行是实时的；「会话」卡片据此决定未读数换成会话数放不放动画 */
const row = (id: string, unread: number): ConversationRow => ({
  id,
  platform: 'telegram',
  kind: 'group',
  title: id,
  createdAt: '2026-11-30T10:00:00.000Z',
  lastAt: '2026-11-30T11:00:00.000Z',
  messages: 3,
  segments: 1,
  unread,
  readSeq: 0,
  memories: 0,
});
const today = {} as TodaySummary;

describe('会话列表的补发与实时', () => {
  beforeEach(() => db.reset());

  it('第一次连上整批放进去：算补发的', () => {
    const prev = convFx.mark();
    applyReset([row('a', 2), row('b', 0)], today);
    const next = convFx.mark();
    expect(replayOnly(prev, next)).toBe(true);
  });
  it('重连后整批换成服务现在的（未读变了、会话没了）：算补发的', () => {
    applyReset([row('a', 2), row('b', 1)], today);
    const prev = convFx.mark();
    applyResync([row('a', 0)], today);
    const next = convFx.mark();
    expect(next.replay).toBeGreaterThan(prev.replay);
    expect(next.live).toBe(prev.live);
    expect(replayOnly(prev, next)).toBe(true);
  });
  it('SSE 推来的一行（来了新消息、标了已读）：算实时的', () => {
    applyReset([row('a', 0)], today);
    const prev = convFx.mark();
    applyRow({ ...row('a', 1), lastAt: '2026-11-30T12:00:00.000Z' });
    const next = convFx.mark();
    expect(next.live).toBeGreaterThan(prev.live);
    expect(replayOnly(prev, next)).toBe(false);
  });
  it('新会话来了：算实时的', () => {
    applyReset([row('a', 0)], today);
    const prev = convFx.mark();
    applyRow(row('b', 1));
    expect(replayOnly(prev, convFx.mark())).toBe(false);
  });
  it('补发之后再来实时的：回到算实时的', () => {
    applyReset([row('a', 0)], today);
    applyResync([row('a', 3)], today);
    const prev = convFx.mark();
    applyRow({ ...row('a', 0), lastAt: '2026-11-30T12:00:00.000Z' });
    expect(replayOnly(prev, convFx.mark())).toBe(false);
  });
});
