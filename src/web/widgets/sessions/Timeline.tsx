import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { ChatMentionLink } from '@luoli/ui/chat';
import type { MentionLinkProps } from '@luoli/ui/chat';
import { Button, Notice } from '@luoli/ui/controls';
import { VirtualLog } from '@luoli/ui/scroll';
import type { ScrollState } from '@luoli/ui/scroll';
import { useStore } from '@luoli/ui/store';
import { jumpShown } from '../../components/jump-rules';
import { Moon } from '../../components/Moon';
import { MentionLink } from '../../components/Profile';
import { RetryButton } from '../../components/ReadFailed';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { eventOf } from '../../model/events';
import { useLinkPhase } from '../../model/link';
import { replyInfo } from '../../model/replyInfo';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import { status } from '../../model/status';
import type { Conversation } from '../../model/types';
import { useAssistantName } from '../../model/who';
import { creatingReq, startedFrom } from '../chat/chatCore';
import type { Req } from '../chat/chatCore';
import { chatState } from '../chat/chatState';
import { chatRows, startedRows } from '../chat/items';
import { namedIn } from './conv-rules';
import { logOf } from './ConvPane';
import { focusLog } from './focus';
import { useGone } from './gone-timeline';
import { LogMsg, LogNote, LogTyping, peerOf } from './LogParts';
import { gapOf } from './row-gaps';
import { weave } from './rows';
import type { TlRow } from './rows';
import { enterLog } from './swap';
import { anchorOf, dividerSeqOf, openOf } from './timeline-rules';
import { getOpen, placeOf, savePlace, setOpen } from './timeline-state';
import { useRead } from './useRead';

/* 当前会话的时间线，自己就是窗格的滚动区。网页会话的消息由 chat/items.tsx 画，别的由 LogParts.tsx 画，
   排好的一条条（TlRow）补上换日和分隔线（rows.tsx），再定行距、收起移出了上下文的（gone-timeline.tsx） */

const LABEL = '时间线';
const empty = (text: string) => (
  <LogNote
    label={LABEL}
    host="pane"
    title={
      <>
        <Moon size={44} />
        尚无消息
      </>
    }
  >
    {text}
  </LogNote>
);
const emptyWeb = () => empty('在下方输入消息以开始对话');

/** Telegram、命令行会话里的消息 */
function logRows(conv: Conversation, resetKey: string | null, seen: { current: Fresh }): TlRow[] {
  const rows = db.msgs(conv.id);
  if (seen.current.key !== resetKey)
    seen.current = openFresh(
      resetKey,
      rows.map((r) => r.id),
      rows[0]?.seq ?? 0,
    );
  const now = Date.now();
  const peers = rows.map(peerOf);
  const named = namedIn(
    conv.kind,
    peers.map((p) => p && (p.id || p.name)),
  );
  const out = rows.map((row, i): TlRow => {
    const who = peers[i];
    const isNew = isFresh(seen.current, row.id, row.seq > seen.current.minSeq, now);
    const failReason = row.message.metadata?.failed
      ? replyInfo.failureOfRow(conv.id, row.id)
      : undefined;
    return {
      key: row.id,
      kind: eventOf(row) ? 'line' : who ? 'peer' : 'her',
      at: Date.parse(row.createdAt),
      seq: row.seq,
      who: who && (who.id || who.name || '?'),
      row,
      draw: (head, spare) => (
        <LogMsg
          row={row}
          convId={conv.id}
          platform={conv.platform}
          named={named}
          head={head}
          spare={spare}
          isNew={isNew}
          failReason={failReason}
        />
      ),
    };
  });
  if (status.conv.has(conv.id))
    out.push({ key: 'typing', kind: 'her', at: NaN, draw: () => <LogTyping named={named} /> });
  return out;
}

/* 这个会话里发出了消息、点了重试：时间线要滚到最底下。返回的数交给 VirtualLog 的 jumpKey */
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

/* 消息不满一屏时贴着底排，空在上面；行距算在各条里（gone-timeline.tsx） */
const LAYOUT = { className: 'lm-tl', gap: 0, gapInItems: true, bottomAlign: true };

