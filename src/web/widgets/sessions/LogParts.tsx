import { memo, useMemo } from 'react';
import type { ReactNode } from 'react';
import { ChatBubble, ChatTyping } from '@luoli/ui/chat';
import { Empty } from '@luoli/ui/controls';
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

/* 网页会话以外的一条消息：人的靠左，洛璃的靠右。网页会话里反过来，见 chat/items.tsx。样式在 styles/log-parts.css */

/** 消息里的发言人：不是人说的（洛璃、事件）是 undefined */
export function peerOf(row: MsgRow): { id: string; name: string } | undefined {
  if (row.role === 'assistant' || eventOf(row)) return undefined;
  const a = authorOf(row);
  return { id: a?.id ?? '', name: a?.name ?? '' };
}

export const LogMsg = memo(function LogMsg({
  row,
  convId,
  platform,
  named,
  head,
  isNew,
  failReason,
  spare,
}: {
  row: MsgRow;
  convId: string;
  platform: string;
  named: boolean;
  /** 带头像、名字和时间：同一个人连着说的第一条 */
  head: boolean;
  isNew: boolean;
  /** 出错的回复的原因，服务推来的那一句 */
  failReason?: string;
  /** 不带头像时也画着、看不见：旁边的消息移出、放回时它淡进淡出（styles/gone.css） */
  spare?: boolean;
}) {
  const luoli = useAssistantName();
  const openImage = useImageOpener(row, platform);
  const meta = row.message.metadata;
  const quotes = useMemo(() => quotesOf(meta, luoli), [meta, luoli]);
  if (eventOf(row))
    return (
      <div className="lm">
        <EventLine row={row} isNew={isNew} />
      </div>
    );
  const who = peerOf(row);
  return (
    <div className="lm" data-cont={who && !head ? '' : undefined}>
      {named && who && (head || spare) && (
        <PersonAvatar
          className="lm-av"
          convId={convId}
          platform={platform}
          who={who}
          username={authorOf(row)?.username}
        />
      )}
      <ChatBubble
        role={who ? 'other' : 'assistant'}
        side={who ? 'start' : 'end'}
        name={named ? (who ? who.name : luoli) : undefined}
        at={Date.parse(row.createdAt)}
        parts={partsOfRow(row)}
        quotes={quotes}
        aborted={meta?.aborted}
        failed={meta?.failed}
        failReason={failReason}
        abortMark="（已中止）"
        isNew={isNew}
        onOpenImage={openImage}
        below={meta?.failed && <LogLink replyId={row.id} />}
      />
    </div>
  );
});

/** 洛璃正在回复、还没写进历史：三个点 */
export function LogTyping({ named }: { named: boolean }) {
  const luoli = useAssistantName();
  return (
    <div className="lm">
      <ChatTyping side="end" name={named ? luoli : undefined} />
    </div>
  );
}

/** 没有内容时的一块：居中的一句话，也是滚动区。不写 title 时什么也不画（连不上、还没取到的时候） */
export function LogNote({
  label,
  title,
  action,
  children,
  host = 'col',
  wait,
}: {
  label: string;
  title?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
  /** 放在哪：栏里（库的 Col），还是窗格里（库的 Pane） */
  host?: 'pane' | 'col';
  /** 正在取：过一会儿还没好才出现，免得闪一下 */
  wait?: boolean;
}) {
  return (
    <div
      className={host === 'pane' ? 'll-pane-sc lm-note' : 'll-col-scroll lm-note'}
      data-under-head={host === 'col' ? '' : undefined}
      data-wait={wait ? '' : undefined}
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
