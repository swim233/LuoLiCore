import type { TelegramRaw } from './message.js';
import type { BotIdentity } from './trigger.js';

/**
 * Telegram 里的四条指令：compact 是手动压缩，clear 是清空上下文，dismiss 是把被回复的消息移出上下文，usage 是看上下文的
 * 占用（ADR-0026）。
 * 认指令（parseCommand）照这一份，指令菜单里只能写这几个；核心服务的插件宿主照这一份拦插件的同名指令
 */
export const telegramCommands = ['compact', 'clear', 'dismiss', 'usage'] as const;

export type TelegramCommand = (typeof telegramCommands)[number];

/** 操作类的指令：在群里只有 owner 能用（私聊里只影响自己的对话，能私聊的人都能用） */
export const ownerCommandsInGroups: ReadonlySet<TelegramCommand> = new Set([
  'compact',
  'clear',
  'dismiss',
]);

/** 不是 owner 的人发了仅限 owner 的指令时回的那一句：内置的和插件标明 ownerOnly 的共用 */
export const commandDeniedText = '没有足够的权限这么做';

// 整条文字就是指令，可以紧跟 @用户名（Telegram 的用户名是字母、数字、下划线）
const pattern = new RegExp(`^/(${telegramCommands.join('|')})(?:@([A-Za-z0-9_]+))?$`, 'i');

/**
 * 一条消息是不是指令：有发送者的文字消息，整条文字去掉前后空白后不分大小写等于 `/compact`、
 * `/clear`、`/dismiss`、`/usage`，或者后面紧跟本 bot 的 `@用户名`（不分大小写）。带了别的 bot 的用户名、或者还不知道
 * 自己的用户名（getMe 还没成功过）时不算。后面跟了字的、写在图片说明里的、相册、别的 `/` 开头的
 * （`/start` 等）都不是，照普通消息处理。群里不带 @ 的也算
 */
export function parseCommand(raw: TelegramRaw, bot: BotIdentity): TelegramCommand | undefined {
  const text = commandText(raw);
  const match = text === undefined ? null : pattern.exec(text);
  if (!match) return undefined;
  const [, name, username] = match as unknown as [string, string, string | undefined];
  if (forOtherBot(username, bot)) return undefined;
  return name.toLowerCase() as TelegramCommand;
}

/** 一条插件的指令：指令名（小写）和后面的文字（去掉首尾空白，没有时是空字符串） */
export type PluginCommandMessage = { name: string; args: string };

// 插件的指令：/名字，可以紧跟 @用户名，后面要么没有字、要么隔着空白是参数
const pluginPattern = /^\/([A-Za-z][A-Za-z0-9_]{0,31})(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/;

/**
 * 一条消息是不是插件的指令（ADR-0030）：有发送者的文字消息（不是图片说明、不是相册），去掉首尾空白后以 `/名字`
 * 开头，名字不分大小写、是此刻注册着的插件指令（has），可以紧跟本 bot 的 `@用户名`（带了别的 bot 的、还不知道
 * 自己的用户名时不算），名字后面要么没有字、要么隔着空白是参数。内置的几条照 parseCommand 先认；内置的带了参数
 * 的，has 认不得（插件不能用内置的名字），照普通消息处理
 */
export function parsePluginCommand(
  raw: TelegramRaw,
  bot: BotIdentity,
  has: (name: string) => boolean,
): PluginCommandMessage | undefined {
  const text = commandText(raw);
  const match = text === undefined ? null : pluginPattern.exec(text);
  if (!match) return undefined;
  const [, rawName, username, args] = match as unknown as [
    string,
    string,
    string | undefined,
    string | undefined,
  ];
  if (forOtherBot(username, bot)) return undefined;
  const name = rawName.toLowerCase();
  if (!has(name)) return undefined;
  return { name, args: (args ?? '').trim() };
}

/** 能当指令看的文字：有发送者的文字消息（不是图片说明、不是相册），去掉首尾空白；别的消息没有 */
function commandText(raw: TelegramRaw): string | undefined {
  if (!raw.from || raw.text === undefined || raw.media_group_id !== undefined) return undefined;
  return raw.text.trim();
}

/** 指令紧跟的 @用户名不是本 bot 的（还不知道自己的用户名时也算不是） */
function forOtherBot(username: string | undefined, bot: BotIdentity): boolean {
  return username !== undefined && username.toLowerCase() !== bot.username?.toLowerCase();
}