/* 刚发出的第一句和它的回复：新对话发出以后；会话刚建好、消息还没取到时 */
function startedLog(req: Req, resetKey: string, jump: number) {
  const rows = startedRows(req);
  return (
    <VirtualLog
      {...LAYOUT}
      label={LABEL}
      items={rows.map((r, i) => ({
        key: r.key,
        node: (
          <div
            className="tl-it"
            style={{ '--after': `${rows[i + 1] ? gapOf(r.kind, rows[i + 1]!.kind) : 0}px` }}
          >
            {r.draw(true, false)}
          </div>
        ),
      }))}
      resetKey={resetKey}
      live
      jumpKey={jump}
    />
  );
}

/* 「回到最新」出不出现：每次报告位置时看一眼，变了才告诉外面；没画出长列表（换成了提示）、卸掉时告诉外面不出现 */
function useFar(onFar: (far: boolean) => void) {
  const last = useRef(false);
  const shown = useRef(false);
  const tell = useCallback(
    (far: boolean) => {
      if (far === last.current) return;
      last.current = far;
      onFar(far);
    },
    [onFar],
  );
  useEffect(() => {
    if (!shown.current) tell(false);
  });
  useEffect(() => () => tell(false), [tell]);
  return {
    report: (s: ScrollState) => tell(jumpShown(s.fromBottom, s.viewH, s.parked)),
    /** 这一次渲染有没有画出长列表 */
    setLogShown: (v: boolean) => {
      shown.current = v;
    },
  };
}

/* 还没建的新对话：发出第一句以后，服务还没回应时，先显示发出的那条 */
function NewTimeline() {
  useBusRev(['chat:flight', 'reply:info', 'conv:messages']);
  useStore(chatState, (s) => s.creating);
  const jump = useJumpOnSend(null);
  const req = creatingReq();
  return req ? startedLog(req, 'new', jump) : emptyWeb();
}

