import { memo, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Chat, useChat } from '@ai-sdk/react';
import { MsgBubble } from '../../components/Bubble';
import { EventLine } from '../../components/EventLine';
import { VirtualLog } from '@luoli/ui/scroll';
import { skyLogHooks } from '../../components/bubble-sky';
import { Pane } from '@luoli/ui/scroll';
import type { LogItem, ScrollState } from '@luoli/ui/scroll';
import { CardIconPlus, IconChat } from '../../components/icons';
import { Button, Chevron, Empty, IconButton, Notice } from '@luoli/ui/controls';
import { IconChevronLeft } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@luoli/ui/overlay';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { fmtDay, fmtShort } from '../../lib/util';
import { bus } from '../../model/bus';
import { partsOfChat, partsOfRow } from '../../model/bubble';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { link, useLinkPhase } from '../../model/link';
import { authorOf } from '../../model/parts';
import { useBusRev } from '../../model/rev';
import { replyInfo } from '../../model/replyInfo';
import { getSource } from '../../model/source';
import type { MsgRow } from '../../model/types';
import { useAssistantName, useWebAuthor } from '../../model/who';
import type { ChatMessage } from '../../../server/types';
import { ConvList } from '../sessions/ConvList';
import { TypingView } from '../sessions/Timeline';
import { stardustAt } from '../now/stardust';
import {
  anyBusy,
  awaitingReply,
  creatingReq,
  flightKey,
  flightsOf,
  isBusy,
  retryChat,
  retryIsDenied,
  startedFrom,
} from './chatCore';
import type { Req } from './chatCore';
import { chatCur, chatState, newWebConv, switchTo, webConvs } from './chatState';
import { placeSlots } from './place';
import { ChatSmall } from './ChatSmall';
import { Composer, ReplyingBar } from './ChatComposer';
import type { ViewProps, WidgetDef } from '../types';

/* 网页自己的会话：和洛璃服务的对话接口（POST /api/chat）聊天。
   对话里的历史消息和「会话」部件一样从服务取（分批，往上翻取更早的），别的标签页发的消息、写入历史的回复经 SSE 推来；
   这个标签页发出的回复，逐字的过程用 useChat 接服务的流画（chatCore.ts），写入历史后同一个气泡改画历史里的。 */

/* 输入框还没有任何对话时（新对话）用的占位：没有消息的 Chat */
const NO_CHAT = new Chat<ChatMessage>({ messages: [] });

/** 出错的回复下面的「重试」：让洛璃对着同样的历史再回复一次，不用重新打字 */
function RetryBar({ convId, lastSeq }: { convId: string; lastSeq: number }) {
  return (
    <Button
      size="sm"
      className="chat-retry"
      onClick={() => {
        if (!isBusy(convId)) retryChat(convId);
      }}
      data-seq={lastSeq}
    >
      重试
    </Button>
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
  return (
    <MsgBubble
      role="self"
      side="end"
      name={who?.name ?? me}
      colorKey={who?.id || who?.name || me}
      label={fmtDay(Date.parse(row.createdAt))}
      queued={queued}
      parts={partsOfRow(row)}
      abortMark=""
      isNew={isNew}
    />
  );
});

/** 刚发出的那条消息：还没有历史里的行时（新对话切过来、消息还没取到）先显示它（只有预览）。
    名字取服务告诉的网页发言人（和写进历史后的 UserBubble 是同一个名字、同一个颜色，换过去不闪） */
function PendingBubble({ req }: { req: Req }) {
  const me = useWebAuthor();
  return (
    <MsgBubble
      role="self"
      side="end"
      name={me}
      colorKey={me}
      label={fmtDay(req.startedAt)}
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
  return (
    <MsgBubble
      role="assistant"
      side="start"
      name={luoli}
      label={streaming ? '正在回复' : fmtDay(at)}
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
      failReason={failReason}
      abortMark="（已中止）"
      isNew={isNew}
      below={retry ? <RetryBar convId={convId} lastSeq={row?.seq ?? 0} /> : undefined}
    />
  );
});

function SegLine({ convId }: { convId: string }) {
  const seg = db.segs(convId)[0];
  if (!seg) return null;
  return (
    <div className="seg">
      <div className="seg-line">
        <span>{`会话开始 · ${fmtDay(Date.parse(seg.createdAt))}`}</span>
      </div>
    </div>
  );
}

