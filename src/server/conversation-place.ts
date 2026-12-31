import type { StorageOptions, StoredConversation } from '../core/index.js';

// 一个会话在哪里、是不是 owner 自己的：合并记忆（ADR-0042）、告诉她位置（ADR-0041）、只给 owner 的插件工具（ADR-0048）都照这里

/**
 * 设置里的 owner 认成用户 id：正整数，不然当作没有填写。Telegram 的群和频道的 id 是负的，私聊的 id 就是对方的用户 id：
 * 填错成群的 id 时不能把那个群当成 owner 的私聊
 */
export function ownerId(owner: string | undefined): string | undefined {
  return owner !== undefined && /^[1-9]\d*$/.test(owner) ? owner : undefined;
}

/** 一个会话在哪里：平台，和平台里的会话 id（网页、CLI 会话没有） */
export type ConversationPlace = Pick<StoredConversation, 'platform' | 'platformConversationId'>;

/**
 * 是不是 owner 自己的会话：网页、CLI 会话都是；Telegram 的只有他的私聊。群聊、别人的私聊、别的平台不是。owner 是设置里的
 * 原文（见 ownerId）。合并记忆（memorySharing）、告诉她位置（location/service.ts）都照它
 */
export function isOwnConversation(
  { platform, platformConversationId }: ConversationPlace,
  owner: string | undefined,
): boolean {
  if (platform === 'web' || platform === 'cli') return true;
  const id = ownerId(owner);
  return platform === 'telegram' && id !== undefined && id === platformConversationId;
}

/**
 * 一个会话该不该用合并后的那份（给存储的 sharesMemory）：此刻 owner 自己的会话（见 isOwnConversation），其中 Telegram 的
 * 还要是合并时的 owner 的私聊。ownerNow 取此刻设置里的 owner
 */
export function memorySharing(
  ownerNow: () => string | undefined,
): NonNullable<StorageOptions['sharesMemory']> {
  return (place, owner) => isOwnConversation(place, owner) && isOwnConversation(place, ownerNow());
}
