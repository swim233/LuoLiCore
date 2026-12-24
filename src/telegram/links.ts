import type { ReplyLink } from '../core/index.js';
import { isRecord } from './message.js';

/* 收到的消息里没写出来的网址：藏在字底下的链接（text_link）、消息底下带网址的按钮（reply_markup）。记进历史时写成
   [文字](网址)、[按钮 文字](网址)；被回复的内容里只有字，链接另外交给核心，由它定写不写（见核心的 reply-links.ts）。
   都是外面来的数据，每一处都先看 */

/** 一段文字里的一个链接：at 是它在文字里占的那一截，写网址时整截换掉；text 是方括号里的字 */
export type TextLink = ReplyLink & { at: [start: number, end: number] };

/** 一段文字（没写上网址）和里面的链接，照位置排好、互不重叠 */
export type LinkedText = { text: string; links: TextLink[] };

/** 字就是这个网址：两者一样，或者只差开头的 http://、https:// 和末尾的斜杠 */
export function sameAsUrl(text: string, url: string): boolean {
  const bare = (s: string) => s.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  return bare(text) === bare(url);
}

/** 按钮的写法，写在方括号里的 */
export const buttonLabel = (text: string) => (text ? `按钮 ${text}` : '按钮');

/**
 * 普通消息的文字或说明文字，连同藏在字底下的链接（entities 里的 text_link；字就是网址的不算）。offset、length 照
 * UTF-16 数，和 JS 字符串的下标一样。不是整数、越界、和前面的重叠、没有网址的跳过那一个
 */
export function readText(text: string, entities: unknown): LinkedText {
  const links = (Array.isArray(entities) ? entities : [])
    .flatMap((entity: unknown): TextLink[] => {
      if (!isRecord(entity) || entity.type !== 'text_link') return [];
      const { offset, length, url } = entity;
      if (typeof url !== 'string' || !url) return [];
      if (!Number.isInteger(offset) || !Number.isInteger(length)) return [];
      const start = offset as number;
      const end = start + (length as number);
      if (start < 0 || end <= start || end > text.length) return [];
      return [{ text: text.slice(start, end), url, at: [start, end] }];
    })
    .sort((a, b) => a.at[0] - b.at[0]);
  let from = 0;
  return {
    text,
    links: links.filter(({ text: label, url, at: [start, end] }) => {
      if (start < from) return false;
      from = end;
      return !sameAsUrl(label, url);
    }),
  };
}

/** 消息底下的按钮（reply_markup 的 inline_keyboard）里带网址的，一排一排的；没有这样的按钮的那一排不算 */
export function readButtons(markup: unknown): ReplyLink[][] {
  if (!isRecord(markup) || !Array.isArray(markup.inline_keyboard)) return [];
  return markup.inline_keyboard
    .map((row: unknown) =>
      (Array.isArray(row) ? row : []).flatMap((button: unknown): ReplyLink[] => {
        if (!isRecord(button) || typeof button.url !== 'string' || !button.url) return [];
        const text = typeof button.text === 'string' ? button.text : '';
        return [{ text: buttonLabel(text), url: button.url }];
      }),
    )
    .filter((row) => row.length > 0);
}

/**
 * 对方引用的一段（quote）里有哪些链接。Telegram 给的引用不含链接，从被回复的那条（source）里取：先找到这一段在那条的
 * 哪里（同样的字有几处时取离 position 最近的，那是发的人报的大概位置），取和它有交集的，引用只选了链接的半截时是那
 * 半截；找不到时（那条引用以后改过、引用里没有富文本的记号）一个一个看，字在引用里的才算
 */
export function linksInQuote(source: LinkedText, quote: string, position: unknown): TextLink[] {
  const near = typeof position === 'number' ? position : 0;
  let start = source.text.indexOf(quote);
  if (start < 0) {
    let from = 0;
    return source.links.flatMap((link): TextLink[] => {
      const at = link.text ? quote.indexOf(link.text, from) : -1;
      if (at < 0) return [];
      from = at + link.text.length;
      return [{ ...link, at: [at, from] }];
    });
  }
  for (let at = start; at >= 0; at = source.text.indexOf(quote, at + 1)) {
    if (Math.abs(at - near) < Math.abs(start - near)) start = at;
  }
  const end = start + quote.length;
  return source.links.flatMap((link): TextLink[] => {
    const from = Math.max(link.at[0], start);
    const to = Math.min(link.at[1], end);
    if (to <= from) return [];
    const whole = from === link.at[0] && to === link.at[1];
    return [
      {
        text: whole ? link.text : source.text.slice(from, to),
        url: link.url,
        at: [from - start, to - start],
      },
    ];
  });
}
