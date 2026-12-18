import { Fragment, memo, useContext } from 'react';
import type { ReactNode } from 'react';
import { Link } from '../controls';
import { linkHref, splitUrlTail } from '../url';
import { freshNodes } from './Fresh';
import { ChatMentionLink, ChatMentions } from './mentions';
import { mentionUsername } from './mention-user';
import { cpLen, makeCuts } from './typing';
import type { Batch } from './typing';
import type { ChatMentionsValue } from './types';

/* 正文高亮：网址、@提及、引号里的话、提到助手（名字、唤醒词，由用的项目经 ChatMentions 告诉库；没有就不高亮「提到」，别的照常）、数字。
   @提及里认名字、唤醒词和 bot 的 @用户名：提到她的 @ 加亮。
   能点的 @用户名（mention-user.ts：5 到 32 位英文字母、数字、下划线，不是邮箱里的，不是提到助手的）：用的项目经 ChatMentionLink 给了画法就交给它画（类名、被高亮的字），没给照旧只是高亮 */
const URL_RE = String.raw`https?:\/\/[^\s，。！？、；：（）()《》“”"'‘’「」<>]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|cn|io|dev|me|jp|edu|gov|info)(?:\/[^\s，。！？、；：（）()《》“”"'‘’「」<>]*)?`;
const QUOTE_RE = String.raw`“[^”]*”|「[^」]*」|"[^"\n]*"|‘[^’]*’`;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* 纯英文数字的词要按词的边界认（nori 不认 norita），中文名字直接认 */
const word = (w: string) => (/^[\w-]+$/.test(w) ? `\\b${escRe(w)}\\b` : escRe(w));
interface Matcher {
  re: RegExp;
  /** plain 用的：和 re 一样，只是没有「引号里的话」这一支（引号不高亮，就不该把里面的网址圈成一段） */
  plainRe: RegExp;
  at: RegExp | null;
}
let cache: { key: string; m: Matcher } | null = null;
function matcher(a: ChatMentionsValue | null): Matcher {
  const key = JSON.stringify(a ? [a.name, a.wakeWords, a.username] : null);
  if (cache?.key === key) return cache.m;
  const uniq = (xs: readonly string[]) =>
    [...new Set(xs.map((x) => x.trim()).filter(Boolean))].sort((p, q) => q.length - p.length);
  const names = a ? uniq([a.name, ...a.wakeWords]) : [];
  const handles = a ? uniq([a.name, ...a.wakeWords, ...(a.username ? [a.username] : [])]) : [];
  const mention = names.length ? `(${names.map(word).join('|')})` : '(\\b\\B)';
  const re = new RegExp(
    `(${URL_RE})|(@[\\w一-龥]+)|(${QUOTE_RE})|${mention}|(\\d+(?:[.:]\\d+)*%?)`,
    'gi',
  );
  const plainRe = new RegExp(`(${URL_RE})|(@[\\w一-龥]+)|${mention}|(\\d+(?:[.:]\\d+)*%?)`, 'gi');
  const at = handles.length ? new RegExp(`^@(${handles.map(escRe).join('|')})`, 'i') : null;
  cache = { key, m: { re, plainRe, at } };
  return cache.m;
}
export interface Tok {
  t: string;
  c: string;
  /** 能点的 @用户名（不带 @，见 mention-user.ts）；提到助手的、中文的、邮箱里的、plain 的没有 */
  user?: string;
}
/* plain：只认网址，别的（@提及、引号里的话、提到她、数字）都当普通文字、不高亮；相邻的普通文字并成一段。
   网址的认法和平常一样，只是引号不再圈成一段，所以引号里的网址（「https://…」、"https://…"）也认；
   @提及仍先于域名认（user@example.com 这样的邮箱不会把 example.com 当成网址）。不是 plain 时分段和以前完全一样 */
