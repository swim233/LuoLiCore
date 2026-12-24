import { withLinks, type Message, type ReplyLink, type ReplyTarget } from './message.js';
import { platformIdsOf } from './replied.js';

// 被回复的内容（reply_text）带不带网址。内容最多 100 个字，网址会占满，还会被截成打不开的半截：存的时候内容里只有字，
// 链接和按钮另记（ReplyTarget 的 links），她在这次请求的历史里看得到网址的不带，看不到的才带上。
//
// 在拼请求时定，不在记录时：空闲切段在后台做，记录的那一刻看到的当前段可能还是旧的。同一段里每次请求的结果须一样，
// 不然前缀缓存失效：只看排在这条回复前面的消息，后面再来什么都不影响它。回复、摘要、整理记忆的请求都经这里。

/** 一条回复最多记几个链接（频道的导航贴一条就有十几个） */
const maxReplyLinks = 10;

/** 被回复的内容、链接的字最多存多少个字（按码点数），超出的截短、末尾加「…」 */
const maxChars = 100;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 压成一行、截短；kept 是留下来的那一截（不算「…」）的长度 */
function shorten(text: string): { text: string; kept: number } {
  const line = oneLine(text);
  const chars = Array.from(line);
  if (chars.length <= maxChars) return { text: line, kept: line.length };
  const head = chars.slice(0, maxChars).join('');
  return { text: `${head}…`, kept: head.length };
}

/**
 * 存之前整理被回复的内容和里面的链接：内容里的空白（换行等）压成一个空格、去掉首尾空白，超过 100 个字时截短、末尾加
 * 「…」；整理完是空的就没有。链接的位置跟着换成整理以后的，字没有整个留下来的去掉位置（写的时候接在内容后面）；链接的字
 * 同样整理。各平台因此是同一个规矩
 */
export function tidyReplyText({
  text: raw = '',
  links = [],
}: Pick<ReplyTarget, 'text' | 'links'>): Pick<ReplyTarget, 'text' | 'links'> {
  const { text, kept } = shorten(raw);
  /** 原来的下标在压成一行以后的哪里 */
  const moved = (index: number) =>
    Math.min(raw.slice(0, index).replace(/\s+/g, ' ').trimStart().length, oneLine(raw).length);
  const tidied = links.slice(0, maxReplyLinks).map(({ text: label, url, at }): ReplyLink => {
    const link = { text: shorten(label).text, url };
    if (!at) return link;
    // 链接的字首尾的空白不算在里面：不然换成链接时会把两边的字连到一起。全是空白的照旧
    const inside = raw.slice(...at);
    const [start, end] = inside.trim()
      ? [at[0] + inside.length - inside.trimStart().length, at[0] + inside.trimEnd().length]
      : at;
    const place: [number, number] = [moved(start), moved(end)];
    return place[1] <= kept ? { ...link, at: place } : link;
  });
  return { ...(text ? { text } : {}), ...(tidied.length > 0 ? { links: tidied } : {}) };
}

/** 正文里写着这个网址，后面到此为止：`/p/1` 不算写在 `/p/12` 里。末尾差一个斜杠的算同一个 */
function mentions(body: string, url: string): boolean {
  const bare = url.replace(/\/$/, '');
  if (!bare) return false;
  for (let at = body.indexOf(bare); at >= 0; at = body.indexOf(bare, at + 1)) {
    const end = at + bare.length;
    if (/^\/?(?:[\s)>"]|$)/.test(body.slice(end, end + 2))) return true;
  }
  return false;
}

/**
 * history 里的各条回复要写进 reply_text 的链接，按消息 id。她看得到的不写：排在这条前面的被回复的那条（按平台消息 id
 * 认，相册里每一张的也算），正文里有这个网址。被回复的是她自己的消息时不知道是哪一条（发出去的平台消息 id 不记），前面
 * 哪一条她说的话里有都算。带不带只在这里定
 */
export function replyLinksOf(history: readonly Message[]): Map<string, readonly ReplyLink[]> {
  const written = new Map<string, readonly ReplyLink[]>();
  const bodies = new Map<string, string>();
  const own: string[] = [];
  for (const message of history) {
    const target = message.role === 'user' ? message.metadata?.replyTo : undefined;
    if (target?.links) {
      const replied = bodies.get(target.platformMessageId ?? '');
      const seen = target.assistant ? own : replied === undefined ? [] : [replied];
      const links = target.links.filter(({ url }) => !seen.some((body) => mentions(body, url)));
      if (links.length > 0) written.set(message.id, links);
    }
    const body = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));
    if (message.role === 'assistant') own.push(body.join('\n'));
    else for (const id of platformIdsOf(message)) bodies.set(id, body.join('\n'));
  }
  return written;
}

/** 把链接写进被回复的内容：返回 replyTo 的 text 换过的副本，交给标签格式（照属性值转义）。没有要写的原样返回 */
export function writeReplyLinks(message: Message, links: readonly ReplyLink[] = []): Message {
  const target = message.metadata?.replyTo;
  if (!target || links.length === 0) return message;
  return {
    ...message,
    metadata: {
      ...message.metadata!,
      replyTo: { ...target, text: withLinks(target.text ?? '', links) },
    },
  };
}
