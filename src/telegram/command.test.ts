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
    ['/compact', 'compact'],
    ['/clear', 'clear'],
    [' /CLEAR ', 'clear'],
    ['/clear@nori_bot', 'clear'],
    ['/Clear@NORI_BOT', 'clear'],
    ['/dismiss', 'dismiss'],
    ['/Dismiss@nori_bot', 'dismiss'],
    ['/usage', 'usage'],
  ] as const)('%j 是指令 %s', (text, command) => {
    expect(parseCommand(message({ text }), bot)).toBe(command);
  });

  it.each([
    '/clear@other_bot',
    '/clear@nori_bott',
    '/clear@',
    '/clear 现在',
    '/clear@nori_bot 现在',
    '/dismiss 这条',
    '/clearx',
    '请 /clear',
    '/ clear',
    '/start',
    'clear',
    '',
  ])('%j 不是指令', (text) => {
    expect(parseCommand(message({ text }), bot)).toBeUndefined();
  });

  it('还不知道自己的用户名（getMe 还没成功过）：带 @ 的不算，不带 @ 的照样算', () => {
    for (const identity of [{}, { id: '999' }]) {
      expect(parseCommand(message({ text: '/clear@nori_bot' }), identity)).toBeUndefined();
      expect(parseCommand(message({ text: '/clear' }), identity)).toBe('clear');
    }
  });

  it('底下藏着链接、带着按钮的照原来的文字认', () => {
    const url = 'https://example.com';
    const hidden = {
      entities: [{ type: 'text_link', offset: 0, length: 6, url }],
      reply_markup: { inline_keyboard: [[{ text: '打开', url }]] },
    };
    expect(parseCommand(message({ text: '/clear', ...hidden }), bot)).toBe('clear');
    expect(
      parsePluginCommand(message({ text: '/hello 世界', ...hidden }), bot, () => true),
    ).toEqual({ name: 'hello', args: '世界' });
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
  const parse = (
    fields: Partial<TelegramRaw>,
    identity: { id?: string; username?: string } = bot,
  ) => parsePluginCommand(message(fields), identity, has);

  it.each([
    ['/hello', 'hello', ''],
    [' /HELLO ', 'hello', ''],
    ['/Hello   世界  你好 ', 'hello', '世界  你好'],
    ['/hello\n第一行\n第二行', 'hello', '第一行\n第二行'],
    ['/hello@NORI_BOT 北京', 'hello', '北京'],
    ['/weather_now 北京', 'weather_now', '北京'],
  ] as const)('%j 是插件的指令 %s，参数 %j', (text, name, args) => {
    expect(parse({ text })).toEqual({ name, args });
  });

  it.each([
    '/hello@other_bot',
    '/hello,世界',
    '/nosuch',
    '请 /hello',
    '/ hello',
    '/clear 现在',
    '/1hello',
    `/${'h'.repeat(33)}`,
  ])('%j 不是插件的指令', (text) => {
    expect(parse({ text })).toBeUndefined();
  });

  it('还不知道自己的用户名时带 @ 的不算；写在图片说明里的、相册、没有发送者的都不是', () => {
    expect(parse({ text: '/hello@nori_bot' }, {})).toBeUndefined();
    expect(parse({ text: '/hello' }, {})).toEqual({ name: 'hello', args: '' });
    const photo = [{ file_id: 'p', width: 8, height: 8 }];
    expect(parse({ photo, caption: '/hello' })).toBeUndefined();
    expect(parse({ text: '/hello', media_group_id: 'g' })).toBeUndefined();
    expect(parse({ text: '/hello', from: undefined })).toBeUndefined();
  });
});