export function hlTokens(
  text: string,
  hits: boolean,
  mentions: ChatMentionsValue | null = null,
  plain = false,
): Tok[] {
  const out: Tok[] = [];
  const push = (tok: Tok) => {
    const prev = out[out.length - 1];
    if (plain && !tok.c && prev && !prev.c) prev.t += tok.t;
    else out.push(tok);
  };
  let last = 0,
    m: RegExpExecArray | null;
  const { re: full, plainRe, at } = matcher(mentions);
  const base = plain ? plainRe : full;
  const re = new RegExp(base.source, base.flags);
  while ((m = re.exec(text))) {
    if (m.index > last) push({ t: text.slice(last, m.index), c: '' });
    let c = '';
    let user: string | undefined;
    if (m[1]) c = 'll-hi-url';
    else if (plain) c = '';
    else if (m[2]) {
      const hit = at?.test(m[2]) ?? false;
      c = 'll-hi-at' + (hits && hit ? ' ll-hi-hit' : '');
      // 能点：像用户名，前面不是字母数字下划线（不是邮箱），而且不是提到助手的（不论是谁在说，提到她自己的 @ 都不能点）
      if (!hit) user = mentionUsername(m[2], text[m.index - 1]) ?? undefined;
    } else if (m[3]) c = 'll-hi-q';
    else if (m[4]) c = hits ? 'll-hi-hit' : '';
    else if (m[5]) c = 'll-hi-num';
    push(user ? { t: m[0], c, user } : { t: m[0], c });
    last = m.index + m[0].length;
  }
  if (last < text.length) push({ t: text.slice(last), c: '' });
  return out;
}
/* plain：只认网址（做成能点的链接），别的高亮都不要（@提及、引号里的话、提到她、数字）：她发出的文件的说明文字用，hits 在这种用法里没有用。
   links：认出的网址是不是做成能点的链接（默认是；已经在链接里面的文字不能再嵌一层链接，传 false）。
   网址末尾紧跟的标点不算网址；不是 http、https 的（认不出来的）当普通文字。
   fresh：逐字输出时这段文字末尾刚出现的字（Typed.tsx），各包一个落下的 span，其余不变；高亮的外壳（网址、@、引号）照常 */
export const Hl = memo(function Hl({
  text,
  hits,
  links = true,
  plain = false,
  fresh,
}: {
  text: string;
  hits: boolean;
  links?: boolean;
  plain?: boolean;
  fresh?: readonly Batch[];
}) {
  const mentions = useContext(ChatMentions); // 名字、唤醒词变了（context 的值换了）要重新高亮
  const mentionLink = useContext(ChatMentionLink); // 用的项目要画能点的 @ 时给的函数；没给就只是高亮
  const cuts = fresh?.length ? makeCuts(cpLen(text), fresh) : null;
  let pos = 0; // 已经处理到第几个字，按文字的顺序往后数
  const piece = (str: string): ReactNode => {
    if (!cuts) return str;
    const from = pos;
    pos += cpLen(str);
    return freshNodes(str, from, cuts);
  };
  return (
    <>
      {hlTokens(text, hits, mentions, plain).map((x, i) => {
        if (x.c === 'll-hi-url') {
          const [url, tail] = splitUrlTail(x.t);
          const href = links ? linkHref(url) : null;
          if (href)
            return (
              <Fragment key={i}>
                <Link href={href} variant="auto" className="ll-hi-url">
                  {piece(url)}
                </Link>
                {piece(tail)}
              </Fragment>
            );
          return <Fragment key={i}>{piece(x.t)}</Fragment>;
        }
        if (x.user && mentionLink)
          return (
            <Fragment key={i}>
              {mentionLink({ username: x.user, className: x.c, children: piece(x.t) })}
            </Fragment>
          );
        return x.c ? (
          <span key={i} className={x.c}>
            {piece(x.t)}
          </span>
        ) : (
          <Fragment key={i}>{piece(x.t)}</Fragment>
        );
      })}
    </>
  );
});
