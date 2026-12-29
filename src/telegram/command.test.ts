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
  it('"/Clear@NORI_BOT" 是指令 clear', () => {
    expect(parseCommand(message({ text: '/Clear@NORI_BOT' }), bot)).toBe('clear');
  });

  it.each(['/clear@other_bot', '/clear 现在', '请 /clear'])('%j 不是指令', (text) => {
    expect(parseCommand(message({ text }), bot)).toBeUndefined();
  });

  it('写在图片说明里的、相册都不是', () => {
    const photo = [{ file_id: 'p', width: 8, height: 8 }];
    expect(parseCommand(message({ photo, caption: '/clear' }), bot)).toBeUndefined();
    expect(
      parseCommand(message({ photo, caption: '/clear', media_group_id: 'g' }), bot),
    ).toBeUndefined();
  });
});

describe('认插件的指令（Telegram，ADR-0030）', () => {
  /** 此刻注册着的插件指令 */
  const has = (name: string) => ['hello', 'weather_now'].includes(name);
  const parse = (text: string) => parsePluginCommand(message({ text }), bot, has);

  it('"/hello@NORI_BOT 北京" 是插件的指令 hello，参数 "北京"', () => {
    expect(parse('/hello@NORI_BOT 北京')).toEqual({ name: 'hello', args: '北京' });
  });

  it('"/hello@other_bot" 不是插件的指令', () => {
    expect(parse('/hello@other_bot')).toBeUndefined();
  });
});
