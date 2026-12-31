import { memo } from 'react';
import type { ReactNode } from 'react';
import { Chat, useChat } from '@ai-sdk/react';
import { ChatBubble, ChatTyping } from '@luoli/ui/chat';
import { Button } from '@luoli/ui/controls';
import { EventLine } from '../../components/EventLine';
import { LogLink } from '../../components/LogLink';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { partsOfChat, partsOfRow } from '../../model/bubble';
import { eventOf } from '../../model/events';
import { useImageOpener } from '../../model/open-image';
import { useBusRev } from '../../model/rev';
import { replyInfo } from '../../model/replyInfo';
import type { MsgRow } from '../../model/types';
import type { ChatMessage } from '../../../server/types';
import { focusChatInput } from '../sessions/focus';
import type { TlRow } from '../sessions/rows';
import {
  awaitingReply,
  flightKey,
  flightsOf,
  hasOpenFlight,
  isBusy,
  retryChat,
  retryIsDenied,
  sentAreIn,
  waitingSince,
} from './chatCore';
import type { Req } from './chatCore';
import { placeSlots } from './place';

/* 网页会话里的消息：用户的靠右，洛璃的靠左，这个标签页发出的回复逐字出来。排好的一条条交给 sessions/Timeline.tsx */

/* 输入框还没有任何对话时（新对话）用的占位：没有消息的 Chat */
const NO_CHAT = new Chat<ChatMessage>({ messages: [] });

/** 出错的回复下面的钮。「重试」让洛璃对着同样的历史再回复一次，只在最后一条是出错的回复、没有在生成时有 */
function ReplyErr({
  convId,
  retry,
  replyId,
}: {
  convId: string;
  retry: boolean;
  replyId?: string;
}) {
  return (
    <>
      {retry && (
        <Button
          size="sm"
          onClick={() => {
            if (isBusy(convId)) return;
            retryChat(convId);
            /* 这颗钮马上没了，焦点交给输入框 */
            focusChatInput();
          }}
        >
          重试
        </Button>
      )}
      {replyId && <LogLink replyId={replyId} />}
    </>
  );
}

/** 用户的一条消息。生成中发的、还没被回复看到的标「排队中」 */
const UserBubble = memo(function UserBubble({
  row,
  queued,
  isNew,
}: {
  row: MsgRow;
  queued: boolean;
  isNew: boolean;
}) {
  const openImage = useImageOpener(row, 'web');
  return (
    <ChatBubble
      role="self"
      side="end"
      at={Date.parse(row.createdAt)}
      queued={queued}
      parts={partsOfRow(row)}
      abortMark=""
      isNew={isNew}
      onOpenImage={openImage}
    />
  );
});

/** 刚发出、还没有历史里的行的那条（新对话切过来、消息还没取到）：先照发出的画 */
const PendingBubble = ({ req }: { req: Req }) => (
  <ChatBubble
    role="self"
    side="end"
    at={req.startedAt}
    parts={[
      ...req.preview.images.map((src) => ({ kind: 'image' as const, info: { src } })),
      ...(req.preview.text ? [{ kind: 'text' as const, text: req.preview.text }] : []),
    ]}
    abortMark=""
    isNew
  />
);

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
      at={at}
      parts={parts}
      live={
        req
          ? {
              streamId: convId,
              streaming,
              lingerUntil: req.lingerUntil,
            }
          : undefined
      }
      aborted={aborted}
      failed={failed}
      failReason={failReason}
      abortMark="（已中止）"
      isNew={isNew}
      onOpenImage={openImage}
      below={
        failed && (retry || logId) ? (
          <ReplyErr convId={convId} retry={retry} replyId={logId} />
        ) : undefined
      }
    />
  );
});

/** 等着回复、还什么都没有：三个点，和回复来了以后第一行在同一个地方 */
const Typing = ({ at }: { at: number }) => <ChatTyping side="start" at={at} />;