const note = (title: string, text?: string, action?: React.ReactNode) => (
  <div className="tline ll-pane-sc" role="log" aria-live="polite" aria-label="对话">
    <Empty title={title} action={action}>
      {text}
    </Empty>
  </div>
);
const emptyItem = (): LogItem => ({
  key: 'empty',
  node: <Empty title="还没有消息">在下面说点什么吧</Empty>,
});

/* 这个会话里发出了消息、点了重试：时间线要滚到最底下（窗口里的和全屏里的两份都收到）。返回的数交给 VirtualLog 的 jumpKey */
function useJumpOnSend(convId: string | null) {
  const [n, setN] = useState(0);
  useEffect(
    () =>
      bus.on('chat:sent', (e) => {
        if (e.convId === convId) setN((x) => x + 1);
      }),
    [convId],
  );
  return n;
}

/* 刚发出的第一句和它的回复：新对话发出以后，服务回应（收下）之前；收下后对话马上换成这个会话，但它的消息还没取到时也先这样显示 */
function startedItems(req: Req): LogItem[] {
  const items: LogItem[] = [{ key: 'pending', node: <PendingBubble req={req} /> }];
  for (const f of flightsOf(req.convId))
    items.push({
      key: flightKey(f),
      node: <ReplyBubble convId={f.convId!} req={f} isNew={false} retry={false} />,
    });
  return items;
}

/* 还没建的新对话：发出第一句以后，服务还没回应时，先显示发出的那条 */
function NewLog() {
  useBusRev(['chat:flight', 'reply:info', 'conv:messages']);
  useStore(chatState, (s) => s.creating);
  const jump = useJumpOnSend(null);
  const req = creatingReq();
  return (
    <VirtualLog
      className="tline"
      {...skyLogHooks}
      items={req ? startedItems(req) : [emptyItem()]}
      resetKey="new"
      label="对话"
      live
      jumpKey={jump}
    />
  );
}

/* 消息列表：虚拟滚动。历史消息分批取（打开时取最近一批，滚到顶取更早的），
   这个标签页正在出的回复放在它该在的位置：排队的消息（生成中又发的）在它后面 */
