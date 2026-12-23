import { useRef } from 'react';
import type { RefObject } from 'react';
import { Avatar, IconButton } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import { IconPlus } from '@luoli/ui/icons';
import { jumpToBottom } from '../../components/JumpDown';
import type { Conversation } from '../../model/types';
import { ChatInput } from '../chat/ChatInput';
import { startedFrom } from '../chat/chatCore';
import { ConvProfileAvatar } from '../../components/Profile';
import { KindTag } from '../../components/ConvName';
import { convNameOf } from '../../model/conv-kind';
import { newConv } from './sessionsState';

/* 当前会话那一块里卡片和全屏共用的几样：「新对话」钮、标题行（头像、标题、种类）、输入区、「到底部」钮的点击。 */

/** 点「新对话」：右边换成一个空的新对话，输入框得到焦点（发出第一句才建会话）。id 是输入框的 id（卡片和全屏各一个） */
export function startNewChat(id: string) {
  newConv();
  setTimeout(() => document.getElementById(id)?.focus());
}

/** 卡片标题栏上的「新对话」钮 */
export function NewChatButton({ id }: { id: string }) {
  return (
    <IconButton size="sm" title="新对话" aria-label="新对话" onClick={() => startNewChat(id)}>
      <IconPlus />
    </IconButton>
  );
}

/** 标题行里的名字；写新对话时（conv 是 null）是「新对话」，旁边的标识是「网页」 */
export const headNameOf = (conv: Conversation | undefined) =>
  conv ? convNameOf(conv.title, conv.kind) : '新对话';
export function ConvHeadTitle({ conv, isNew }: { conv: Conversation | undefined; isNew: boolean }) {
  return (
    <>
      {conv ? (
        <ConvProfileAvatar conv={conv} size={22} />
      ) : (
        isNew && <Avatar size={22} name="新对话" color={colorOf('new-conv')} aria-hidden="true" />
      )}
      <h3 className="dk-pv-name" title={conv && headNameOf(conv)}>
        {headNameOf(conv)}
      </h3>
      {(conv || isNew) && <KindTag kind={conv?.kind ?? 'web'} title={conv?.title} />}
    </>
  );
}

/** 输入框的键：换会话就重建（草稿按会话分开）；唯一的例外是新对话发出第一句、服务把会话建好切过来：
    输入框接着用，它还握着焦点，接着打的字要进输入框（带过去的字见 chat/chatCore.ts 的 carryNewDraft） */
function useInputKey(cur: string | null) {
  const s = useRef({ cur, n: 0 });
  if (s.current.cur !== cur) {
    const created = s.current.cur === null && cur !== null && !!startedFrom(cur);
    s.current = { cur, n: created ? s.current.n : s.current.n + 1 };
  }
  return 'input-' + s.current.n;
}

/** 这个会话有没有输入区：网页会话和还没建的新对话有；Telegram、命令行的会话只看，没有 */
export const hasInput = (conv: Conversation | undefined, isNew: boolean) =>
  isNew || conv?.platform === 'web';

/** 输入区（网页会话、新对话）；别的会话没有，返回 null。同一个输入区卡片和全屏都用，打了一半的字、待发的图片按会话分，两边共用 */
export function ConvInput({
  conv,
  isNew,
  id,
  className,
}: {
  conv: Conversation | undefined;
  isNew: boolean;
  id: string;
  className?: string;
}) {
  const cur = isNew ? null : (conv?.id ?? null);
  const key = useInputKey(cur);
  if (!hasInput(conv, isNew)) return null;
  return <ChatInput key={key} convId={cur} id={id} className={className} />;
}

/** 容器里的时间线（滚动区） */
export const logOf = (wrap: RefObject<HTMLElement | null>) =>
  wrap.current?.querySelector<HTMLElement>('.ll-vlog') ?? null;

/** 「到底部」钮的点击：时间线滚到底。离底近的平滑滚过去，远的先跳到离底一屏的地方（components/jump-rules.ts） */
export function jumpClickOf(wrap: RefObject<HTMLElement | null>) {
  return () => {
    const el = logOf(wrap);
    if (el) jumpToBottom(el);
  };
}
