import { memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import { Empty } from '@luoli/ui/controls';
import { ChatBubble } from '@luoli/ui/chat';
import type { ChatRole, ChatSide } from '@luoli/ui/chat';
import type { LogItem } from '@luoli/ui/scroll';
import { EventLine } from '../../components/EventLine';
import { LogLink } from '../../components/LogLink';
import { PersonAvatar } from '../../components/Profile';
import { partsOfRow } from '../../model/bubble';
import { useImageOpener } from '../../model/open-image';
import { eventOf } from '../../model/events';
import { authorOf } from '../../model/parts';
import { quotesOf } from '../../model/quote';
import type { MsgRow } from '../../model/types';
import { useAssistantName } from '../../model/who';

/* 会话的消息的零件：桌面卡片里的时间线和全屏的时间线（Timeline.tsx）用同一套：
   气泡、事件行、引用行、文件块（库的气泡、components/EventLine）、群友的头像和「以下是新消息」的分隔线都在这里；样式在 styles/log-parts.css。
   - 人（群里的、网页会话里的，都一样）的气泡靠左，洛璃的靠右；人的头像（28）在气泡左边留出的一条里，同一个人连着说的只有第一条带头像和名字；
   - 两处只差外面那一层：留白的宽度、滚不滚、淡出的边。 */

type Who = { id: string; name: string } | null;

/** 一条消息的发言人：只有人说的（不是洛璃、不是事件）有，其余是 null */
export function peerOf(row: MsgRow): Who {
  if (row.role === 'assistant' || eventOf(row)) return null;
  const a = authorOf(row);
  return a ? { id: a.id ?? '', name: a.name ?? '' } : { id: '', name: '' };
}

/** 一条消息：群友的带头像（head 为真时）；事件是居中的一行 */
export const LogMsg = memo(function LogMsg({
  row,
  who,
  convId,
  platform,
  head,
  isNew,
  failReason,
  spare,
}: {
  row: MsgRow;
  who: Who;
  /** 会话的编号：点头像弹出的资料卡里的统计按它算 */
  convId: string;
  /** 会话的平台：发言人的头像按它和发言人的 id 找 */
  platform?: string;
  /** 带头像和名字（群友连着说的第一条） */
  head: boolean;
  isNew: boolean;
  /** 出错的回复的原因（服务推来的那一句，replyInfo 记着；由上一层算好传进来，memo 才跟着它变） */
  failReason?: string;
  /** 不带头像时也画着、看不见：旁边的消息移出、放回时它淡进淡出（styles/gone.css） */
  spare?: boolean;
}) {
  const luoli = useAssistantName();
  const openImage = useImageOpener(row, platform);
  const meta = row.message.metadata;
  // 转发自、回复了哪一条：气泡最上面的引用行（没有时是 undefined；消息的 metadata 不变就不重算）
  const quotes = useMemo(() => quotesOf(meta, luoli), [meta, luoli]);
  // 事件（任务到点）：居中的一行灰字，不是气泡；不能按「没有发言人」认，网页会话里发言人也没有 uid
  if (eventOf(row))
    return (
      <div className="lm" data-kind="event">
        <EventLine row={row} isNew={isNew} />
      </div>
    );
  const isA = row.role === 'assistant';
  /* 人在左，洛璃在右（网页会话里才是自己在右，见 chat/items.tsx） */
  const role: ChatRole = isA ? 'assistant' : 'other';
  const side: ChatSide = isA ? 'end' : 'start';
  const author = authorOf(row);
  return (
    <div className="lm" data-side={side} data-cont={who && !head ? '' : undefined}>
      {who && (head || spare) && (
        <PersonAvatar
          className="lm-av"
          convId={convId}
          platform={platform ?? ''}
          who={who}
          username={author?.username}
        />
      )}
      <ChatBubble
        role={role}
        side={side}
        name={isA ? luoli : (author?.name ?? '')}
        colorKey={author?.id || author?.name || ''}
        at={Date.parse(row.createdAt)}
        parts={partsOfRow(row)}
        quotes={quotes}
        aborted={meta?.aborted}
        failed={meta?.failed}
        failReason={failReason}
        abortMark="（已中止）"
        isNew={isNew}
        onOpenImage={openImage}
        below={
          meta?.failed ? (
            <div className="lm-log">
              <LogLink replyId={row.id} />
            </div>
          ) : undefined
        }
      />
    </div>
  );
});

/** 没有内容时的一块：居中的一句话（Empty），也是主栏的滚动区（栏头盖在上面）。不写 title 时什么也不画（连不上、还没取到的时候）。
    全屏的主栏和桌面卡片里（窗格）共用 */
export function LogNote({
  label,
  title,
  action,
  children,
  host = 'full',
}: {
  label: string;
  title?: string;
  action?: ReactNode;
  children?: ReactNode;
  /** 放在哪：全屏的主栏里（栏的滚动区），还是桌面卡片的窗格里（窗格的滚动区） */
  host?: 'card' | 'full';
}) {
  return (
    <div
      className={host === 'card' ? 'll-pane-sc lm-note' : 'll-col-scroll lm-note'}
      data-under-head={host === 'full' ? '' : undefined}
      role="log"
      aria-label={label}
    >
      {title && (
        <Empty title={title} action={action}>
          {children}
        </Empty>
      )}
    </div>
  );
}

/** 「以下是新消息」的条目（网页会话和别的会话的时间线共用）：金色的字，两边各一道淡金的线 */
export const newDivider = (): LogItem => ({
  key: 'new-divider',
  est: 40,
  node: (
    <div className="lm-new">
      <span>以下是新消息</span>
    </div>
  ),
});
