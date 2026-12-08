import { memo, useMemo } from 'react';
import { Avatar, formatTime } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import type { ChatRole, ChatSide } from '@luoli/ui/chat';
import { MsgBubble } from '../../components/Bubble';
import { EventLine } from '../../components/EventLine';
import { partsOfRow } from '../../model/bubble';
import { eventOf } from '../../model/events';
import { authorOf } from '../../model/parts';
import { quotesOf } from '../../model/quote';
import type { MsgRow } from '../../model/types';
import { useAssistantName } from '../../model/who';

/* 会话的消息的零件：桌面卡片右边的预览（PreviewLog.tsx，只读、不能滚）和全屏的时间线（Timeline.tsx，能滚）用同一套：
   气泡、事件行、引用行、文件块（库的气泡、components/EventLine）、群友的头像和「以下是新消息」的分隔线都在这里；样式在 styles/log-parts.css。
   - 群友的气泡靠左、洛璃和自己的靠右；群友的头像（28）在气泡左边留出的一条里，同一个人连着说的只有第一条带头像和名字；
   - 两处只差外面那一层：留白的宽度、滚不滚、淡出的边。 */

export type Who = { id: string; name: string } | null;

/** 一条消息的发言人：只有群友的（不是洛璃、不是事件，也不是网页会话里自己的）有，其余是 null */
export function peerOf(row: MsgRow, web: boolean): Who {
  if (row.role === 'assistant' || eventOf(row) || web) return null;
  const a = authorOf(row);
  return a ? { id: a.id ?? '', name: a.name ?? '' } : { id: '', name: '' };
}

/** 一条消息：群友的带头像（head 为真时）；事件是居中的一行 */
export const LogMsg = memo(function LogMsg({
  row,
  web,
  who,
  head,
  isNew,
  failReason,
}: {
  row: MsgRow;
  web: boolean;
  who: Who;
  /** 带头像和名字（群友连着说的第一条） */
  head: boolean;
  isNew: boolean;
  /** 出错的回复的原因（服务推来的那一句，replyInfo 记着；由上一层算好传进来，memo 才跟着它变） */
  failReason?: string;
}) {
  const luoli = useAssistantName();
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
  /* 群友在左，自己和洛璃在右 */
  const role: ChatRole = isA ? 'assistant' : web ? 'self' : 'other';
  const side: ChatSide = isA || web ? 'end' : 'start';
  const author = authorOf(row);
  return (
    <div className="lm" data-side={side} data-cont={who && !head ? '' : undefined}>
      {who && head && (
        <Avatar
          className="lm-av"
          size={28}
          name={who.name}
          color={colorOf(who.id || who.name)}
          aria-hidden="true"
        />
      )}
      <MsgBubble
        role={role}
        side={side}
        name={isA ? luoli : (author?.name ?? '')}
        colorKey={author?.id || author?.name || ''}
        label={formatTime(Date.parse(row.createdAt))}
        parts={partsOfRow(row)}
        quotes={quotes}
        aborted={meta?.aborted}
        failed={meta?.failed}
        failReason={failReason}
        abortMark={web ? '（已中止）' : '（回复被中止）'}
        isNew={isNew}
      />
    </div>
  );
});

/** 「以下是新消息」：金色的字，两边各一道淡金的线 */
export function LogNew() {
  return (
    <div className="lm-new">
      <span>以下是新消息</span>
    </div>
  );
}
