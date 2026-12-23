import { memo } from 'react';
import { Chat, useChat } from '@ai-sdk/react';
import { ChatBubble } from '@luoli/ui/chat';
import { EventLine } from '../../components/EventLine';
import { LogLink } from '../../components/LogLink';
import type { LogItem } from '@luoli/ui/scroll';
import { Button, Empty } from '@luoli/ui/controls';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { partsOfChat, partsOfRow } from '../../model/bubble';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { useImageOpener } from '../../model/open-image';
import { authorOf } from '../../model/parts';
import { useBusRev } from '../../model/rev';
import { replyInfo } from '../../model/replyInfo';
import type { MsgRow, Segment } from '../../model/types';
import { useAssistantName, useWebAuthor } from '../../model/who';
import type { ChatMessage } from '../../../server/types';
import { newDivider } from '../sessions/LogParts';
import { SegView, TypingView } from '../sessions/SegView';
import { stardustAt } from '../now/stardust';
import {
  awaitingReply,
  flightKey,
  flightsOf,
  hasOpenFlight,
  isBusy,
  retryChat,
  retryIsDenied,
} from './chatCore';
import type { Req } from './chatCore';
import { placeSlots } from './place';

/* 网页会话里的消息怎么画：自己的气泡、洛璃的回复（历史里的行、正在逐字出的回复、两者之间换手）、刚发出还没有历史行的那条、「重试」、会话开始的分隔线，
   以及把它们按先后排成一串条目（chatItems）。「会话」的时间线（sessions/Timeline.tsx）里，网页会话用这一套（自己在右、洛璃在左），卡片和全屏一样。 */

/* 输入框还没有任何对话时（新对话）用的占位：没有消息的 Chat */
const NO_CHAT = new Chat<ChatMessage>({ messages: [] });

/** 出错的回复下面的一行：「原因：…」（服务推来的那一句，没有就不出）、「重试」（让洛璃对着同样的历史再回复一次，不用重新打字；
    只在最后一条是出错的回复、没有在生成时有）和「查看日志」（知道回复 id 时有）。三样都没有时没有这一行 */
function ReplyErr({
  convId,
  lastSeq,
  reason,
  retry,
  replyId,
}: {
  convId: string;
  lastSeq: number;
  reason?: string;
  retry: boolean;
  replyId?: string;
}) {
  return (
    <div className="cx-err">
      {reason && <span title={reason}>{'原因：' + reason}</span>}
      {retry && (
        <Button
          size="sm"
          onClick={() => {
            if (!isBusy(convId)) retryChat(convId);
          }}
          data-seq={lastSeq}
        >
          重试
        </Button>
      )}
      {replyId && <LogLink replyId={replyId} />}
    </div>
  );
}

/** 用户（自己）的一条消息：名字取这条消息自己存的发言人（和时间线一样，以后改了 LUOLI_WEB_NAME，旧消息照旧）；
    生成中发的、还没被回复看到的标「排队中」 */
const UserBubble = memo(function UserBubble({
  row,
  queued,
  isNew,
}: {
  row: MsgRow;
  queued: boolean;
  isNew: boolean;
}) {
  const me = useWebAuthor();
  const who = authorOf(row);
  const openImage = useImageOpener(row, 'web');
  return (
    <ChatBubble
      role="self"
      side="end"
      name={who?.name ?? me}
      colorKey={who?.id || who?.name || me}
      at={Date.parse(row.createdAt)}
      queued={queued}
      parts={partsOfRow(row)}
      abortMark=""
      isNew={isNew}
      onOpenImage={openImage}
    />
  );
});

/** 刚发出的那条消息：还没有历史里的行时（新对话切过来、消息还没取到）先显示它（只有预览）。
    名字取服务告诉的网页发言人（和写进历史后的 UserBubble 是同一个名字、同一个颜色，换过去不闪） */
function PendingBubble({ req }: { req: Req }) {
  const me = useWebAuthor();
  return (
    <ChatBubble
      role="self"
      side="end"
      name={me}
      colorKey={me}
      at={req.startedAt}
      parts={[
        ...req.preview.images.map((src) => ({ kind: 'image' as const, info: { src } })),
        ...(req.preview.text ? [{ kind: 'text' as const, text: req.preview.text }] : []),
      ]}
      abortMark=""
      isNew
    />
  );
}

