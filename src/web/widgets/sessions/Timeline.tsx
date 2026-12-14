import { useEffect, useRef, useState } from 'react';
import { VirtualLog } from '@luoli/ui/scroll';
import { skyLogHooks } from '../../components/bubble-sky';
import type { LogItem, ScrollState } from '@luoli/ui/scroll';
import { ChatTyping } from '@luoli/ui/chat';
import type { ChatSide } from '@luoli/ui/chat';
import { useGlass } from '../../components/Bubble';
import { Button, Chevron, Empty, Notice, Time } from '@luoli/ui/controls';
import { RetryButton } from '../../components/ReadFailed';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { desk } from '../../state/desk';
import { motionBusy, morphStore } from '../../shell/morph';
import { useBusRev } from '../../model/rev';
import { db } from '../../model/db';
import { link, useLinkPhase } from '../../model/link';
import { replyInfo } from '../../model/replyInfo';
import { getSource } from '../../model/source';
import { status } from '../../model/status';
import type { MsgRow, Segment } from '../../model/types';
import { useAssistantName } from '../../model/who';
import { LogMsg, LogNew, LogNote, peerOf } from './LogParts';
import { headOf } from './preview-rules';
import { readTarget } from './read-rules';

/* 时间线：聊天气泡、段分隔与摘要、折叠的工具调用和思考内容。用 @tanstack/react-virtual 排（动态高度，贴底）。
   数据按需取：打开会话时取最近一批（有未读就一次取到分隔线那条），滚到顶部时取更早的一批。
   打开时：有未读（未读数大于 0）停在分隔线「以下是新消息」那里，它在已读位置之后的第一条消息前面，不管是谁发的；没有未读就到底，不画分隔线。
   滚到最底下才算看过：已读位置落后于最后一条消息就标已读，不管未读数是不是 0（只有洛璃新回复的会话，已读位置也要往前走）。
   打开、切换过来的形变走完才算（判定见 read-rules.ts）：打开到一半退回的不算；形变走完的下一帧再查一次（那一刻没有滚动事件）。
   放在主栏里（库的 Col、ColScroll）：时间线自己就是主栏的滚动区，栏头盖在上面，内容从它下面滚过去（VirtualLog 的 underHead）。
   气泡、事件、头像、「以下是新消息」用的零件和桌面卡片的预览同一套（LogParts.tsx）。 */
const SEG_REASON = {
  first: '会话开始',
  idle: '空闲 4 小时后开始新的一段',
  compress: '上下文太长，压缩后开始新的一段',
  manual: '手动压缩',
  clear: '清空',
};

function SegView({ seg }: { seg: Segment }) {
  const [open, setOpen] = useState(false);
  const sumRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && motionOn() && sumRef.current)
      sumRef.current.animate(
        [
          { opacity: 0, transform: 'translateY(-6px)' },
          { opacity: 1, transform: 'none' },
        ],
        { duration: 260, easing: EASE_OUT_CSS },
      );
  }, [open]);
  return (
    <div className="seg">
      <div className="seg-line">
        {seg.startedBy?.name ? (
          <span className="seg-text">
            <span className="seg-reason">{SEG_REASON[seg.startReason]}</span>
            <span className="seg-dot"> · </span>
            <span className="seg-who" title={seg.startedBy.name}>
              {seg.startedBy.name}
            </span>
            <span className="seg-time">
              {' · '}
              <Time clock value={Date.parse(seg.createdAt)} />
            </span>
          </span>
        ) : (
          <span>
            {SEG_REASON[seg.startReason]} · <Time clock value={Date.parse(seg.createdAt)} />
          </span>
        )}
        {seg.priorSummary && (
          <Button size="xs" aria-expanded={open} onClick={() => setOpen(!open)}>
            摘要
            <Chevron edge="end" />
          </Button>
        )}
      </div>
      {seg.priorSummary && open && (
        <div className="seg-sum ll-inset" ref={sumRef}>
          <b>这一段开始时的摘要</b>
          {seg.priorSummary}
        </div>
      )}
    </div>
  );
}
/** 正在回复：洛璃的气泡里三个点（库的 ChatTyping）。side：时间线里在右，对话部件里在左 */
export function TypingView({ side }: { side: ChatSide }) {
  const luoli = useAssistantName();
  const glass = useGlass();
  return <ChatTyping side={side} name={luoli} glass={glass} />;
}
/* 时间线的条目：段分隔、空状态、打字气泡直接带着要画的节点；消息只带 row，画的时候再决定是不是新来的 */
type Entry = LogItem | { key: string; row: MsgRow };
function entriesOf(convId: string, unreadSeq: number | null): Entry[] {
  const segs = db.segs(convId),
    list = db.msgs(convId);
  const hasMore = db.msgInfo.get(convId)?.hasMore ?? false;
  const firstSeq = list[0]?.seq ?? 0;
  const out: Entry[] = [];
  const segLine = (seg: Segment) => {
    // 还有更早的消息没取：开始在已取到的最早一条之前的段，它的分隔线在更上面
    if (hasMore && seg.startSeq < firstSeq) return;
    out.push({ key: 'seg-' + seg.startSeq, est: 40, node: <SegView seg={seg} /> });
  };
  let si = 0;
  for (const row of list) {
    while (si < segs.length && segs[si].startSeq <= row.seq) segLine(segs[si++]);
    if (unreadSeq !== null && row.seq === unreadSeq)
      out.push({ key: 'new-divider', est: 40, node: <LogNew /> });
    out.push({ key: row.id, row });
  }
  while (si < segs.length) segLine(segs[si++]);
  if (!list.length)
    out.push({
      key: 'empty',
      node: <Empty title="尚无消息">有人发言后会出现在这里</Empty>,
    });
  if (status.conv.has(convId)) out.push({ key: 'typing', node: <TypingView side="end" /> });
  return out;
}

