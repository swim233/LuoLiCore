import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { VirtualLog } from '@luoli/ui/scroll';
import { skyLogHooks } from '../../components/bubble-sky';
import type { ScrollState } from '@luoli/ui/scroll';
import { IconChat } from '../../components/icons';
import { Button, Count, Notice, Tag, Title } from '@luoli/ui/controls';
import { RetryButton } from '../../components/ReadFailed';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { IconPlus } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { openFresh } from '../../lib/fresh';
import type { Fresh } from '../../lib/fresh';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { link, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { getSource } from '../../model/source';
import { desk, getDef, hueOf } from '../../state/desk';
import { ConvList, convsOf, emptyOf, KIND_LABEL } from '../sessions/ConvList';
import { LogNote } from '../sessions/LogParts';
import { RelatedCol } from '../related/RelatedCol';
import { creatingReq, startedFrom } from './chatCore';
import { chatCur, chatState, newWebConv, switchTo } from './chatState';
import { ChatInput } from './ChatInput';
import { ChatCard, NewChatButton } from './ChatCard';
import { chatItems, startedItems } from './items';
import type { WidgetDef } from '../types';

/* 网页自己的会话：和洛璃服务的对话接口（POST /api/chat）聊天。
   对话里的历史消息和「会话」部件一样从服务取（分批，往上翻取更早的），别的标签页发的消息、写入历史的回复经 SSE 推来；
   这个标签页发出的回复，逐字的过程用 useChat 接服务的流画（chatCore.ts），写入历史后同一个气泡改画历史里的。
   全屏：三栏（库的 Col）：左边网页对话的列表和「新对话」，中间这个对话的时间线和输入区，右边这个对话的记忆、任务、信息（RelatedCol，和「会话」的右栏是同一个）；
   时间线和「会话」的是同一套：两边各留 60、栏头盖在上面，只是自己在右、洛璃在左（没有头像，左边留的 60 空着）。页面最小宽 1200，不另排更窄的版面。 */

/* 时间线：和「会话」的一样放在主栏里（underHead），气泡按它的宽度算（cqw）；这里的是网页对话，自己在右、洛璃在左 */
const TL = { className: 'lm-tl cx-tl', underHead: true, gap: 14, label: '对话' } as const;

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

/* 还没建的新对话：发出第一句以后，服务还没回应时，先显示发出的那条 */
function NewLog() {
  useBusRev(['chat:flight', 'reply:info', 'conv:messages']);
  useStore(chatState, (s) => s.creating);
  const jump = useJumpOnSend(null);
  const req = creatingReq();
  if (!req)
    return (
      <LogNote label="对话" title="尚无消息">
        在下方输入消息以开始对话
      </LogNote>
    );
  return (
    <VirtualLog
      {...TL}
      {...skyLogHooks}
      items={startedItems(req)}
      resetKey="new"
      live
      jumpKey={jump}
    />
  );
}

/* 切到别的全屏时看着的地方：每次滚动都记下（不在最底下才有），下次这个对话在新打开的窗口里第一次摆好时停在原处（和「会话」的时间线同一套，见 Timeline.tsx）；
   窗口里换到别的对话再换回来不算，关回桌面再打开也不算（那时照打开的规矩：到最底下）。放在模块里，窗口每次打开都是新建的 */
let leftAt: { conv: string; key: string; top: number } | null = null;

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
  /* 这个窗口里第一次摆好时用的位置：只对窗口一打开时选中的那个对话有效，摆好一次就作废 */
  const resume = useRef<typeof leftAt>(undefined);
  if (resume.current === undefined)
    resume.current = leftAt && leftAt.conv === convId ? leftAt : null;
  /* 窗口关回桌面时作废（切到别的全屏时窗口卸掉，这时 desk.full 已经是别的部件） */
  useEffect(
    () => () => {
      if (!desk.get().full) leftAt = null;
    },
    [],
  );
  const onScrollState = (s: ScrollState) => {
    scroll.current = s;
    leftAt = s.view ? { conv: convId, ...s.view } : null;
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

  if (!conv) return <LogNote label="对话" title="未选择对话" />;
  // 刚从新对话发出第一句、切过来，消息还没取到（服务的 SSE 不通时 phase 也是 down，但这个请求是通的）：先显示发出的那句和它的回复
  const started = !info || info.state === 'loading' ? startedFrom(convId) : undefined;
  if (started)
    return (
      <VirtualLog
        {...TL}
        {...skyLogHooks}
        items={startedItems(started)}
        resetKey={'new:' + convId}
        live
        jumpKey={jump}
      />
    );
  /* 连不上核心服务时不写「连接中断」（顶栏说过了）：已经取到的消息照样留着；从来没取到过的和取失败同一种写法，「重试」等于「立即重连」（连上后消息自己会取） */
  if (phase === 'down' && info?.state !== 'ready')
    return <LogNote label="对话" title="消息读取失败" action={<RetryButton />} />;
  if (!info || info.state === 'loading') return <LogNote label="对话" title="加载中…" />;
  if (info.state === 'error')
    return (
      <LogNote
        label="对话"
        title="消息读取失败"
        action={
          <Button size="sm" onClick={() => getSource().openConversation(convId)}>
            重试
          </Button>
        }
      >
        {info.error}
      </LogNote>
    );

  const rows = db.msgs(convId);
  const items = chatItems(convId, rows, info.hasMore, resetKey, seen);
  const back =
    resume.current &&
    resume.current.conv === convId &&
    items.some((it) => it.key === resume.current!.key)
      ? resume.current
      : null;
  const topNotice =
    info.older === 'loading' ? (
      <Notice role="status" className="log-pill">
        加载更早的消息…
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
      {...TL}
      {...skyLogHooks}
      items={items}
      resetKey={resetKey}
      live
      anchorKey={back?.key}
      anchorTop={back?.top}
      onPositioned={() => {
        skyLogHooks.onPositioned();
        resume.current = null;
      }}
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

/* 左栏列表里没有网页对话时：现状一句、下一步一句 */
const NO_WEB = { title: '尚无网页对话', text: '发送第一条消息后，对话会出现在这里' };

function ChatView() {
  useBusRev(['chat:switch', 'conv:add', 'conv:update', 'conv:remove', 'data:reset', 'message']);
  useStore(chatState, (s) => s.cur + (s.isNew ? '*' : ''));
  const phase = useLinkPhase();
  const cur = chatCur();
  const inputKey = useInputKey(cur);
  const c = db.conv(cur);
  const convs = convsOf(phase).filter((x) => x.platform === 'web');
  const def = getDef('chat');
  return (
    <>
      <Col side="left" aria-label="网页对话列表">
        <ColHead>
          <Title level="sec" count={convs.length ? `${convs.length} 个` : undefined}>
            网页对话
          </Title>
        </ColHead>
        <div className="cx-new">
          <Button
            size="sm"
            onClick={() => {
              newWebConv();
              setTimeout(() => document.getElementById('chat-input-full')?.focus());
            }}
          >
            <IconPlus />
            新对话
          </Button>
        </div>
        <ColScroll style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
          <ConvList
            convs={convs}
            selectedId={cur}
            onPick={switchTo}
            rev={db.rev}
            label="网页对话列表"
            empty={emptyOf(phase, false, NO_WEB)}
          />
        </ColScroll>
      </Col>
      <Col side="main" aria-label="消息">
        <ColHead>
          <HeadLine>
            <Title level="page" className="lm-title">
              <span title={c?.title}>{c ? c.title : '新对话'}</span>
            </Title>
            {(c || !cur) && <Tag>{KIND_LABEL[c?.kind ?? 'web']}</Tag>}
            {c && <Count>{`${c.messages} 条消息`}</Count>}
          </HeadLine>
        </ColHead>
        {cur ? <ChatLog key={'log-' + cur} convId={cur} /> : <NewLog key="log-new" />}
        <div className="cx-bottom">
          <ChatInput key={inputKey} convId={cur} id="chat-input-full" />
        </div>
      </Col>
      <RelatedCol
        scope="chat"
        convId={cur}
        hue={def ? hueOf(def) : undefined}
        label="这个对话相关"
        none={{ title: '对话尚未创建', text: '发送第一条消息后，才有记忆、任务和信息' }}
      />
    </>
  );
}

export const CHAT_DEF: WidgetDef = {
  id: 'chat',
  name: '对话',
  icon: IconChat,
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
  /* 全屏的标题栏里是当前会话的标题；卡片里标题写在内容的第一行（带选会话的菜单），标题栏上不写 */
  sub(full) {
    if (!full) return '';
    const id = chatCur();
    return id ? (db.conv(id)?.title ?? '') : chatState.get().isNew ? '新对话' : '';
  },
  headBtns: () => <NewChatButton />,
  Card: ChatCard,
  View: ChatView,
};