const inLog = (node: ReactNode, cont = false) => (
  <div className="lm" data-cont={cont ? '' : undefined}>
    {node}
  </div>
);

/** 新对话刚发出的第一句和它的回复：会话还没建好、建好了消息还没取到时先这样显示 */
export function startedRows(req: Req): TlRow[] {
  return [
    {
      key: 'pending',
      kind: 'peer',
      at: req.startedAt,
      draw: () => inLog(<PendingBubble req={req} />),
    },
    ...flightsOf(req.convId).map((f): TlRow => ({
      key: flightKey(f),
      kind: 'her',
      at: f.startedAt,
      draw: () => inLog(<ReplyBubble convId={f.convId!} req={f} isNew={false} retry={false} />),
    })),
  ];
}

/** 一个网页会话里的消息：历史里的、这个标签页正在出的回复、「正在回复」，按先后（place.ts）。seen 是「刚出现」的账 */
export function chatRows(
  convId: string,
  rows: readonly MsgRow[],
  resetKey: string | null,
  seen: { current: Fresh },
): TlRow[] {
  if (seen.current.key !== resetKey)
    seen.current = openFresh(
      resetKey,
      rows.map((r) => r.id),
      rows[0]?.seq ?? 0,
    );
  const now = Date.now();
  const flights = flightsOf(convId);
  const queuedFrom = replyInfo.queuedFrom(convId);
  const written = new Set(rows.map((r) => r.id));
  const inflight = flights.filter((f) => !written.has(flightKey(f)));
  const flightOf = new Map(flights.map((f) => [flightKey(f), f]));
  /* 只算这个标签页发的、还没有内容的。已经写进历史、流还没收尾的那一小段不算，画出来会闪一下；
     别处发的（别的标签页、任务触发的）看不到过程，输入区上面有「正在回复」那一行 */
  const typing =
    awaitingReply(convId, written) &&
    !hasOpenFlight(convId, written) &&
    sentAreIn(convId, rows.at(-1)?.seq ?? 0);
  const slots = placeSlots(rows, inflight, typing, queuedFrom);
  /* 「重试」：最后一条是出错的回复，没有在生成，核心服务也没拒绝过 */
  const last = slots.at(-1);
  const lastFailed =
    last?.kind === 'row'
      ? last.row.role === 'assistant' && !!last.row.message.metadata?.failed
      : last?.kind === 'flight' && last.flight.how === 'error';
  const canRetry = lastFailed && !isBusy(convId) && !retryIsDenied(convId, rows.at(-1)?.seq ?? 0);

  return slots.map((s): TlRow => {
    if (s.kind === 'typing') {
      const at = waitingSince(convId);
      return { key: 'typing', kind: 'her', at, draw: () => inLog(<Typing at={at} />) };
    }
    const row = s.kind === 'row' ? s.row : undefined;
    const req = s.kind === 'flight' ? s.flight : flightOf.get(s.row.id);
    const key = row?.id ?? flightKey(req!);
    const at = row ? Date.parse(row.createdAt) : req!.startedAt;
    const base = { key, at, seq: row?.seq };
    const isNew = isFresh(seen.current, key, row ? row.seq > seen.current.minSeq : true, now);
    if (row && eventOf(row))
      return { ...base, kind: 'line', draw: () => inLog(<EventLine row={row} isNew={isNew} />) };
    if (row?.role === 'user')
      return {
        ...base,
        kind: 'peer',
        who: 'self',
        draw: (head) =>
          inLog(
            <UserBubble
              row={row}
              queued={queuedFrom !== undefined && row.seq >= queuedFrom}
              isNew={isNew}
            />,
            !head,
          ),
      };
    return {
      ...base,
      kind: 'her',
      draw: () =>
        inLog(
          <ReplyBubble
            convId={convId}
            row={row}
            req={req}
            isNew={isNew}
            retry={canRetry && s === last}
          />,
        ),
    };
  });
}
