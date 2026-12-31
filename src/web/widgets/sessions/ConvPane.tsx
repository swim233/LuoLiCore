import { useRef } from 'react';
import type { RefObject } from 'react';
import { colorOf } from '@luoli/ui/chat';
import { Avatar } from '@luoli/ui/controls';
import { jumpToBottom } from '../../components/JumpDown';
import { KindTag } from '../../components/ConvName';
import { useNow } from '../../lib/now';
import { convNameOf } from '../../model/conv-kind';
import { db } from '../../model/db';
import { useBusRev } from '../../model/rev';
import { status } from '../../model/status';
import type { Conversation } from '../../model/types';
import { toggleInfo } from '../../state/actions';
import { ChatInput } from '../chat/ChatInput';
import { startedFrom } from '../chat/chatCore';
import { lastReplyIn } from '../related/last-reply';
import { convSub } from './conv-rules';
import { CHAT_INPUT_ID, focusLog } from './focus';
import { newConv } from './sessionsState';

/* 中间的对话的零件：标题、输入区、「回到最新」的点击 */

/** 点「新对话」：中间换成一个空的新对话，输入框得到焦点。发出第一句才建会话 */
export function startNewChat() {
  newConv();
  setTimeout(() => document.getElementById(CHAT_INPUT_ID)?.focus({ preventScroll: true }));
}

/** 会话名下面的一行，写什么见 conv-rules.ts 的 convSub */
function ConvSub({ conv }: { conv: Conversation }) {
  useBusRev(['message', 'conv:messages', 'conv:update', 'status', 'reply:end', 'data:reset']);
  /* 过了零点，时间前面要多出「昨天」 */
  const now = useNow(60_000, { wake: true });
  const state = status.conv.get(conv.id)?.state;
  const known = db.msgInfo.get(conv.id)?.state === 'ready';
  return (
    <small className="ch-sub" data-live={state}>
      {convSub({ state, last: lastReplyIn(conv), known }, now)}
    </small>
  );
}

/** 名字、种类和下面一行；不写 conv 是新对话 */
export function ConvNames({ conv }: { conv?: Conversation }) {
  const name = headNameOf(conv);
  return (
    <span className="ch-main">
      <span className="ch-line">
        <b className="ch-name" title={conv && name}>
          {name}
        </b>
        <KindTag kind={conv?.kind ?? 'web'} title={conv?.title} />
      </span>
      {conv && <ConvSub conv={conv} />}
    </span>
  );
}
const headNameOf = (conv?: Conversation) => (conv ? convNameOf(conv.title, conv.kind) : '新对话');

export const ConvFace = ({ conv }: { conv?: Conversation }) => (
  <Avatar
    size={38}
    name={headNameOf(conv)}
    src={conv?.avatar}
    mark={conv?.kind === 'cli' ? '>_' : undefined}
    color={colorOf(conv?.id ?? 'new-conv')}
    aria-hidden="true"
  />
);

/** 对话的标题。整块是一个钮，点了右列换成这个会话的资料；新对话还没有资料，不能点 */
export function ConvHeadTitle({ conv, info }: { conv?: Conversation; info: boolean }) {
  const inner = (
    <>
      <ConvFace conv={conv} />
      <ConvNames conv={conv} />
    </>
  );
  if (!conv) return <div className="ch-id">{inner}</div>;
  return (
    <button type="button" className="ch-id" aria-expanded={info} onClick={() => toggleInfo()}>
      {inner}
    </button>
  );
}

/** 换会话就变的键，输入框、换会话的动画用。唯一的例外是新对话发出第一句、服务把会话建好切过来：还是同一个对话，
    输入框接着用，它还握着焦点，接着打的字要进输入框（带过去的字见 chat/chatCore.ts 的 carryNewDraft） */
export function useConvSlot(cur: string | null) {
  const s = useRef({ cur, n: 0 });
  if (s.current.cur !== cur) {
    const created = s.current.cur === null && cur !== null && !!startedFrom(cur);
    s.current = { cur, n: created ? s.current.n : s.current.n + 1 };
  }
  return String(s.current.n);
}

const SPEAK_IN: Record<string, string | undefined> = { telegram: 'Telegram', cli: 'CLI' };

/** 输入区。别的平台的会话只能看，写一句在哪里发言；种类是「其他」的不知道在哪，什么都没有。slot 是 useConvSlot 给的 */
export function ConvInput({ conv, slot }: { conv?: Conversation; slot: string }) {
  if (!conv || conv.platform === 'web')
    return <ChatInput key={slot} convId={conv?.id ?? null} id={CHAT_INPUT_ID} />;
  const where = SPEAK_IN[conv.platform];
  return where ? <div className="cf-ro ll-face">此会话仅可在 {where} 中发言</div> : null;
}

/** 容器里的时间线（滚动区） */
export const logOf = (wrap: RefObject<HTMLElement | null>) =>
  wrap.current?.querySelector<HTMLElement>('.ll-vlog') ?? null;

/** 「回到最新」的点击。到了以后这颗钮藏起来，焦点给对话那一块 */
export const jumpClickOf = (wrap: RefObject<HTMLElement | null>) => () => {
  const el = logOf(wrap);
  if (!el) return;
  jumpToBottom(el);
  focusLog();
};