/**
 * 洛璃的一条回复：历史里的行，或者这个标签页正在逐字出的回复（req），或者两者都有（刚写入历史、光标还在停）。
 * 同一个气泡（同一个键）从逐字出的样子变成历史里的样子，不重建：折叠的展开状态、逐字落下的字都留着。
 * 没有 req 时 useChat 接一个空的 Chat（hook 不能有条件地调用）
 */
const ReplyBubble = memo(function ReplyBubble({
  convId,
  row,
  req,
  isNew,
  retry,
}: {
  convId: string;
  row?: MsgRow;
  req?: Req;
  isNew: boolean;
  retry: boolean;
}) {
  const luoli = useAssistantName();
  const openImage = useImageOpener(row, 'web');
  const { messages } = useChat<ChatMessage>({ chat: req?.chat ?? NO_CHAT, throttle: 30 });
  useBusRev(['reply:info', 'chat:flight']);
  const m = messages.findLast((x) => x.role === 'assistant');
  const info = replyInfo.details(convId);
  const entry = req && info && info.replyId === req.replyId ? info : undefined;
  const parts = row ? partsOfRow(row) : m ? partsOfChat(m, entry) : [];
  const streaming = !!req && !req.finished;
  const meta = row?.message.metadata;
  const aborted = row ? !!meta?.aborted : req?.how === 'abort';
  const failed = row ? !!meta?.failed : req?.how === 'error';
  // 出错的原因：服务推来的「回复结束」里带的那一句（replyInfo 按会话记最近一次，刷新以后没有）
  const failReason = failed
    ? row
      ? replyInfo.failureOfRow(convId, row.id)
      : replyInfo.failureOfReq(convId, req?.replyId)
    : undefined;
  const at = row ? Date.parse(row.createdAt) : (req?.startedAt ?? 0);
  // 回复 id 就是消息的 id；没写进历史的用请求里的
  const logId = row?.id ?? req?.replyId;
  return (
    <ChatBubble
      role="assistant"
      side="start"
      name={luoli}
      label={streaming ? '正在回复' : undefined}
      at={streaming ? undefined : at}
      parts={parts}
      live={
        req
          ? {
              streamId: convId,
              streaming,
              lingerUntil: req.lingerUntil,
              onRevealed: req.how === 'end' ? (cursor) => stardustAt(convId, cursor) : undefined,
            }
          : undefined
      }
      aborted={aborted}
      failed={failed}
      abortMark="（已中止）"
      isNew={isNew}
      onOpenImage={openImage}
      below={
        failed && (failReason || retry || logId) ? (
          <ReplyErr
            convId={convId}
            lastSeq={row?.seq ?? 0}
            reason={failReason}
            retry={retry}
            replyId={logId}
          />
        ) : undefined
      }
    />
  );
});

/** 网页会话、新对话没有消息时那块的一句话（下一步）；别的会话没有消息时写 EMPTY_OTHER（sessions/Timeline.tsx） */
export const EMPTY_WEB = '在下方输入消息以开始对话';
/** 没有消息时那一条「尚无消息」的键：时间线靠它认出列表里只有这一条 */
export const EMPTY_KEY = 'empty';
const emptyItem = (): LogItem => ({
  key: EMPTY_KEY,
  node: <Empty title="尚无消息">{EMPTY_WEB}</Empty>,
});

/** 段的分隔线的条目（网页会话和别的会话的时间线共用）：还有更早的消息没取（hasMore）、段开始在已取到的最早一条（firstSeq）之前时，它的线在更上面，不画（返回 null） */
export function segItem(seg: Segment, hasMore: boolean, firstSeq: number): LogItem | null {
  if (hasMore && seg.startSeq < firstSeq) return null;
  return { key: 'seg-' + seg.startSeq, est: 40, node: <SegView seg={seg} /> };
}

/* 刚发出的第一句和它的回复：新对话发出以后，服务回应（收下）之前；收下后对话马上换成这个会话，但它的消息还没取到时也先这样显示 */
export function startedItems(req: Req): LogItem[] {
  const items: LogItem[] = [{ key: 'pending', node: <PendingBubble req={req} /> }];
  for (const f of flightsOf(req.convId))
    items.push({
      key: flightKey(f),
      node: <ReplyBubble convId={f.convId!} req={f} isNew={false} retry={false} />,
    });
  return items;
}

/** 一个网页会话里要画的条目：段的分隔线、历史里的消息和这个标签页正在出的回复（placeSlots 排好先后）、「正在回复」、最后一条出错时的「重试」。
    段的分隔线和别的会话的一样（SegView，带「摘要」钮）：开始在已取到的最早一条之前的段，它的分隔线在更上面，不画。
    dividerSeq 是「以下是新消息」画在哪一条前面（timeline-rules.ts），没有是 null。
    seen 是「刚出现」的账（打开或重新取时换成新的，resetKey 变了就换） */
