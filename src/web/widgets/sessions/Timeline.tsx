import { memo, useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { useStore } from '@luoli/ui/store';
import { VirtualLog } from '@luoli/ui/scroll';
import type { LogItem, ScrollState } from '@luoli/ui/scroll';
import { isSliding, maxScrollTop } from '@luoli/ui/slide';
import { wheelDir } from '@luoli/ui/wheel';
import { ChatMentionLink } from '@luoli/ui/chat';
import type { MentionLinkProps } from '@luoli/ui/chat';
import { Button, Empty, Notice } from '@luoli/ui/controls';
import { MentionLink } from '../../components/Profile';
import { jumpShown } from '../../components/jump-rules';
import { RetryButton } from '../../components/ReadFailed';
import { isFresh, openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { desk } from '../../state/desk';
import { motionBusy, morphStore } from '../../shell/morph';
import { bus } from '../../model/bus';
import { useBusRev } from '../../model/rev';
import { db } from '../../model/db';
import { link, useLinkPhase } from '../../model/link';
import { replyInfo } from '../../model/replyInfo';
import { useAssistantName } from '../../model/who';
import { getSource } from '../../model/source';
import { status } from '../../model/status';
import { watchRead } from '../../model/sync';
import type { MsgRow, Segment } from '../../model/types';
import type { ConversationRow } from '../../../server/types';
import { creatingReq, startedFrom } from '../chat/chatCore';
import type { Req } from '../chat/chatCore';
import { chatItems, EMPTY_KEY, EMPTY_WEB, segItem, startedItems } from '../chat/items';
import { useGone } from './gone-timeline';
import { logOf } from './ConvPane';
import { LogMsg, LogNote, newDivider, peerOf } from './LogParts';
import { followsNew, readTarget, settledOf } from './read-rules';
import { TypingView } from './SegView';
import { chatState } from '../chat/chatState';
import { anchorOf, dividerSeqOf, openOf, startOf } from './timeline-rules';
import type { Place } from './timeline-rules';
import { getOpen, initialPlace, placeOf, savePlace, setOpen, tlSync } from './timeline-state';
import type { TlHost } from './timeline-state';

/* 时间线：聊天气泡、段分隔与摘要、折叠的工具调用和思考内容。桌面上「会话」卡片里和全屏里是同一个东西（host 说是哪一处），只是窄一些。
   用 @tanstack/react-virtual 排（动态高度，贴底）。数据按需取：打开会话时取最近一批（有未读就一次取到分隔线那条），滚到顶部时取更早的一批。
   两种会话的画法：网页会话自己在右、洛璃在左（chat/items.tsx，这个标签页发出的回复逐字出来，生成中、排队、出错重试都在）；
   别的会话（Telegram、命令行）洛璃在右、别人在左（sessions/LogParts.tsx，带头像，正在回复时是三个点）。写新对话（还没建）时是一块空的。
   「打开」的规矩只在选中一个会话的那一刻用（timeline-rules.ts）：有未读（未读数大于 0）停在分隔线「以下是新消息」那里，它在第一条未读前面（网页会话是洛璃的第一条，别的会话是已读位置之后的第一条，不管是谁发的）；
   没有未读就到底，不画分隔线。那一刻定下的几样两边共用（timeline-state.ts）。进全屏、还原时停在原来看的位置：按视野里的第一条消息和它离顶边多远对上，不按像素。
   已读：滚到最底下、浏览器窗口有焦点才算（判定见 read-rules.ts）：已读位置落后于最后一条消息就标已读，不管未读数是不是 0（只有洛璃新回复的群，已读位置也要往前走）；
   正看着时来的新消息一来就算读过（followsNew、sync.ts 的 watchRead），未读数不闪一下；
   卡片的时间线在桌面上没有全屏、形变也走完时算，全屏的在窗口停稳时算；形变走完、窗口重新得到焦点时主动再查一次（那一刻没有滚动事件）。
   「到底部」的钮：时间线告诉外面离底够不够远（onFar），钮由外面画（components/JumpDown.tsx）。
   放在主栏里（库的 Col、ColScroll）或卡片的窗格里（Pane）：时间线自己就是滚动区，栏头、卡片里的标题行盖在上面，内容从它下面滚过去（VirtualLog）。 */

/** 别的会话（Telegram、命令行）没有消息时的一句话 */
const EMPTY_OTHER = '有人发言后会出现在这里';

/* 时间线的条目：段分隔、空状态、打字气泡直接带着要画的节点；消息只带 row，画的时候再决定是不是新来的 */
type Entry = LogItem | { key: string; row: MsgRow };
function entriesOf(convId: string, unreadSeq: number | null): Entry[] {
  const segs = db.segs(convId),
    list = db.msgs(convId);
  const hasMore = db.msgInfo.get(convId)?.hasMore ?? false;
  const firstSeq = list[0]?.seq ?? 0;
  const out: Entry[] = [];
  const segLine = (seg: Segment) => {
    const line = segItem(seg, hasMore, firstSeq);
    if (line) out.push(line);
  };
  let si = 0;
  for (const row of list) {
    while (si < segs.length && segs[si].startSeq <= row.seq) segLine(segs[si++]);
    if (row.seq === unreadSeq) out.push(newDivider());
    out.push({ key: row.id, row });
  }
  while (si < segs.length) segLine(segs[si++]);
  if (!list.length)
    out.push({
      key: EMPTY_KEY,
      node: <Empty title="尚无消息">{EMPTY_OTHER}</Empty>,
    });
  // 和消息一样套一层 .lm：气泡在纵向的 flex 里才能靠右
  if (status.conv.has(convId))
    out.push({
      key: 'typing',
      node: (
        <div className="lm">
          <TypingView side="end" />
        </div>
      ),
    });
  return out;
}

/* 这个会话里发出了消息、点了重试：时间线要滚到最底下（卡片里的和全屏里的两份都收到）。返回的数交给 VirtualLog 的 jumpKey */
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

/* 时间线两边的版面：全屏里放在主栏的滚动区里（underHead），气泡按主栏的宽度算（cqw）；卡片里放在窗格里，留白沿用卡片原来的。
   消息不满一屏时贴着底排（bottomAlign）。网页会话多一个 cx-tl（自己在右、洛璃在左，洛璃的框按内容收紧） */
const layoutOf = (host: TlHost, web: boolean) => ({
  className: (host === 'full' ? 'lm-tl' : 'dk-tl') + (web ? ' cx-tl' : ''),
  underHead: host === 'full',
  gap: 14,
  // 网页会话以外的行距收进各条里（styles/gone.css 的 .tl-it）
  gapInItems: !web,
  // 消息不满一屏时贴着底排，空在上面（卡片和全屏一样）
  bottomAlign: true,
});

/* 刚发出的第一句和它的回复（新对话发出以后；会话刚建好、消息还没取到时）：只有这几条的长列表 */
const startedLog = (host: TlHost, req: Req, resetKey: string, jump: number) => (
  <VirtualLog
    {...layoutOf(host, true)}
    label="时间线"
    items={startedItems(req)}
    resetKey={resetKey}
    live
    jumpKey={jump}
  />
);

/* 离底够不够远：每次报告位置时看一眼，变了才告诉外面（外面是 React 状态，值没变就别设）；这个时间线卸掉、换成提示时告诉外面「不远」 */
function useFar(onFar: (far: boolean) => void) {
  const last = useRef<boolean | null>(null);
  const shown = useRef(false);
  /** 这一次渲染有没有画出长列表：没画（换成了提示）就告诉外面「不远」 */
  const setLogShown = (v: boolean) => {
    shown.current = v;
  };
  useEffect(() => {
    if (!shown.current && last.current !== false) {
      last.current = false;
      onFar(false);
    }
  });
  useEffect(
    () => () => {
      onFar(false);
    },
    [onFar],
  );
  const report = useCallback(
    (s: ScrollState) => {
      const f = jumpShown(s.fromBottom, s.viewH);
      if (f !== last.current) {
        last.current = f;
        onFar(f);
      }
    },
    [onFar],
  );
  return { report, setLogShown };
}

/* 还没建的新对话：发出第一句以后，服务还没回应时，先显示发出的那条 */
function NewTimeline({ host, onFar }: { host: TlHost; onFar: (far: boolean) => void }) {
  useBusRev(['chat:flight', 'reply:info', 'conv:messages']);
  useStore(chatState, (s) => s.creating);
  const jump = useJumpOnSend(null);
  const { setLogShown } = useFar(onFar);
  const req = creatingReq();
  const note = (
    <LogNote label="时间线" title="尚无消息" host={host}>
      {EMPTY_WEB}
    </LogNote>
  );
  if (!req) {
    setLogShown(false);
    return note;
  }
  setLogShown(true);
  return startedLog(host, req, 'new', jump);
}

function ConvTimeline({
  convId,
  host,
  wrap,
  onFar,
}: {
  convId: string;
  host: TlHost;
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
  /* 卡片的时间线：还原回桌面前全屏把位置交给了它（rev 变了），重新摆到那里 */
  const syncRev = useStore(tlSync, (s) => (host === 'card' ? s.rev : 0));
  /* 打开会话：取最近一批消息。重新连上服务（数据整批换了）后重新取 */
  useEffect(() => {
    if (conv && phase === 'ready') getSource().openConversation(convId);
  }, [convId, !!conv, phase, hasInfo]);

  /* 「打开」那一刻定下的（两边共用）：换会话或重新取才重算。已读位置之后的第一条消息还没取到时（未读超过一次能取的 1000 条）：
     先不画分隔线，停在取到的最上面；往上翻取到它以后再画 */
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
  /* 新来的气泡淡入（动画放完之前重渲染也算刚出现，见 lib/fresh.ts）；打开时已有的、往上翻取回的更早的消息不放 */
  const seen = useRef<Fresh>(openFresh(null, [], 0));
  /* 滚动位置（VirtualLog 报告）：在最底下就标已读，快到顶就取更早的 */
  const scroll = useRef<ScrollState>({
    atBottom: false,
    nearTop: false,
    fromBottom: 0,
    viewH: 0,
  });
  const lastReset = useRef<string | null>(null);
  if (lastReset.current !== resetKey) {
    lastReset.current = resetKey;
    scroll.current = { atBottom: false, nearTop: false, fromBottom: 0, viewH: 0 };
  }
  /* 第一次摆好时用的位置：新建这个时间线时取记着的（进全屏时是卡片的，切回来时是全屏自己的），还原回桌面时卡片取全屏交来的；摆好一次就作废 */
  const resume = useRef<Place | null | undefined>(undefined);
  if (resume.current === undefined) resume.current = initialPlace(host);
  const seenRev = useRef(syncRev);
  if (seenRev.current !== syncRev) {
    seenRev.current = syncRev;
    resume.current = placeOf(host);
  }
  /* 这一处的时间线现在算不算看得见、停稳的那一个（read-rules.ts 的 settledOf） */
  const settled = () => settledOf(host, desk.get().full?.id ?? null, motionBusy());
  /* 消息取到了、连着核心服务，才谈得上读过、取更早的 */
  const usable = () => {
    const i = db.msgInfo.get(convId);
    return i?.state === 'ready' && link.get().phase === 'ready' ? i : undefined;
  };
  const loadedSeq = () => db.msgs(convId).at(-1)?.seq ?? 0;
  const targetOf = (c: ConversationRow, atBottom: boolean, loaded = loadedSeq()) =>
    readTarget({
      atBottom,
      lastSeq: c.last?.seq ?? null,
      readSeq: c.readSeq,
      loadedSeq: loaded,
      // 有人在看：标签页在前台，而且浏览器窗口有焦点（切到别的程序时没有）
      active: document.visibilityState === 'visible' && document.hasFocus(),
      settled: settled(),
    });
  const check = () => {
    const c = db.conv(convId);
    const i = usable();
    if (!c || !i) return;
    const { atBottom, nearTop } = scroll.current;
    if (nearTop && i.hasMore && i.older === 'idle') getSource().loadOlder(convId);
    const seq = targetOf(c, atBottom);
    if (seq !== null) getSource().markRead(convId, seq);
  };
  /* 正看着时来了新消息：消息先到、会话那一行紧跟着到。消息到的那一刻（还没画出来）记下时间线会不会跟着它到底，那一行到时据此当场算读过 */
  const followed = useRef(0);
  const isRead = (row: ConversationRow) => {
    if (row.id !== convId) return false;
    const last = row.last?.seq ?? 0;
    // 新对话的第一句，消息还没取到、还没摆出来：发出的那句和她的回复已经照请求画着（startedLog），贴着底
    if (startedFrom(convId) && getOpen()?.token !== db.msgInfo.get(convId)?.token)
      return targetOf(row, true, last) !== null;
    return !!usable() && targetOf(row, last <= followed.current) !== null;
  };
  const isReadRef = useRef(isRead);
  isReadRef.current = isRead;
  useEffect(() => {
    const offs = [
      bus.on('message', (e) => {
        const el = e.convId === convId ? logOf(wrap) : null;
        if (!el || !e.row) return;
        const fromBottom = maxScrollTop(el) - el.scrollTop;
        if (followsNew({ sliding: isSliding(el), fromBottom, wheelDir: wheelDir(el) }))
          followed.current = e.row.seq;
      }),
      watchRead((row) => isReadRef.current(row)),
    ];
    return () => offs.forEach((off) => off());
  }, [convId, wrap]);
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
    savePlace(
      host,
      s.atBottom ? { conv: convId, at: 'bottom' } : s.view ? { conv: convId, at: s.view } : null,
    );
    report(s);
    /* 放一拍再查：窗口挂上和起形变在同一个同步调用里（actions.ts 的 openFull、switchFull），挂上时的第一次报告早于形变，那时看不到形变 */
    queueMicrotask(() => checkRef.current());
  };
  /* 窗口重新得到焦点、标签页回到前台：再查一次（失去焦点时来的新消息，回到窗口才算读过） */
  useEffect(() => {
    const on = () => checkRef.current();
    document.addEventListener('visibilitychange', on);
    window.addEventListener('focus', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
      window.removeEventListener('focus', on);
    };
  }, []);

  /* 没有内容时：一块居中的 Empty，也是滚动区（栏头、卡片的标题行盖在上面）。连不上核心服务时不写「连接中断」（顶栏说过了）：
     已经取到的消息照样留着；还没取到的什么也不写 */
  const note = (title?: string, text?: string, action?: ReactNode) => {
    setLogShown(false);
    return (
      <LogNote label="时间线" title={title} action={action} host={host}>
        {text}
      </LogNote>
    );
  };
  if (!conv) return note('未选择会话', '在左栏选择一个会话');
  // 刚从新对话发出第一句、切过来，消息还没取到（服务的 SSE 不通时 phase 也是 down，但这个请求是通的）：先显示发出的那句和它的回复
  const started = web && (!info || info.state === 'loading') ? startedFrom(convId) : undefined;
  if (started) {
    setLogShown(true);
    return startedLog(host, started, 'new:' + convId, jump);
  }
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
  // 分隔线：第一条未读前面；它还没取到（更早的消息没取完）时先不画
  const dividerSeq = dividerSeqOf(open, rows, info.hasMore);
  let items: LogItem[];
  if (web) {
    items = chatItems(convId, rows, info.hasMore, resetKey, seen, dividerSeq);
  } else {
    const raw = entriesOf(convId, dividerSeq);
    /* 群友的头像：同一个人连着说的只有第一条带；段的分隔线、「以下是新消息」、事件、洛璃的消息把一串断开（它们的 who 是 null） */
    const whos = raw.map((e) => ('row' in e ? peerOf(e.row) : null));
    const at = gone.layout(
      raw.map((e) => e.key),
      raw.map((e) => ('row' in e ? e.row : null)),
      whos.map((w) => (w ? w.id || w.name : null)),
      luoli,
    );
    if (seen.current.key !== resetKey)
      seen.current = openFresh(
        resetKey,
        rows.map((r) => r.id),
        rows[0]?.seq ?? 0,
      );
    const now = Date.now();
    items = raw.map((e, i): LogItem => {
      if (!('row' in e)) return { ...e, node: at.other(e.node) };
      const isNew = isFresh(seen.current, e.key, e.row.seq > seen.current.minSeq, now);
      const failReason =
        e.row.role === 'assistant' && e.row.message.metadata?.failed
          ? replyInfo.failureOfRow(convId, e.row.id)
          : undefined;
      return {
        key: e.key,
        loose: at.loose(i),
        node: at.message(i, (head, spare) => (
          <LogMsg
            row={e.row}
            who={whos[i]}
            convId={convId}
            platform={conv.platform}
            head={head}
            spare={spare}
            isNew={isNew}
            failReason={failReason}
          />
        )),
      };
    });
  }
  // 一条消息也没有（也没有段的分隔线）：和还没建的新对话一样居中写一句，不当成一条放进长列表（那样会贴着底排）
  if (items.length === 1 && items[0].key === EMPTY_KEY)
    return note('尚无消息', web ? EMPTY_WEB : EMPTY_OTHER);
  /* 打开时停在哪：画了分隔线就停在分隔线（离浮着的标题下沿 40px；渐变带最长 82px，分隔线可能落在带里，但那里按指数曲线几乎不糊，看得清）；
     第一条未读还没取到、没画分隔线时停在取到的最上面那条；没有未读到底。摆好用记着的位置时按它（timeline-rules.ts） */
  const start = startOf(resume.current ?? null, convId, (k) => items.some((it) => it.key === k));
  const anchor = anchorOf(start, dividerSeq, open);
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
  setLogShown(true);
  return (
    <VirtualLog
      {...layoutOf(host, web)}
      // 只有段的分隔线、没有消息（「尚无消息」那一条在里面）时从顶上排，贴着底的话那条提示会孤零零地挂在输入区上面
      bottomAlign={!items.some((it) => it.key === EMPTY_KEY)}
      // 这一处的时间线只属于这个会话（换会话是整个重建），resetKey 变只会是占位换成真的、重新取了一遍
      keepPush
      label="时间线"
      live={web}
      items={items}
      resetKey={resetKey && `${resetKey}:${syncRev}`}
      anchorKey={anchor.key}
      anchorTop={anchor.top}
      onPositioned={() => {
        resume.current = null;
      }}
      topNotice={topNotice}
      onScrollState={onScrollState}
      jumpKey={web ? jump : undefined}
      unstickKey={gone.unstickKey}
      onRowsMoved={gone.onRowsMoved}
    />
  );
}

/* 正文里能点的 @用户名（库的 Hl 认出来、交给这里画）：点了弹出资料卡（components/Profile.tsx）。时间线里的气泡（人的、洛璃的）都算 */
function Mentions({ convId, children }: { convId: string; children: ReactNode }) {
  const link = useCallback(
    (p: MentionLinkProps) => <MentionLink convId={convId} {...p} />,
    [convId],
  );
  return <ChatMentionLink value={link}>{children}</ChatMentionLink>;
}

/** 当前会话的时间线（convId 是 null 时是还没建的新对话）。wrap：外面装着它的容器；onFar：离底够不够远（「到底部」的钮出不出现） */
export const Timeline = memo(function Timeline({
  convId,
  host,
  wrap,
  onFar,
}: {
  convId: string | null;
  host: TlHost;
  wrap: RefObject<HTMLElement | null>;
  onFar: (far: boolean) => void;
}) {
  return convId ? (
    <Mentions key={convId} convId={convId}>
      <ConvTimeline convId={convId} host={host} wrap={wrap} onFar={onFar} />
    </Mentions>
  ) : (
    <NewTimeline key="new" host={host} onFar={onFar} />
  );
});