/* 切到别的全屏时看着的地方：每次滚动都记下（不在最底下才有），下次这个会话在新打开的窗口里第一次摆好时停在原处；
   窗口里换到别的会话再换回来不算，关回桌面再打开也不算（那时照打开的规矩：停在分隔线或最底下）。放在模块里，窗口每次打开都是新建的 */
let leftAt: { conv: string; key: string; top: number } | null = null;

export function Timeline({ convId }: { convId: string | null }) {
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
  ]);
  const phase = useLinkPhase();
  const conv = db.conv(convId);
  const info = convId ? db.msgInfo.get(convId) : undefined;
  const hasInfo = !!info;
  /* 打开会话：取最近一批消息。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (convId && conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);

  /* 「打开」的那一刻定下的：有没有未读、当时的已读位置、停在哪一条。之后标了已读分隔线也不动，换会话或重新取才重算。
     已读位置之后的第一条消息还没取到时（未读超过一次能取的 1000 条）：先不画分隔线，停在取到的最上面；
     往上翻取到它以后再画 */
  const open = useRef<{
    conv: string;
    token: number;
    hadUnread: boolean;
    readSeq: number;
    anchorId: string | null;
  } | null>(null);
  if (convId && conv && info?.state === 'ready') {
    if (open.current?.conv !== convId || open.current.token !== info.token) {
      const rows = db.msgs(convId);
      const hadUnread = conv.unread > 0;
      const covered = !info.hasMore || (rows[0] !== undefined && rows[0].seq <= conv.readSeq);
      const stop = hadUnread
        ? covered
          ? rows.find((r) => r.seq > conv.readSeq)
          : rows[0]
        : undefined;
      open.current = {
        conv: convId,
        token: info.token,
        hadUnread,
        readSeq: conv.readSeq,
        anchorId: stop?.id ?? null,
      };
    }
  }
  const resetKey = convId && info ? `${convId}:${info.token}` : null;
  /* 新来的气泡淡入（动画放完之前重渲染也算刚出现，见 lib/fresh.ts）；打开时已有的、往上翻取回的更早的消息不放 */
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  /* 滚动位置（VirtualLog 报告）：在最底下就标已读，快到顶就取更早的 */
  const scroll = useRef<ScrollState>({ atBottom: false, nearTop: false });
  const lastReset = useRef<string | null>(null);
  if (lastReset.current !== resetKey) {
    lastReset.current = resetKey;
    scroll.current = { atBottom: false, nearTop: false };
  }
  /* 这个窗口里第一次摆好时用的位置：只对窗口一打开时选中的那个会话有效，摆好一次就作废 */
  const resume = useRef<typeof leftAt>(undefined);
  if (resume.current === undefined)
    resume.current = leftAt && leftAt.conv === convId ? leftAt : null;
  /* 窗口关回桌面时作废（切到别的全屏时窗口卸掉，这时 desk.full 已经是别的部件）；关回桌面再从卡片打开，照打开的规矩停 */
  useEffect(
    () => () => {
      if (!desk.get().full) leftAt = null;
    },
    [],
  );
  const check = () => {
    if (!convId) return;
    const c = db.conv(convId);
    const i = db.msgInfo.get(convId);
    if (!c || i?.state !== 'ready' || link.get().phase !== 'ready') return;
    const { atBottom, nearTop } = scroll.current;
    if (nearTop && i.hasMore && i.older === 'idle') getSource().loadOlder(convId);
    const seq = readTarget({
      atBottom,
      lastSeq: c.last?.seq ?? null,
      readSeq: c.readSeq,
      loadedSeq: db.msgs(convId).at(-1)?.seq ?? 0,
      visible: document.visibilityState === 'visible',
      settled: desk.get().full?.id === 'sessions' && !motionBusy(),
    });
    if (seq !== null) getSource().markRead(convId, seq);
  };
  /* 形变（打开、切换过来、还原）走完以后主动再查一次：停稳的那一刻没有滚动事件。晚一帧：交接那一帧不挤别的活 */
  const checkRef = useRef(check);
  checkRef.current = check;
  useEffect(() => {
    let raf = 0;
    const off = morphStore.subscribe(() => {
      if (motionBusy() || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        checkRef.current();
      });
    });
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }, []);
  const onScrollState = (s: ScrollState) => {
    scroll.current = s;
    if (convId) leftAt = s.view ? { conv: convId, ...s.view } : null;
    /* 放一拍再查：窗口挂上和起形变在同一个同步调用里（actions.ts 的 openFull、switchFull），挂上时的第一次报告早于形变，那时看不到形变 */
    queueMicrotask(check);
  };
  useEffect(() => {
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [convId]);

  /* 没有内容时：一块居中的 Empty，也是主栏的滚动区（栏头盖在上面）。连不上核心服务时主栏里不写「连接中断」（顶栏说过了）：
     已经取到的消息照样留着；还没取到的什么也不写 */
  const note = (title?: string, text?: string, action?: React.ReactNode) => (
    <LogNote label="时间线" title={title} action={action}>
      {text}
    </LogNote>
  );
  if (!convId || !conv) return note('未选择会话', '在左栏选择一个会话');
  // 连不上、消息又没取到过：和取失败同一种写法，「重试」等于「立即重连」（连上后消息自己会取）
  if (phase === 'down' && info?.state !== 'ready')
    return note('消息读取失败', undefined, <RetryButton />);
  if (!info || info.state === 'loading') return note('加载中…');
  if (info.state === 'error')
    return note(
      '消息读取失败',
      info.error,
      <Button size="sm" onClick={() => getSource().openConversation(convId)}>
        重试
      </Button>,
    );

  const rows = db.msgs(convId);
  const o = open.current;
  // 分隔线：已读位置之后的第一条消息前面；它还没取到（更早的消息没取完）时先不画
  const covered = !info.hasMore || (rows[0] !== undefined && rows[0].seq <= (o?.readSeq ?? 0));
  const dividerSeq =
    o?.hadUnread && covered ? (rows.find((r) => r.seq > o.readSeq)?.seq ?? null) : null;
  const raw = entriesOf(convId, dividerSeq);
  /* 群友的头像：同一个人连着说的只有第一条带；段的分隔线、「以下是新消息」、事件、洛璃的消息把一串断开（它们的 who 是 null） */
  const whos = raw.map((e) => ('row' in e ? peerOf(e.row) : null));
  const heads = headOf(whos.map((w) => (w ? w.id || w.name : null)));
  if (seen.current.key !== resetKey)
    seen.current = openFresh(
      resetKey,
      rows.map((r) => r.id),
      rows[0]?.seq ?? 0,
    );
  const now = Date.now();
  const items = raw.map((e, i): LogItem => {
    if (!('row' in e)) return e;
    const isNew = isFresh(seen.current, e.key, e.row.seq > seen.current.minSeq, now);
    const failReason =
      e.row.role === 'assistant' && e.row.message.metadata?.failed
        ? replyInfo.failureOfRow(convId, e.row.id)
        : undefined;
    return {
      key: e.key,
      node: (
        <LogMsg
          row={e.row}
          who={whos[i]}
          platform={conv?.platform}
          head={heads[i]}
          isNew={isNew}
          failReason={failReason}
        />
      ),
    };
  });
  /* 打开时停在哪：画了分隔线就停在分隔线（离浮着的标题下沿 40px；渐变带最长 82px，分隔线可能落在带里，但那里按指数曲线几乎不糊，看得清）；
     第一条未读还没取到、没画分隔线时停在取到的最上面那条 */
  const back =
    resume.current &&
    resume.current.conv === convId &&
    items.some((it) => it.key === resume.current!.key)
      ? resume.current
      : null;
  const anchorKey = back ? back.key : dividerSeq !== null ? 'new-divider' : (o?.anchorId ?? null);
  const topNotice =
    info.older === 'loading' ? (
      <Notice role="status" className="log-pill">
        加载中…
      </Notice>
    ) : info.older === 'error' ? (
      <Notice tone="danger" className="log-pill">
        更早的消息读取失败
        <Button size="xs" onClick={() => getSource().loadOlder(convId, true)}>
          重试
        </Button>
      </Notice>
    ) : null;
  return (
    <VirtualLog
      className="lm-tl"
      underHead
      gap={14}
      {...skyLogHooks}
      items={items}
      resetKey={resetKey}
      label="时间线"
      anchorKey={anchorKey}
      anchorTop={back?.top}
      onPositioned={() => {
        skyLogHooks.onPositioned();
        resume.current = null;
      }}
      topNotice={topNotice}
      onScrollState={onScrollState}
    />
  );
}