export function chatItems(
  convId: string,
  rows: readonly MsgRow[],
  hasMore: boolean,
  resetKey: string | null,
  seen: { current: Fresh },
  dividerSeq: number | null,
): LogItem[] {
  if (seen.current.key !== resetKey)
    seen.current = openFresh(
      resetKey,
      rows.map((r) => r.id),
      rows[0]?.seq ?? 0,
    );
  const now = Date.now();
  const flights = flightsOf(convId);
  const queuedFrom = replyInfo.queuedFrom(convId);
  const busy = isBusy(convId);
  // 还没写进历史的回复：进行中的放在第一条排队的消息前面（回复开始之后写入的消息排在它后面），没有排队的就放最后；
  // 已经收尾的（还在思考就被中止的回复不写进历史）留在触发它的那条消息后面，之后发的消息排在它后面（见 place.ts）
  const written = new Set(rows.map((r) => r.id));
  const inflight = flights.filter((f) => !written.has(flightKey(f)));
  const flightOf = new Map(flights.map((f) => [flightKey(f), f]));
  type Entry = { key: string; row?: MsgRow; req?: Req; typing?: boolean };
  // 这个标签页发的请求在等回复，可它的内容还没有（刚发出还没有第一段）：先显示「正在回复」，位置和有内容时一样。
  // 回复已经写进历史、请求的流还没收尾的那一小段不画（历史里已经有这条回复了，画出来会闪一下，时间线跟着跳）；
  // 别的标签页发的、任务到点触发的（这个标签页没有请求）不画，输入区上面有「正在回复」那一行（ChatInput）。
  // 留在原处的、已经中止的回复不算（它不是在等的那个）
  const typing = awaitingReply(convId, written) && !hasOpenFlight(convId, written);
  const entries: Entry[] = placeSlots(rows, inflight, typing, queuedFrom).map((s) =>
    s.kind === 'row'
      ? { key: s.row.id, row: s.row, req: flightOf.get(s.row.id) }
      : s.kind === 'flight'
        ? { key: flightKey(s.flight), req: s.flight }
        : { key: 'typing', typing: true },
  );
  // 「重试」：最后一条是出错的回复，没有在生成，服务也没拒绝过
  const lastE = entries.at(-1);
  const lastFailed = lastE
    ? lastE.row
      ? lastE.row.role === 'assistant' && !!lastE.row.message.metadata?.failed
      : lastE.req?.how === 'error'
    : false;
  const lastSeq = rows.at(-1)?.seq ?? 0;
  const canRetry = lastFailed && !busy && !retryIsDenied(convId, lastSeq);
  const items: LogItem[] = [];
  const segs = db.segs(convId);
  const firstSeq = rows[0]?.seq ?? 0;
  let si = 0;
  const segLine = (seg: Segment) => {
    const line = segItem(seg, hasMore, firstSeq);
    if (line) items.push(line);
  };
  if (!entries.length) {
    while (si < segs.length) segLine(segs[si++]);
    items.push(emptyItem());
  }
  entries.forEach((e, i) => {
    if (e.row) while (si < segs.length && segs[si].startSeq <= e.row.seq) segLine(segs[si++]);
    if (e.typing) {
      items.push({ key: e.key, node: <TypingView side="start" /> });
      return;
    }
    const isNew = isFresh(seen.current, e.key, e.row ? e.row.seq > seen.current.minSeq : true, now);
    const row = e.row;
    if (row && row.seq === dividerSeq) items.push(newDivider());
    const retry = canRetry && i === entries.length - 1;
    // 事件（任务到点）：居中的一行灰字，不是自己发的消息，不带「排队中」
    if (row && eventOf(row))
      items.push({ key: e.key, node: <EventLine row={row} isNew={isNew} /> });
    else if (row?.role === 'user')
      items.push({
        key: e.key,
        node: (
          <UserBubble
            row={row}
            queued={queuedFrom !== undefined && row.seq >= queuedFrom}
            isNew={isNew}
          />
        ),
      });
    else
      items.push({
        key: e.key,
        node: <ReplyBubble convId={convId} row={row} req={e.req} isNew={isNew} retry={retry} />,
      });
  });
  while (si < segs.length) segLine(segs[si++]);
  return items;
}
