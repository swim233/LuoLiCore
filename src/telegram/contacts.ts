import type { TelegramUpdate } from '@chat-adapter/telegram';
import { isAllowedChat, senderOf } from './message.js';

// 白名单外的人和群（面板选人、选群用，ADR-0043）：Telegram 前端和核心服务之间的口子，做法同头像（avatars.ts）。
// 从收到的更新里只取是谁、哪个群、什么时候：消息的内容、种类不读出来，群里是谁发的也不报

/** 前端报告的一件事。at 是消息、更新上的时间（ISO） */
export type ContactEvent =
  /**
   * 白名单外的人私聊了 bot，或白名单外的群有动静（来了消息、bot 被拉进去、在群里的身份变了）。
   * previousId：群升级成超级群，换了 id，这是旧的
   */
  | {
      type: 'seen';
      kind: 'person' | 'group';
      id: string;
      name: string;
      username?: string;
      at: string;
      previousId?: string;
    }
  /** 白名单里的群有动静：只说明 bot 在里面 */
  | { type: 'allowed'; id: string }
  /** bot 不在这个群里了（不管在不在白名单）：被移出，或者这是升级成超级群以前的旧 id */
  | { type: 'left'; id: string; name: string; at: string };

/** 报告一批更新里的事，照收到的先后；马上返回 */
export type ContactReport = (events: readonly ContactEvent[]) => void;

type Allowed = { chats: ReadonlySet<string>; users: ReadonlySet<string> };

/**
 * 一批更新里要报告的：新消息和 my_chat_member（bot 自己在一个聊天里的身份变了）。编辑、频道的不算；私聊里的
 * my_chat_member（对方拉黑、解除）不管。botId 是 bot 自己的 user id
 */
export function contactEvents(
  updates: readonly TelegramUpdate[],
  { botId, ...allowed }: Allowed & { botId: string | undefined },
): ContactEvent[] {
  return updates.flatMap((update) => {
    // 适配器的类型里没有 my_chat_member
    const { message, my_chat_member: member } = update as {
      message?: unknown;
      my_chat_member?: unknown;
    };
    if (isRecord(member)) return memberEvents(member, allowed);
    return isRecord(message) ? messageEvents(message, allowed, botId) : [];
  });
}

function messageEvents(
  message: Record<string, unknown>,
  allowed: Allowed,
  botId: string | undefined,
): ContactEvent[] {
  const { chat, from } = message;
  const at = timeOf(message.date);
  if (!isRecord(chat) || at === undefined) return [];
  if (chat.type === 'private') {
    const sender = senderOf(message);
    if (!sender || allowed.users.has(sender.id) || (isRecord(from) && from.is_bot === true)) {
      return [];
    }
    return [{ type: 'seen', kind: 'person', ...sender, at }];
  }
  const group = groupOf(chat);
  if (!group) return [];
  // bot 自己被移出的服务消息：可能晚于 my_chat_member 才到，不能当成群里又有了动静
  const gone = message.left_chat_member;
  if (isRecord(gone) && String(gone.id) === botId) return [{ type: 'left', ...group, at }];
  // 升级成超级群：旧群、新群里各有一条服务消息，哪一条先到都一样
  const { migrate_to_chat_id: to, migrate_from_chat_id: from_ } = message;
  if (typeof to === 'number') return migrated(group.id, { ...group, id: String(to) }, at, allowed);
  if (typeof from_ === 'number') return migrated(String(from_), group, at, allowed);
  return [groupEvent(group, at, allowed)];
}

function memberEvents(member: Record<string, unknown>, allowed: Allowed): ContactEvent[] {
  const group = isRecord(member.chat) ? groupOf(member.chat) : undefined;
  const at = timeOf(member.date);
  const now = member.new_chat_member;
  if (!group || at === undefined || !isRecord(now)) return [];
  // restricted（被限制）的可能在群里，也可能不在
  const inside =
    now.status === 'restricted'
      ? now.is_member === true
      : now.status !== 'left' && now.status !== 'kicked';
  return [inside ? groupEvent(group, at, allowed) : { type: 'left', ...group, at }];
}

type Group = { id: string; name: string };

/** 群、超级群的 id 和群名；别的种类（频道、私聊）没有 */
function groupOf(chat: Record<string, unknown>): Group | undefined {
  if (chat.type !== 'group' && chat.type !== 'supergroup') return undefined;
  return { id: String(chat.id), name: typeof chat.title === 'string' ? chat.title : '' };
}

function groupEvent(group: Group, at: string, allowed: Allowed, previousId?: string): ContactEvent {
  if (isAllowedChat(group.id, allowed)) return { type: 'allowed', id: group.id };
  return {
    type: 'seen',
    kind: 'group',
    ...group,
    at,
    ...(previousId === undefined ? {} : { previousId }),
  };
}

function migrated(oldId: string, group: Group, at: string, allowed: Allowed): ContactEvent[] {
  return [groupEvent(group, at, allowed, oldId), { type: 'left', id: oldId, name: group.name, at }];
}

/** Telegram 的时间（秒）写成 ISO */
function timeOf(date: unknown): string | undefined {
  return typeof date === 'number' ? new Date(date * 1000).toISOString() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
