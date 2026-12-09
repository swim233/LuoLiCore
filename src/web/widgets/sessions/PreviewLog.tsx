import { useEffect, useRef } from 'react';
import { Button, Empty } from '@luoli/ui/controls';
import { RetryButton } from '../../components/ReadFailed';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { useClipTop } from '../../lib/clip-top';
import { usePushUp } from '../../lib/push-up';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { replyInfo } from '../../model/replyInfo';
import { getSource } from '../../model/source';
import { LogMsg, LogNew, peerOf } from './LogParts';
import { headOf, previewEntries } from './preview-rules';

/* 「会话」卡片右边预览里的消息：最近的几条，只读、不能滚，贴着底往上排（上边缘淡出在样式里，styles/card-sessions.css）。
   气泡、事件行、引用行、文件块、头像、「以下是新消息」用的是全屏时间线同一套零件（LogParts.tsx）；这里自己排：
   - 已读位置之后的第一条前面画「以下是新消息」（preview-rules.ts 的 previewEntries）；
   - 新来的消息淡入、整排往上推一下；打开时已有的、重连补进来的不放。
   看预览不算已读：这里不报「看过」，已读照旧只在全屏的时间线滚到最底下时前进。 */

function Note({ title, children }: { title?: string; children?: React.ReactNode }) {
  return (
    <div className="dk-pv-note">
      {title && (
        <Empty flat title={title}>
          {children}
        </Empty>
      )}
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
  // 连不上、消息又没取到过：和取失败同一种写法，「重试」等于「立即重连」（连上后消息自己会取）
  if (phase === 'down' && info?.state !== 'ready')
    return (
      <Note title="这个会话的消息没取到">
        <RetryButton />
      </Note>
    );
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
  const entries = previewEntries(rows, {
    readSeq: conv.readSeq,
    unread: conv.unread,
    hasMore: info.hasMore,
  });
  const msgs = entries.flatMap((e) => (e.kind === 'row' ? [e.row] : []));
  const whos = msgs.map((r) => peerOf(r));
  const heads = headOf(whos.map((w) => (w ? w.id || w.name : null)));
  const now = Date.now();
  let i = 0;
  return (
    <div className="dk-pv-log" role="log" aria-label="最近的消息" ref={box}>
      <div className="dk-pv-list" ref={list}>
        {entries.map((e) => {
          if (e.kind === 'new') return <LogNew key="new" />;
          const k = i++;
          const row = e.row;
          return (
            <LogMsg
              key={row.id}
              row={row}
              who={whos[k]}
              platform={conv.platform}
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
