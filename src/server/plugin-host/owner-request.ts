import type { ToolContext } from '../../core/index.js';
import { ownerId, type ConversationPlace } from '../memories/shared.js';

// 管理 Telegram 的操作只听 owner 的（ADR-0048）：这次回复是不是 owner 在群里自己写了字要求的。只看代码认得准的（触发的消息
// 是谁发的、是不是转发的、有没有夹着事件），不看她怎么说。单独一份，不靠插件、不靠前端：不过的，一个请求都还没有向
// Telegram 发

/** 是不是 Telegram 的群（群和超级群的 id 是负的，私聊的是对方的用户 id） */
export function isTelegramGroup(place: ConversationPlace | undefined): boolean {
  return place?.platform === 'telegram' && Number(place.platformConversationId) < 0;
}

/** 拦下的原因：没有填写 owner、不是 owner 要求的、混着别人的或事件、全是转发的 */
export type OwnerRequestRefusal = 'no-owner' | 'not-owner' | 'mixed' | 'forwarded';

/** 各个原因给模型的字（用户审过） */
export const ownerRequestTexts: Record<OwnerRequestRefusal, string> = {
  'no-owner': '尚未在设置中填写 owner，此操作不可用',
  'not-owner': '此操作仅限 owner 要求，未执行',
  mixed: '本次回复并非仅由 owner 的消息触发，未执行；可请 owner 单独再发送一次',
  forwarded: '触发本次回复的消息是转发的，未执行；须由 owner 自行写明要求',
};

/**
 * 照先后看：设置里（owner 是原文）有没有 owner；是不是回复、是不是 Telegram 的群、触发里有没有 owner 发的；触发是不是全是
 * owner 发的，没有夹着事件；owner 发的是不是全是转发的。都过时 undefined。发言人只比 id：匿名管理员、以频道身份发的是群或
 * 频道的 id，不是 owner。没写明是哪种请求的（purpose）当作不是回复
 */
export function refuseUnlessOwner({
  owner,
  place,
  context: { purpose, triggers, eventTriggered },
}: {
  owner: string | undefined;
  place: ConversationPlace | undefined;
  context: Pick<ToolContext, 'purpose' | 'triggers' | 'eventTriggered'>;
}): OwnerRequestRefusal | undefined {
  const id = ownerId(owner);
  if (id === undefined) return 'no-owner';
  const own = triggers.filter(({ author }) => author.id === id);
  if (purpose !== 'reply' || !isTelegramGroup(place) || own.length === 0) return 'not-owner';
  if (eventTriggered || own.length < triggers.length) return 'mixed';
  if (own.every(({ forwarded }) => forwarded)) return 'forwarded';
  return undefined;
}
