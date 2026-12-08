import type { ChatQuote } from '@luoli/ui/chat';
import { formatTimeAt } from '@luoli/ui/controls';
import type { MsgRow } from './types';

/* 转发自哪里、回复了哪一条（ADR-0020）：用户消息的 metadata.forward、metadata.replyTo，面板标出来的两处
   - 会话的时间线：气泡最上面的引用行（库的 ChatBubble 的 quotes，字在这里算好）；
   - 「此刻」的终端：人说的话那一行，名字后面一小段淡的字（只写名称，不写时间和内容）。
   界面上的字都集中在 QUOTE_TEXT。 */
export const QUOTE_TEXT = {
  /** 转发：「转发自 某频道 · 12-01 10:00」 */
  forward: (name: string, time: string) => `转发自 ${name} · ${time}`,
  /** 回复：名称前面的字 */
  reply: '回复',
  /** 被回复的消息在别的聊天里：接在名称后面 */
  external: '（其他聊天）',
  /** 「此刻」里的短写法：只有名称 */
  forwardShort: (name: string) => `转发自 ${name}`,
  replyShort: (name: string) => `回复 ${name}`,
};

type Meta = MsgRow['message']['metadata'];
/** 消息 metadata 里和引用有关的两样 */
export type QuoteMeta = Pick<NonNullable<Meta>, 'forward' | 'replyTo'>;

/** 取出这两样；都没有是 undefined（「此刻」的行上存着它，显示时再用当时的助手名算标记） */
export function quoteMetaOf(meta: Meta): QuoteMeta | undefined {
  return meta?.forward || meta?.replyTo
    ? { forward: meta.forward, replyTo: meta.replyTo }
    : undefined;
}

/** 一条消息气泡里最上面的引用行：转发在上、回复在下；两样都没有时是 undefined（不是空数组，传给气泡的值保持不变） */
export function quotesOf(
  meta: QuoteMeta | undefined,
  assistantName: string,
  time: (ms: number) => string = (ms) => formatTimeAt(ms),
): ChatQuote[] | undefined {
  const out: ChatQuote[] = [];
  const f = meta?.forward;
  if (f)
    out.push({ kind: 'forward', text: QUOTE_TEXT.forward(f.name, time(Date.parse(f.createdAt))) });
  const r = meta?.replyTo;
  if (r)
    out.push({
      kind: 'reply',
      label: QUOTE_TEXT.reply,
      name: r.assistant ? assistantName : r.name,
      ...(r.assistant ? { assistant: true } : { colorKey: r.uid || r.name }),
      ...(r.external ? { note: QUOTE_TEXT.external } : {}),
      ...(r.text ? { text: r.text } : {}),
    });
  return out.length ? out : undefined;
}

/** 「此刻」里这条消息的标记：「转发自 某频道」「回复 小明」，两样都有时用 · 隔开；都没有是 undefined */
export function markOf(meta: QuoteMeta | undefined, assistantName: string): string | undefined {
  const out: string[] = [];
  if (meta?.forward) out.push(QUOTE_TEXT.forwardShort(meta.forward.name));
  const r = meta?.replyTo;
  if (r) out.push(QUOTE_TEXT.replyShort(r.assistant ? assistantName : r.name));
  return out.length ? out.join(' · ') : undefined;
}
