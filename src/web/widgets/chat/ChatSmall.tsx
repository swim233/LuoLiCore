import { useEffect, useLayoutEffect, useRef } from 'react';
import { Chat, useChat } from '@ai-sdk/react';
import { Cursor, DEFAULT_LABELS } from '@luoli/ui/chat';
import { fmtDay } from '../../lib/util';
import { partsOfChat, partsOfRow } from '../../model/bubble';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import type { MsgRow } from '../../model/types';
import { useAssistantName } from '../../model/who';
import type { ChatMessage } from '../../../server/types';
import { awaitingReply, flightKey, flightsOf, isBusyElsewhere } from './chatCore';
import type { Req } from './chatCore';
import { Composer, ReplyingBar } from './ChatComposer';
import { endMark, latestReply, plainOf, smallLines, smallNote } from './small-rules';

/* 「对话」桌面卡片的小形态（1×1）：上面一行洛璃的名字和时间，下面是她最近的一句（纯文字，放不下的截断；正在生成时显示正在输出的那条，
   跟着变长、显示末尾、后面一个光标），底下是输入框（Composer 的紧凑样子）。不滚动，不放气泡和时间线；点卡片（输入框、按钮之外的地方）进全屏。
   最近的一句取自：这个标签页发的、还没写进历史的回复，没有就是历史里洛璃最后一条回复（small-rules.ts 的 latestReply）。
   中止、出错照对话里气泡后面的标记，写在名字那一行的时间后面（正文三行截断，写在正文后面会被截掉；没出过字时写在正文的位置）；还没有洛璃的回复时写新对话原来的那句「在下面说点什么吧」。样式见 styles/chat-card.css */

/* 没有这个标签页的请求时 useChat 接的一个空的 Chat（hook 不能有条件地调用） */
const NO_CHAT = new Chat<ChatMessage>({ messages: [] });

function SmallReply({
  row,
  req,
  waiting,
  convKey,
}: {
  row?: MsgRow;
  req?: Req;
  /** 新的回复在路上、还没有内容：只有名字、「正在回复」和光标 */
  waiting?: boolean;
  convKey: string;
}) {
  const luoli = useAssistantName();
  const { messages } = useChat<ChatMessage>({ chat: req?.chat ?? NO_CHAT, throttle: 30 });
  useBusRev(['reply:info', 'chat:flight']);
  const m = messages.findLast((x) => x.role === 'assistant');
  const parts = row ? partsOfRow(row) : m ? partsOfChat(m, undefined) : [];
  const meta = row?.message.metadata;
  const aborted = row ? !!meta?.aborted : req?.how === 'abort';
  const failed = row ? !!meta?.failed : req?.how === 'error';
  const streaming = (!!req && !req.finished) || !!waiting;
  const at = row ? Date.parse(row.createdAt) : (req?.startedAt ?? Date.now());
  const text = plainOf(parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])));
  const lines = smallLines({
    text,
    mark: endMark({ aborted, failed }, { abort: '（已中止）', fail: DEFAULT_LABELS.failedMark }),
    streaming,
    typing: DEFAULT_LABELS.typing,
    time: fmtDay(at),
  });
  /* 正在输出时显示末尾（新到的字看得见）：框是 overflow: hidden，每次变长把它滚到底；输出完回到开头，放不下的截断 */
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (el) el.scrollTop = streaming ? el.scrollHeight : 0;
  }, [lines.body, streaming]);
  return (
    <>
      <p className="chat-sm-who">
        <b>{luoli}</b>
        {lines.who}
      </p>
      <div className={'chat-sm-q w-q' + (streaming ? ' is-tail' : '')} ref={box}>
        <p>
          {lines.body}
          {streaming && <Cursor streamId={'sm:' + convKey} gone={false} />}
        </p>
      </div>
    </>
  );
}

export function ChatSmall({ cur, inputKey }: { cur: string | null; inputKey: string }) {
  useBusRev([
    'message',
    'conv:messages',
    'conv:update',
    'conv:remove',
    'chat:flight',
    'reply:info',
    'data:reset',
    'link',
  ]);
  const phase = useLinkPhase();
  const conv = db.conv(cur);
  const hasInfo = cur ? !!db.msgInfo.get(cur) : false;
  /* 小形态里没有时间线，历史消息要自己取（和 ChatLog 一样：打开对话时取最近一批，重新连上后再取） */
  useEffect(() => {
    if (cur && conv && phase === 'ready') getSource().openConversation(cur);
  }, [cur, !!conv, phase, hasInfo]);
  const rows = cur ? db.msgs(cur) : [];
  const written = new Set(rows.map((r) => r.id));
  const inflight = flightsOf(cur).filter((f) => !written.has(flightKey(f)));
  const latest = latestReply(rows, (r) => !!eventOf(r), inflight, {
    row: (r) => Date.parse(r.createdAt),
    req: (q) => (q.finished ? (q.endedAt ?? q.startedAt) : null),
  });
  const waiting = awaitingReply(cur, written) && !inflight.length;
  const elsewhere = isBusyElsewhere(cur);
  const pending = waiting || elsewhere;
  const note = smallNote({
    cur,
    hasConv: !!conv,
    phase,
    info: cur ? db.msgInfo.get(cur)?.state : undefined,
    hasLatest: !!latest || pending,
  });
  return (
    <div className="chat-sm">
      <div className="chat-sm-top">
        {latest?.kind === 'req' ? (
          <SmallReply key={flightKey(latest.req)} req={latest.req} convKey={cur ?? 'new'} />
        ) : pending ? (
          /* 新的回复在路上、还没有内容（这个标签页刚发出去，或者别处发的、任务到点触发的）：先不显示上一条的字，只有名字、「正在回复」和光标 */
          <SmallReply key="waiting" waiting convKey={cur ?? 'new'} />
        ) : latest ? (
          <SmallReply key={latest.row.id} row={latest.row} convKey={cur ?? 'new'} />
        ) : (
          <p className="chat-sm-empty w-q">{note ?? '在下面说点什么吧'}</p>
        )}
      </div>
      <ReplyingBar convId={cur} />
      <Composer key={inputKey} convId={cur} fullId="chat-input" compact />
    </div>
  );
}
