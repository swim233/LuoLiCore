import type { TelegramGroup } from '../../server/types';
import type { Conversation } from './types';

/* 选群（允许的群）的纯逻辑：有哪些群、搜索、直接添加的 id */

/** 列表里的一个群。id 是 Telegram 的群 id；没有会话的没有 convId，title 是核心服务给的名称（有的话） */
export interface Chat {
  id: string;
  title?: string;
  /** 会话的编号、头像、最后一条消息的时间 */
  convId?: string;
  avatar?: string;
  lastAt?: string;
}

export const chatName = (c: Chat): string => c.title ?? c.id;

/** 有过会话的 Telegram 群，最近的在前 */
export function knownChats(conversations: readonly Conversation[]): Chat[] {
  return conversations
    .flatMap((c): Chat[] => {
      const id = c.platformConversationId;
      if (c.platform !== 'telegram' || c.kind !== 'group' || !id) return [];
      return [
        { id, title: c.title || undefined, convId: c.id, avatar: c.avatar, lastAt: c.lastAt },
      ];
    })
    .sort((a, b) => Date.parse(b.lastAt!) - Date.parse(a.lastAt!));
}

/** 核心服务给的 bot 所在的群，次序照接口；头像和会话编号从手上的会话里补。没记过群名的，接口给的名称是 id */
export function groupChats(
  groups: readonly TelegramGroup[],
  conversations: readonly Conversation[],
): Chat[] {
  const conv = new Map(knownChats(conversations).map((c) => [c.id, c]));
  return groups.map((g) => {
    const c = conv.get(g.id);
    return {
      id: g.id,
      title: g.name === g.id ? c?.title : g.name,
      convId: g.conversationId ?? c?.convId,
      avatar: c?.avatar,
      lastAt: g.lastAt,
    };
  });
}

/** 群名、id 里有搜索词，不分大小写（id 带不带 - 都行） */
export function chatMatches(c: Chat, q: string): boolean {
  const s = q.trim().toLowerCase();
  return !s || c.id.includes(s) || !!c.title?.toLowerCase().includes(s);
}

/**
 * chats 是可添加的来源；known 只用来认已经允许的（bot 已经不在的群仍有会话）。chosen 是已经允许的，seen 是其中搜索以后
 * 还列的；rest 是可添加的；newId 是能直接添加的 id（负号后面至少 5 位数字，谁都不是）
 */
export function listChats({
  chats,
  known = [],
  names,
  allowed,
  q,
}: {
  chats: readonly Chat[];
  known?: readonly Chat[];
  names: Readonly<Record<string, string>>;
  allowed: readonly string[];
  q: string;
}): { chosen: Chat[]; seen: Chat[]; rest: Chat[]; newId: string | undefined } {
  const chosen = allowed.map((id): Chat => {
    const c = chats.find((x) => x.id === id) ?? known.find((x) => x.id === id);
    return c ? { ...c, title: c.title ?? names[id] } : { id, title: names[id] };
  });
  const s = q.trim();
  const taken = allowed.includes(s) || chats.some((c) => c.id === s);
  return {
    chosen,
    seen: chosen.filter((c) => chatMatches(c, q)),
    rest: chats.filter((c) => !allowed.includes(c.id) && chatMatches(c, q)),
    newId: /^-\d{5,}$/.test(s) && !taken ? s : undefined,
  };
}