function ConvTimeline({
  convId,
  wrap,
  onFar,
}: {
  convId: string;
  wrap: RefObject<HTMLElement | null>;
  onFar: (far: boolean) => void;
}) {
  useBusRev([
    'message',
    'conv:messages',
    'conv:update',
    'conv:remove',
    'reply:start',
    'reply:end',
    'reply:abort',
    'reply:error',
    'status',
    'data:reset',
    'link',
    'chat:flight',
    'reply:info',
  ]);
  const phase = useLinkPhase();
  const conv = db.conv(convId);
  const info = db.msgInfo.get(convId);
  const hasInfo = !!info;
  const web = conv?.platform === 'web';
  const jump = useJumpOnSend(convId);
  const gone = useGone(wrap, convId);
  const luoli = useAssistantName();
  const { report, setLogShown } = useFar(onFar);
  /* 打开会话：取最近一批消息。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);

  /* 「打开」那一刻定下的：换会话或重新取才重算 */
  let open = getOpen();
  if (conv && info?.state === 'ready' && (open?.conv !== convId || open.token !== info.token)) {
    open = openOf({
      conv: convId,
      token: info.token,
      web,
      unread: conv.unread,
      readSeq: conv.readSeq,
      hasMore: info.hasMore,
      rows: db.msgs(convId),
    });
    setOpen(open);
  }
  const resetKey = info ? `${convId}:${info.token}` : null;
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  const onPlace = useRead(convId, wrap, resetKey);
  /* 摆好时用的位置：换到这个会话、重新取了一遍时取记着的，摆好一次就作废 */
  const resume = useRef<{ key: string | null; place: ReturnType<typeof placeOf> }>(null);
  if (resume.current?.key !== resetKey) resume.current = { key: resetKey, place: placeOf(convId) };

  /* 等了一会儿才取到的：到的时候淡进来 */
  const waited = useRef(false);
  const waiting = info?.state === 'loading';
  useLayoutEffect(() => {
    if (waited.current && !waiting) enterLog(logOf(wrap));
    waited.current = waiting;
  }, [waiting, wrap]);

  const note = (title?: string, text?: string, action?: ReactNode, wait?: boolean) => {
    setLogShown(false);
    return (
      <LogNote label={LABEL} host="pane" title={title} action={action} wait={wait}>
        {text}
      </LogNote>
    );
  };
  if (!conv) return note('未选择会话', '在左栏选择一个会话');
  // 刚从新对话发出第一句、切过来，消息还没取到（服务的 SSE 不通时 phase 也是 down，但这个请求是通的）
  const started = web && (!info || waiting) ? startedFrom(convId) : undefined;
  if (started) {
    setLogShown(true);
    return startedLog(started, 'new:' + convId, jump);
  }
  // 连不上、消息又没取到过：「重试」等于「立即重连」，连上后消息自己会取
  if (phase === 'down' && info?.state !== 'ready')
    return note('消息读取失败', undefined, <RetryButton />);
  if (!info || waiting) return note('加载中…', undefined, undefined, true);
  if (info.state === 'error')
    return note(
      '消息读取失败',
      info.error,
      <Button size="sm" onClick={() => getSource().openConversation(convId)}>
        重试
      </Button>,
    );

  const rows = db.msgs(convId);
  const dividerSeq = dividerSeqOf(open, rows, info.hasMore);
  const said = web ? chatRows(convId, rows, resetKey, seen) : logRows(conv, resetKey, seen);
  const segs = db.segs(convId);
  if (!said.length && !segs.length) {
    setLogShown(false);
    return web ? emptyWeb() : empty('有人发言后会出现在这里');
  }
  const items = gone.layout(weave(said, { segs, hasMore: info.hasMore, dividerSeq }), luoli);
  const anchor = anchorOf(
    resume.current.place,
    (k) => items.some((it) => it.key === k),
    dividerSeq,
    open,
  );
  setLogShown(true);
  return (
    <VirtualLog
      {...LAYOUT}
      // 只有段的分隔线、没有消息时从顶上排，贴着底的话它孤零零地挂在输入区上面
      bottomAlign={said.length > 0}
      // 这一处的时间线只属于这个会话（换会话是整个重建），resetKey 变只会是占位换成真的、重新取了一遍
      keepPush
      label={LABEL}
      live={web}
      items={items}
      resetKey={resetKey}
      anchorKey={anchor.key}
      anchorTop={anchor.top}
      onPositioned={() => {
        resume.current!.place = null;
      }}
      topNotice={
        info.older === 'loading' ? (
          <Notice role="status">加载中…</Notice>
        ) : info.older === 'error' ? (
          <Notice tone="danger">
            更早的消息读取失败
            <Button
              size="xs"
              onClick={() => {
                getSource().loadOlder(convId, true);
                focusLog();
              }}
            >
              重试
            </Button>
          </Notice>
        ) : null
      }
      onScrollState={(s) => {
        savePlace(convId, s.atBottom ? undefined : s.view);
        report(s);
        onPlace(s);
      }}
      jumpKey={web ? jump : undefined}
      unstickKey={gone.unstickKey}
      onRowsMoved={gone.onRowsMoved}
    />
  );
}

/** 当前会话的时间线（convId 是 null 时是还没建的新对话）。wrap：外面装着它的容器；onFar：「回到最新」的钮出不出现 */
export const Timeline = memo(function Timeline({
  convId,
  wrap,
  onFar,
}: {
  convId: string | null;
  wrap: RefObject<HTMLElement | null>;
  onFar: (far: boolean) => void;
}) {
  /* 正文里能点的 @用户名：点了弹出资料卡 */
  const mention = useCallback(
    (p: MentionLinkProps) => (convId ? <MentionLink convId={convId} {...p} /> : null),
    [convId],
  );
  return convId ? (
    <ChatMentionLink key={convId} value={mention}>
      <ConvTimeline convId={convId} wrap={wrap} onFar={onFar} />
    </ChatMentionLink>
  ) : (
    <NewTimeline key="new" />
  );
});