function ChatLog({ convId }: { convId: string }) {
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
  const jump = useJumpOnSend(convId);
  const conv = db.conv(convId);
  const info = db.msgInfo.get(convId);
  const hasInfo = !!info;
  /* 打开对话：取最近一批消息。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);
  const resetKey = info ? `${convId}:${info.token}` : null;
  /* 新来的气泡淡入（动画放完之前重渲染也算刚出现，见 lib/fresh.ts）；打开时已有的、往上翻取回的更早的消息不放 */
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  /* 滚动位置（VirtualLog 报告）：快到顶就取更早的 */
  const scroll = useRef<ScrollState>({ atBottom: false, nearTop: false });
  const lastReset = useRef<string | null>(null);
  if (lastReset.current !== resetKey) {
    lastReset.current = resetKey;
    scroll.current = { atBottom: false, nearTop: false };
  }
  const onScrollState = (s: ScrollState) => {
    scroll.current = s;
    const i = db.msgInfo.get(convId);
    if (
      s.nearTop &&
      i?.state === 'ready' &&
      i.hasMore &&
      i.older === 'idle' &&
      link.get().phase === 'ready'
    )
      getSource().loadOlder(convId);
  };

  if (!conv) return note('没有选中的对话');
  // 刚从新对话发出第一句、切过来，消息还没取到（服务的 SSE 不通时 phase 也是 down，但这个请求是通的）：先显示发出的那句和它的回复
  const started = !info || info.state === 'loading' ? startedFrom(convId) : undefined;
  if (started)
    return (
      <VirtualLog
        className="tline"
        {...skyLogHooks}
        items={startedItems(started)}
        resetKey={'new:' + convId}
        label="对话"
        live
        jumpKey={jump}
      />
    );
  if (phase === 'down' && info?.state !== 'ready')
    return note('与核心服务的连接中断', '自动重连中');
  if (!info || info.state === 'loading') return note('加载中…');
  if (info.state === 'error')
    return note(
      '这个对话的消息没取到',
      info.error,
      <Button size="sm" onClick={() => getSource().openConversation(convId)}>
        重试
      </Button>,
    );

  const rows = db.msgs(convId);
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
  // 别的标签页发的、任务到点触发的（这个标签页没有请求）不画，输入框上方有「正在回复」那一行（ReplyingBar）。
  // 留在原处的、已经中止的回复不算（它不是在等的那个）
  const typing = awaitingReply(convId, written) && !inflight.some((f) => !f.finished);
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
  if (!info.hasMore) items.push({ key: 'seg', est: 40, node: <SegLine convId={convId} /> });
  if (!entries.length) items.push(emptyItem());
  entries.forEach((e, i) => {
    if (e.typing) {
      items.push({ key: e.key, node: <TypingView side="start" /> });
      return;
    }
    const isNew = isFresh(seen.current, e.key, e.row ? e.row.seq > seen.current.minSeq : true, now);
    const row = e.row;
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
  const topNotice =
    phase === 'down' ? (
      <Notice tone="danger" className="log-pill">
        与核心服务的连接中断，自动重连中
      </Notice>
    ) : info.older === 'loading' ? (
      <Notice role="status" className="log-pill">
        加载更早的消息…
      </Notice>
    ) : info.older === 'error' ? (
      <Notice tone="danger" className="log-pill">
        更早的消息没取到
        <Button size="xs" onClick={() => getSource().loadOlder(convId, true)}>
          重试
        </Button>
      </Notice>
    ) : null;
  return (
    <VirtualLog
      className="tline"
      {...skyLogHooks}
      items={items}
      resetKey={resetKey}
      label="对话"
      live
      topNotice={topNotice}
      onScrollState={onScrollState}
      jumpKey={jump}
    />
  );
}

/* 输入框的键：换会话就重建（草稿按会话分开）；唯一的例外是新对话发出第一句、服务把会话建好切过来：
   输入框接着用，它还握着焦点，接着打的字要进输入框（带过去的字见 chatCore.ts 的 carryNewDraft） */
function useInputKey(cur: string | null) {
  const s = useRef({ cur, n: 0 });
  if (s.current.cur !== cur) {
    const created = s.current.cur === null && cur !== null && !!startedFrom(cur);
    s.current = { cur, n: created ? s.current.n : s.current.n + 1 };
  }
  return 'input-' + s.current.n;
}

function ChatView({ mode, form }: ViewProps) {
  const full = mode === 'full';
  useBusRev(['chat:switch', 'conv:add', 'conv:update', 'conv:remove', 'data:reset', 'message']);
  useStore(chatState, (s) => s.cur + (s.isNew ? '*' : ''));
  const cur = chatCur();
  const inputKey = useInputKey(cur);
  const c = db.conv(cur);
  const [menu, setMenu] = useState(false);
  const [detail, setDetail] = useState(true);
  useEffect(() => {
    if (!menu) return;
    return bus.on('chat:switch', () => setMenu(false));
  }, [menu]);
  /* 选会话的菜单留在这个窗口的卡片里（库的 Menu 的 container）：窗口形变、整理时跟着卡片走，不会飘在别处 */
  const [card, setCard] = useState<HTMLElement | null>(null);
  const convs = webConvs();
  const title = c ? c.title : '新对话';
  const body = cur ? <ChatLog key={'log-' + cur} convId={cur} /> : <NewLog key="log-new" />;
  const composer = (
    <Composer key={inputKey} convId={cur} fullId={full ? 'chat-input-full' : 'chat-input'} />
  );
  const bottom = (
    <>
      <ReplyingBar convId={cur} />
      {composer}
    </>
  );
  /* 桌面卡片的小形态（1×1）：最近的一句加紧凑的输入框，不放气泡、时间线和选会话的菜单 */
  if (!full && form === 'small') return <ChatSmall cur={cur} inputKey={inputKey} />;
  if (!full) {
    /* 大形态：当前会话的标题是主视觉（大字加小箭头，点它打开选会话的菜单），浮在气泡上面；
       标题栏右上角的「新对话」钮由外壳画（下面 CHAT_DEF 的 headBtns）。宽而矮时左边是标题和输入框、右边是气泡（styles/chat-card.css，只靠样式排） */
    return (
      <div className="chat-card">
        <Pane
          className="chat"
          top={
            <div className="chat-bar">
              <Menu open={menu} onOpenChange={setMenu}>
                <MenuTrigger
                  className="chat-pick"
                  ref={(el: HTMLButtonElement | null) => {
                    const w = el ? el.closest<HTMLElement>('.w-card') : null;
                    setCard((p) => (p === w ? p : w));
                  }}
                  title="切换对话"
                >
                  <span className="chat-pick-t">{title}</span>
                  <Chevron dir={menu ? 'up' : 'down'} />
                </MenuTrigger>
                <MenuContent container={card}>
                  {convs.map((x) => (
                    <MenuItem
                      key={x.id}
                      current={x.id === cur}
                      hint={fmtShort(db.lastAt(x.id))}
                      onClick={() => switchTo(x.id)}
                    >
                      {x.title}
                    </MenuItem>
                  ))}
                  <MenuItem onClick={() => newWebConv()}>＋ 新对话</MenuItem>
                </MenuContent>
              </Menu>
            </div>
          }
          bottom={bottom}
        >
          {body}
        </Pane>
      </div>
    );
  }
  return (
    <div className={'chat-full' + (detail ? ' is-detail' : '')}>
      <Pane
        className="sess-side is-side"
        top={
          <>
            <div className="sess-side-head">
              <span>网页对话</span>
              <span>{convs.length} 个</span>
            </div>
            <Button
              className="chat-new is-side"
              onClick={() => {
                newWebConv();
                setDetail(true);
                setTimeout(() => document.getElementById('chat-input-full')?.focus());
              }}
            >
              ＋ 新对话
            </Button>
          </>
        }
      >
        <ConvList
          convs={convs}
          selectedId={cur}
          onPick={(id) => {
            switchTo(id);
            setDetail(true);
          }}
          rev={db.rev}
          label="对话列表"
        />
      </Pane>
      <Pane
        className="chat sess-main is-main"
        top={
          <div className="chat-bar">
            <IconButton
              className="sess-back"
              title="返回列表"
              aria-label="返回列表"
              onClick={() => setDetail(false)}
            >
              <IconChevronLeft />
            </IconButton>
            <h3 className="chat-title">{title}</h3>
          </div>
        }
        bottom={bottom}
      >
        {body}
      </Pane>
    </div>
  );
}

/* 大形态标题栏右上角的「新对话」钮：一直在（平时淡一点，入场变亮），悬停时加号转 90 度；点了新建一个对话并把焦点放进输入框 */
function NewChatButton() {
  return (
    <IconButton
      className="w-ib is-on"
      style={{ '--i': 0 } as CSSProperties}
      title="新对话"
      aria-label="新对话"
      onClick={() => {
        newWebConv();
        setTimeout(() => document.getElementById('chat-input')?.focus());
      }}
    >
      <CardIconPlus />
    </IconButton>
  );
}

export const CHAT_DEF: WidgetDef = {
  id: 'chat',
  name: '对话',
  icon: IconChat,
  defaultSize: '1x2',
  lit: { hue: '#a78bfa', x: '0%', y: '100%', period: '12s', delay: '-5s' },
  refreshOn: [
    'conv:add',
    'conv:remove',
    'conv:update',
    'data:reset',
    'chat:switch',
    'chat:flight',
    'reply:info',
    'reply:end',
    'reply:abort',
    'reply:error',
    'message',
  ],
  thumb() {
    const n = webConvs().length;
    if (anyBusy())
      return (
        <>
          <em>正在回复</em> · {n} 个对话
        </>
      );
    return n ? `${n} 个对话` : '还没有对话';
  },
  /* 小形态的标题栏里是当前会话的标题；卡片的大形态里标题已经是主视觉了，不再写；全屏的标题栏照旧 */
  sub(form, full) {
    if (!full && form !== 'small') return '';
    const id = chatCur();
    return id ? (db.conv(id)?.title ?? '') : chatState.get().isNew ? '新对话' : '';
  },
  headBtns: (form) => (form === 'large' ? <NewChatButton /> : null),
  View: ChatView,
};
