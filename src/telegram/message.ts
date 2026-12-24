import type { TelegramChat, TelegramMessage, TelegramUser } from '@chat-adapter/telegram';

/**
 * Telegram 原始消息。改群名的服务消息带 new_chat_title（适配器的类型里没有这一项）。
 * rich_message 的类型是适配器的，比文档旧；读它的 rich-received.ts 不靠这个类型，每一处都先看。
 * forward_origin（转发的来源，MessageOrigin）、quote（对方引用的一段，TextQuote）、external_reply
 * （别的聊天里被回复的消息，ExternalReplyInfo）、reply_markup（消息底下的按钮，InlineKeyboardMarkup）、贴纸的
 * thumbnail（静态的缩略图，PhotoSize）适配器的类型里也没有，记成 unknown：读它们的 content.ts、links.ts 每一处都
 * 先看（ADR-0020）
 */
export type TelegramRaw = TelegramMessage & {
  new_chat_title?: string;
  forward_origin?: unknown;
  quote?: unknown;
  external_reply?: unknown;
  reply_markup?: unknown;
  sticker?: { thumbnail?: unknown };
};

/**
 * 论坛话题里的每条消息都带着 reply_to_message：「回复」话题的第一条。那不算回复了某条消息
 */
export function repliesToTopicStart(raw: TelegramRaw): boolean {
  return (
    raw.is_topic_message === true && raw.reply_to_message?.message_id === raw.message_thread_id
  );
}

/**
 * 回复的是这个聊天里的哪一条（message_id）：没有回复、只是话题的第一条、回复的在别处（external_reply，那时没有
 * reply_to_message）时没有
 */
export function repliedMessageId(raw: TelegramRaw): number | undefined {
  return repliesToTopicStart(raw) ? undefined : raw.reply_to_message?.message_id;
}

/** 显示名：名 + 空格 + 姓，没有姓时只有名 */
export function displayName(user: Pick<TelegramUser, 'first_name' | 'last_name'>): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ');
}

/**
 * 一条消息的发言人：名称和 id（Telegram 的用户 id，或者群、频道的 chat id，写成字符串），有用户名时
 * 还有带 @ 的用户名（见 usernameOf）
 */
export type Speaker = { id: string; name: string; username?: string };

/**
 * Telegram 的用户名（User、Chat 的 username，不带 @）记成带 @ 的（`@xiaoming`）；不是字符串、只有空白时
 * 没有。外面来的数据，先看再读
 */
export function usernameOf(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.username !== 'string') return undefined;
  const username = value.username.trim();
  return username ? `@${username}` : undefined;
}

/**
 * 一条消息的发言人。记录消息、认触发者、指令的执行人、在路上的消息那本账、被回复者都用它，同一个人在各处
 * 是同一个 id。
 * - 带着 sender_chat（匿名管理员的消息、频道自动转进讨论群的帖子、以频道身份发的消息）：是那个群或频道，
 *   名称是它的标题，id 是它的 chat id。这类消息的 from 是 Telegram 给的假用户（「Group」「Telegram」等），
 *   不用它。标题读不出来（缺、只有空白）、没有 id 时照下一条；
 * - 否则是发送者（from）：显示名和用户 id。
 * 用户名取同一个：代发的是那个群或频道的（公开的才有），否则是发送者的。
 * 都没有时没有。外面来的数据：每一处都先看有没有、是不是想要的样子（被回复的那条消息也走这里）
 */
export function senderOf(message: unknown): Speaker | undefined {
  if (!isRecord(message)) return undefined;
  const chat = message.sender_chat;
  if (isRecord(chat) && isId(chat.id) && typeof chat.title === 'string' && chat.title.trim()) {
    return withUsername({ id: String(chat.id), name: chat.title }, usernameOf(chat));
  }
  const from = message.from;
  if (!isRecord(from) || !isId(from.id)) return undefined;
  const name = displayName({
    first_name: typeof from.first_name === 'string' ? from.first_name : '',
    last_name: typeof from.last_name === 'string' ? from.last_name : undefined,
  });
  return withUsername({ id: String(from.id), name }, usernameOf(from));
}

function withUsername(speaker: Speaker, username: string | undefined): Speaker {
  return username === undefined ? speaker : { ...speaker, username };
}

/** 外面来的数据：是不是一个对象 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isId(value: unknown): value is number | string {
  return typeof value === 'number' || typeof value === 'string';
}

/** 会话标题：群为群名；私聊为「与 {显示名} 的私聊」 */
export function conversationTitle(chat: TelegramChat): string | undefined {
  if (chat.type !== 'private') return chat.title;
  return `与 ${displayName({ first_name: chat.first_name ?? '', last_name: chat.last_name })} 的私聊`;
}

/**
 * 白名单，只有 chat id 时（如任务到点，手里只有存下的会话）：私聊的 chat id 是正数，就是对方的
 * 用户 id，看用户；群（负数）看 chat id
 */
export function isAllowedChat(
  chatId: string,
  { chats, users }: { chats: ReadonlySet<string>; users: ReadonlySet<string> },
): boolean {
  return Number(chatId) > 0 ? users.has(chatId) : chats.has(chatId);
}

/** 白名单：群看 chat id，私聊看发送者 id；频道不工作 */
export function isAllowed(
  raw: TelegramRaw,
  { chats, users }: { chats: ReadonlySet<string>; users: ReadonlySet<string> },
): boolean {
  if (raw.chat.type === 'private') return raw.from !== undefined && users.has(String(raw.from.id));
  if (raw.chat.type === 'group' || raw.chat.type === 'supergroup') {
    return chats.has(String(raw.chat.id));
  }
  return false;
}
