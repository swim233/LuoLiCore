import { describe, expect, it } from 'vitest';
import type { ToolContext, Trigger } from '../../core/index.js';
import { inTelegramScope, ownerRequestTexts, refuseUnlessOwner } from './owner-request.js';

// 是不是 owner 在群里自己写了字要求的（ADR-0048）。真的收消息的那一条链见 src/server/telegram-members.test.ts

const group = { platform: 'telegram', platformConversationId: '-1001234567890' };
const from = (id: string | undefined, forwarded?: true): Trigger => ({
  author: { name: '甲', ...(id === undefined ? {} : { id }) },
  messageId: 'm1',
  ...(forwarded ? { forwarded } : {}),
});
const owner = from('11');
const ownChat = { platform: 'telegram', platformConversationId: '11' };

/** 都合格的一次要求，改掉给了的几项 */
function refusal({
  place = group,
  setting = '11',
  scope = 'groups',
  ...context
}: Partial<Pick<ToolContext, 'purpose' | 'triggers' | 'eventTriggered'>> & {
  place?: Parameters<typeof inTelegramScope>[0] | null;
  setting?: string | null;
  scope?: Parameters<typeof inTelegramScope>[1];
} = {}) {
  return refuseUnlessOwner({
    owner: setting ?? undefined,
    place: place ?? undefined,
    scope,
    context: { purpose: 'reply', triggers: [owner], ...context },
  });
}

describe('refuseUnlessOwner', () => {
  it('owner 自己写了字的都过：一条、几条，夹着转发的', () => {
    expect(refusal()).toBeUndefined();
    expect(refusal({ triggers: [owner, owner] })).toBeUndefined();
    expect(refusal({ triggers: [from('11', true), owner] })).toBeUndefined();
  });

  it('私聊也能用的操作：群、owner 自己的私聊都过', () => {
    expect(refusal({ scope: 'groups-and-owner' })).toBeUndefined();
    expect(refusal({ scope: 'groups-and-owner', place: ownChat })).toBeUndefined();
  });

  it.each<[string, NonNullable<ReturnType<typeof refusal>>, Parameters<typeof refusal>[0]]>([
    ['没有填写 owner', 'no-owner', { setting: null }],
    ['owner 填成了群的 id', 'no-owner', { setting: '-1001234567890' }],
    ['整理记忆', 'not-owner', { purpose: 'curate' }],
    ['合并往事', 'not-owner', { purpose: 'merge' }],
    ['worker（触发者是派它的那次回复的）', 'not-owner', { purpose: 'worker' }],
    ['没有写明是哪种请求', 'not-owner', { purpose: undefined }],
    ['owner 的私聊', 'not-owner', { place: ownChat }],
    [
      '别人的私聊（私聊也能用的操作）',
      'not-owner',
      {
        place: { platform: 'telegram', platformConversationId: '22' },
        scope: 'groups-and-owner',
      },
    ],
    ['网页会话（同上）', 'not-owner', { place: { platform: 'web' }, scope: 'groups-and-owner' }],
    ['网页会话', 'not-owner', { place: { platform: 'web' } }],
    ['不知道是哪个会话', 'not-owner', { place: null }],
    ['只由事件引起', 'not-owner', { triggers: [], eventTriggered: true }],
    ['别人发的', 'not-owner', { triggers: [from('22')] }],
    ['发言人没有 id', 'not-owner', { triggers: [from(undefined)] }],
    ['混着别人的', 'mixed', { triggers: [owner, from('22')] }],
    ['混着事件', 'mixed', { eventTriggered: true }],
    ['全是转发的，还混着别人的', 'mixed', { triggers: [from('11', true), from('22')] }],
    ['全是转发的', 'forwarded', { triggers: [from('11', true), from('11', true)] }],
  ])('%s：%s', (_name, reason, given) => {
    expect(refusal(given)).toBe(reason);
  });

  it('给模型的字', () => {
    expect(ownerRequestTexts).toEqual({
      'no-owner': '尚未在设置中填写 owner，此操作不可用',
      'not-owner': '此操作仅限 owner 要求，未执行',
      mixed: '本次回复并非仅由 owner 的消息触发，未执行；可请 owner 单独再发送一次',
      forwarded: '触发本次回复的消息是转发的，未执行；须由 owner 自行写明要求',
    });
  });
});
