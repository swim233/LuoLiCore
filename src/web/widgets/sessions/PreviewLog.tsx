import { memo, useEffect, useMemo, useRef } from 'react';
import { Avatar, Button, Empty } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import type { ChatRole, ChatSide } from '@luoli/ui/chat';
import { MsgBubble } from '../../components/Bubble';
import { EventLine } from '../../components/EventLine';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { useClipTop } from '../../lib/clip-top';
import { usePushUp } from '../../lib/push-up';
import { fmtDay } from '../../lib/util';
import { partsOfRow } from '../../model/bubble';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { useLinkPhase } from '../../model/link';
import { authorOf } from '../../model/parts';
import { quotesOf } from '../../model/quote';
import { useBusRev } from '../../model/rev';
import { replyInfo } from '../../model/replyInfo';
import { getSource } from '../../model/source';
import type { MsgRow } from '../../model/types';
import { useAssistantName } from '../../model/who';
import { headOf, previewEntries } from './preview-rules';

/* 「会话」卡片右边预览里的消息：最近的几条，只读、不能滚，贴着底往上排（上边缘淡出在样式里，styles/card-sessions.css）。
   气泡、事件行、引用行、文件块用的是全屏时间线同一套零件（库的气泡、components/EventLine）；这里自己排：
   - 群友的气泡靠左、洛璃和自己的靠右；群友的头像（28）在气泡左边留出的一条里，同一个人连着说的只有第一条带头像和名字；
   - 已读位置之后的第一条前面画「以下是新消息」（preview-rules.ts 的 previewEntries）；
   - 新来的消息淡入、整排往上推一下；打开时已有的、重连补进来的不放。
   看预览不算已读：这里不报「看过」，已读照旧只在全屏的时间线滚到最底下时前进。 */

type Who = { id: string; name: string } | null;

/** 一条消息的发言人：只有群友的（不是洛璃、不是事件，也不是网页会话里自己的）有，其余是 null */
function peerOf(row: MsgRow, web: boolean): Who {
  if (row.role === 'assistant' || eventOf(row) || web) return null;
  const a = authorOf(row);
  return a ? { id: a.id ?? '', name: a.name ?? '' } : { id: '', name: '' };
}

const PreviewMsg = memo(function PreviewMsg({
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
  failReason?: string;
}) {
  const luoli = useAssistantName();
  const meta = row.message.metadata;
  const quotes = useMemo(() => quotesOf(meta, luoli), [meta, luoli]);
  if (eventOf(row))
    return (
      <div className="dk-pv-msg" data-kind="event">
        <EventLine row={row} isNew={isNew} />
      </div>
    );
  const isA = row.role === 'assistant';
  const role: ChatRole = isA ? 'assistant' : web ? 'self' : 'other';
  const side: ChatSide = isA || web ? 'end' : 'start';
  const author = authorOf(row);
  return (
    <div className="dk-pv-msg" data-side={side} data-cont={who && !head ? '' : undefined}>
      {who && head && (
        <Avatar
          className="dk-pv-av"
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
        label={fmtDay(Date.parse(row.createdAt))}
        parts={partsOfRow(row)}
        quotes={quotes}
        aborted={meta?.aborted}
        failed={meta?.failed}
        failReason={failReason}
        abortMark="（回复被中止）"
        isNew={isNew}
      />
    </div>
  );
});

function Note({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="dk-pv-note">
      <Empty flat title={title}>
        {children}
      </Empty>
    </div>
  );
}

export function PreviewLog({ convId }: { convId: string }) {
  useBusRev([
    'message',
    'conv:messages',
    'conv:update',
    'conv:remove',
    'reply:end',
    'reply:abort',
    'reply:error',
    'data:reset',
    'link',
  ]);
  const phase = useLinkPhase();
  const conv = db.conv(convId);
  const info = db.msgInfo.get(convId);
  const hasInfo = !!info;
  /* 打开会话：取最近一批消息（只取，不标已读）。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);
  const resetKey = info ? `${convId}:${info.token}` : null;
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = info?.state === 'ready' ? db.msgs(convId) : [];
  usePushUp(list, resetKey ?? '', rows.length);
  useClipTop(box, list, 40, true);
  if (!conv) return <Note title="没有选中的会话" />;
  if (phase === 'down' && info?.state !== 'ready')
    return <Note title="与核心服务的连接中断">自动重连中</Note>;
  if (!info || info.state === 'loading') return <Note title="加载中…" />;
  if (info.state === 'error')
    return (
      <Note title="这个会话的消息没取到">
        <Button size="sm" onClick={() => getSource().openConversation(convId)}>
          重试
        </Button>
      </Note>
    );
  if (!rows.length) return <Note title="还没有消息" />;
  if (seen.current.key !== resetKey)
    seen.current = openFresh(
      resetKey,
      rows.map((r) => r.id),
      rows[0]?.seq ?? 0,
    );
  const web = conv.platform === 'web';
  const entries = previewEntries(rows, {
    readSeq: conv.readSeq,
    unread: conv.unread,
    hasMore: info.hasMore,
  });
  const msgs = entries.flatMap((e) => (e.kind === 'row' ? [e.row] : []));
  const whos = msgs.map((r) => peerOf(r, web));
  const heads = headOf(whos.map((w) => (w ? w.id || w.name : null)));
  const now = Date.now();
  let i = 0;
  return (
    <div className="dk-pv-log" role="log" aria-label="最近的消息" ref={box}>
      <div className="dk-pv-list" ref={list}>
        {entries.map((e) => {
          if (e.kind === 'new')
            return (
              <div className="dk-pv-new" key="new">
                <span>以下是新消息</span>
              </div>
            );
          const k = i++;
          const row = e.row;
          return (
            <PreviewMsg
              key={row.id}
              row={row}
              web={web}
              who={whos[k]}
              head={heads[k]}
              isNew={isFresh(seen.current, row.id, row.seq > seen.current.minSeq, now)}
              failReason={
                row.role === 'assistant' && row.message.metadata?.failed
                  ? replyInfo.failureOfRow(convId, row.id)
                  : undefined
              }
            />
          );
        })}
      </div>
    </div>
  );
}
