import { describe, expect, it } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import { parseCommand, parsePluginCommand } from './command.js';
import type { TelegramRaw } from './message.js';

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice' };
const bot = { id: '999', username: 'nori_bot' };

function message(fields: Partial<TelegramRaw>): TelegramRaw {
  return { message_id: 7, date: 1793340120, chat: group, from: alice, ...fields };
}

describe('认指令（Telegram）', () => {
  it.each([
    ['/clear', 'clear'],
    [' /CLEAR ', 'clear'],
    ['/Clear@NORI_BOT', 'clear'],
  ] as const)('%j 是指令 %s', (text, command) => {
    expect(parseCommand(message({ text }), bot)).toBe(command);
  });

  it.each(['/clear@other_bot', '/clear 现在', '/clearx', '请 /clear'])('%j 不是指令', (text) => {
    expect(parseCommand(message({ text }), bot)).toBeUndefined();
  });

  it('写在图片说明里的、相册、没有发送者的都不是', () => {
    const photo = [{ file_id: 'p', width: 8, height: 8 }];
    expect(parseCommand(message({ photo, caption: '/clear' }), bot)).toBeUndefined();
    expect(
      parseCommand(message({ photo, caption: '/clear', media_group_id: 'g' }), bot),
    ).toBeUndefined();
    expect(parseCommand(message({ text: '/clear', from: undefined }), bot)).toBeUndefined();
  });
});

describe('认插件的指令（Telegram，ADR-0030）', () => {
  /** 此刻注册着的插件指令 */
  const has = (name: string) => ['hello', 'weather_now'].includes(name);
  const parse = (fields: Partial<TelegramRaw>) => parsePluginCommand(message(fields), bot, has);

  it.each([
    ['/Hello   世界  你好 ', 'hello', '世界  你好'],
    ['/hello@NORI_BOT 北京', 'hello', '北京'],
  ] as const)('%j 是插件的指令 %s，参数 %j', (text, name, args) => {
    expect(parse({ text })).toEqual({ name, args });
  });

  it.each(['/hello@other_bot', '/hello,世界', '/nosuch'])('%j 不是插件的指令', (text) => {
    expect(parse({ text })).toBeUndefined();
  });
});
