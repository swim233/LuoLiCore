import { describe, expect, it } from 'vitest';
import type { TelegramChat, TelegramUser } from '@chat-adapter/telegram';
import type { TelegramRaw } from './message.js';
import type { ReceivedRichText, RichBlock } from './rich-received.js';
import { isTriggered } from './trigger.js';

const group: TelegramChat = { id: -1001, type: 'supergroup', title: '读书会' };
const alice: TelegramUser = { id: 11, is_bot: false, first_name: 'Alice', last_name: 'Liddell' };
const bob: TelegramUser = { id: 22, is_bot: false, first_name: 'Bob' };
const botUser: TelegramUser = { id: 999, is_bot: true, first_name: 'Nori', username: 'nori_bot' };
const bot = { id: '999', username: 'nori_bot' };
const wakeWords = ['nori', '小诺'];

function message(fields: Partial<TelegramRaw>): TelegramRaw {
  return { message_id: 7, date: 1793340120, chat: group, from: alice, ...fields };
}

describe('触发', () => {
  const triggered = (fields: Partial<TelegramRaw>) =>
    isTriggered(message(fields), { bot, wakeWords });

  it('私聊总是触发', () => {
    expect(triggered({ chat: { id: 11, type: 'private' }, text: '随便说说' })).toBe(true);
  });

  it('@bot：不分大小写；后面紧跟用户名字符时不算', () => {
    expect(triggered({ text: '@nori_bot 你好' })).toBe(true);
    expect(isTriggered(message({ text: '问一下 @NORI_BOT。' }), { bot, wakeWords: ['小诺'] })).toBe(
      true,
    );
    // 这里不用含 nori 的唤醒词，只看提及
    expect(isTriggered(message({ text: '@nori_bot2 你好' }), { bot, wakeWords: ['小诺'] })).toBe(
      false,
    );
  });

  it('没有用户名的提及（text_mention）按 id 判断', () => {
    expect(
      triggered({
        text: 'Nori 看这里',
        entities: [{ type: 'text_mention', offset: 0, length: 4, user: botUser }],
      }),
    ).toBe(true);
    expect(
      triggered({
        text: 'Bob 看这里',
        entities: [{ type: 'text_mention', offset: 0, length: 3, user: bob }],
      }),
    ).toBe(false);
  });

  it('回复 bot 的消息触发；回复别人不触发；论坛话题里隐含的「回复」不算', () => {
    const botMessage = { message_id: 3, date: 0, chat: group, from: botUser, text: '我是 bot' };
    expect(triggered({ text: '为什么', reply_to_message: botMessage })).toBe(true);
    expect(triggered({ text: '为什么', reply_to_message: { ...botMessage, from: bob } })).toBe(
      false,
    );
    expect(
      triggered({
        text: '话题里说话',
        is_topic_message: true,
        message_thread_id: 3,
        reply_to_message: botMessage,
      }),
    ).toBe(false);
  });

  it('唤醒词不分大小写，出现在文字任何位置都算', () => {
    expect(triggered({ text: 'NORI 在吗' })).toBe(true);
    expect(triggered({ text: '找小诺聊天' })).toBe(true);
    expect(triggered({ text: '今天天气不错' })).toBe(false);
    // 藏着的链接、按钮的网址里有不算：照原来的文字认
    const url = 'https://nori.example.com/@nori_bot';
    const hidden = {
      entities: [{ type: 'text_link', offset: 0, length: 2, url }],
      reply_markup: { inline_keyboard: [[{ text: '打开', url }]] },
    };
    expect(triggered({ text: '来源在这', ...hidden })).toBe(false);
    expect(triggered({ text: '来源在这 nori', ...hidden })).toBe(true);
  });

  it('图片等的说明文字与文字一样：唤醒词、@bot、text_mention 都触发；私聊与回复 bot 的非文字消息也触发', () => {
    const image = { photo: [{ file_id: 'p', width: 1, height: 1 }] };
    expect(triggered({ ...image, caption: 'nori 看图' })).toBe(true);
    expect(triggered({ ...image, caption: '看图 @nori_bot' })).toBe(true);
    expect(
      triggered({
        ...image,
        caption: '机器人看图',
        caption_entities: [{ type: 'text_mention', offset: 0, length: 3, user: botUser }],
      }),
    ).toBe(true);
    expect(triggered({ ...image, caption: '看图' })).toBe(false);
    expect(triggered({ ...image })).toBe(false);
    expect(triggered({ ...image, chat: { id: 11, type: 'private' } })).toBe(true);
    const botMessage = { message_id: 3, date: 0, chat: group, from: botUser, text: '我是 bot' };
    expect(triggered({ voice: { file_id: 'v', duration: 1 }, reply_to_message: botMessage })).toBe(
      true,
    );
  });

  describe('富文本消息：看转出来的文字和里面的 text_mention', () => {
    /** 一条富文本消息（适配器的类型比文档旧，这里照文档写） */
    const rich = (...blocks: RichBlock[]): Partial<TelegramRaw> => ({
      rich_message: { blocks } as unknown as TelegramRaw['rich_message'],
    });
    const para = (text: ReceivedRichText): RichBlock => ({ type: 'paragraph', text });
    const mentionOf = (user: TelegramUser): ReceivedRichText => ({
      type: 'text_mention',
      text: user.first_name,
      user,
    });
    // 唤醒词不用含 nori 的，免得 @nori_bot 被当成唤醒词
    const triggeredBy = (fields: Partial<TelegramRaw>) =>
      isTriggered(message(fields), { bot, wakeWords: ['小诺'] });

    it('群里：有唤醒词（不分大小写）、有 @用户名、text_mention 提到 bot，各自触发', () => {
      expect(triggeredBy(rich(para('今天找小诺聊天')))).toBe(true);
      expect(isTriggered(message(rich(para('NORI 在吗'))), { bot, wakeWords })).toBe(true);
      expect(triggeredBy(rich({ type: 'heading', text: '问小诺', size: 2 }))).toBe(true);
      expect(
        triggeredBy(
          rich(
            para(['问一下 ', { type: 'mention', text: '@NORI_BOT', username: 'nori_bot' }, '。']),
          ),
        ),
      ).toBe(true);
      expect(triggeredBy(rich(para('看这里 @nori_bot')))).toBe(true);
      expect(triggeredBy(rich(para([mentionOf(botUser), ' 看看'])))).toBe(true);
    });

    it('都没有不触发；@用户名后面紧跟字母数字下划线的不算；text_mention 提到别人不算', () => {
      expect(triggeredBy(rich(para('今天天气不错')))).toBe(false);
      expect(triggeredBy(rich(para('@nori_bot2 你好')))).toBe(false);
      expect(triggeredBy(rich(para('@nori_bot_x 你好')))).toBe(false);
      expect(triggeredBy(rich(para([mentionOf(bob), ' 看看'])))).toBe(false);
      expect(triggeredBy(rich({ type: 'anchor', name: 'a' }))).toBe(false);
    });

    it('链接的网址也算，按钮的网址不算；字看不见的链接不当成写了「链接」', () => {
      const url = 'https://example.com/小诺';
      expect(triggeredBy(rich(para({ type: 'url', text: '看', url })))).toBe(true);
      const button = { text: '打开', url };
      expect(triggeredBy(rich(para({ type: 'button', button })))).toBe(false);
      expect(triggeredBy(rich({ type: 'buttons', buttons: [button] }))).toBe(false);
      const invisible = rich(para({ type: 'url', text: '\u200b', url: 'https://example.com' }));
      expect(isTriggered(message(invisible), { bot, wakeWords: ['链接'] })).toBe(false);
    });
  });

  it('bot 身份还没拿到时，只有私聊与唤醒词能触发', () => {
    const raw = message({ text: '@nori_bot 你好' });
    expect(isTriggered(raw, { bot: {}, wakeWords: ['小诺'] })).toBe(false);
    expect(isTriggered(message({ text: '小诺' }), { bot: {}, wakeWords: ['小诺'] })).toBe(true);
  });
});
