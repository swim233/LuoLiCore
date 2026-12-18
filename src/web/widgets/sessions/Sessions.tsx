import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { IconSessions } from '../../components/icons';
import { ConvProfileAvatar } from '../../components/Profile';
import { Button, Count, Roll, Tag, Title } from '@luoli/ui/controls';
import { IconPlus } from '@luoli/ui/icons';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { useStore } from '@luoli/ui/store';
import { JumpDown } from '../../components/JumpDown';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { unreadTotal, currentOf } from './conv-rules';
import { ConvList, convsOf, emptyOf, lightUp } from './ConvList';
import { SessionsCard } from './SessionsCard';
import { ConvInput, convKindOf, convTitleOf, NewChatButton, useJumpClick } from './ConvPane';
import { dropGone, newConv, pickConv, recordCurrent, sessState } from './sessionsState';
import { Timeline } from './Timeline';
import { RelatedCol } from '../related/RelatedCol';
import { getDef, hueOf } from '../../state/desk';
import type { ViewProps, WidgetDef } from '../types';

const EVENTS: BusEventName[] = [
  'message',
  'conv:add',
  'conv:remove',
  'conv:update',
  'unread',
  'reply:end',
  'reply:abort',
  'reply:error',
  'status',
  'data:reset',
  'link',
];

/* 全屏：三栏（库的 Col）：左边全部会话的列表（上面一个「新对话」钮，不随列表滚），中间当前会话的时间线（网页会话下面是输入区），
   右边这个会话的记忆、任务、信息（RelatedCol）。
   - 当前会话和桌面卡片共用（sessionsState.ts）：卡片里选的就是全屏打开的那个，全屏里换了，还原回来卡片也换；
     「此刻」点「在会话中打开」、今日概况的排行、任务详情里的「所在会话」带着会话进来（params.convId）的先用它；
   - 选中一个会话只是打开它；算「看过」由时间线看有没有滚到最底下、浏览器窗口有没有焦点（Timeline.tsx）；
   - 中间的栏头盖在时间线上面（内容从它下面滚过去）；页面最小宽 1200，不另排更窄的版面。 */
function FullView({ params }: ViewProps) {
  const rev = useBusRev(EVENTS);
  const phase = useLinkPhase();
  const convs = convsOf(phase);
  const st = useStore(sessState, (s) => s);
  /* 别处带来的会话：这一帧先照它显示，layout effect 里再写进共用的状态，之后以共用的状态为准 */
  const asked = params?.convId && db.conv(params.convId) ? params.convId : null;
  const applied = useRef<string | null>(null);
  const fromParams = asked && applied.current !== asked ? asked : null;
  const selected = fromParams ?? currentOf(convs, st);
  useLayoutEffect(() => {
    if (fromParams) {
      applied.current = fromParams;
      pickConv(fromParams);
    } else recordCurrent(convs);
  });
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (convId !== selected && row && row.role === 'user')
          requestAnimationFrame(() => lightUp(convId));
      }),
    [selected],
  );
  const c = db.conv(selected);
  const isNew = st.isNew && !fromParams;
  const def = getDef('sessions');
  /* 「到底部」的钮：离底够不够远（Timeline 报），点了回到最底下；数字是这个会话的未读数（网页会话没有未读） */
  const [far, setFar] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const jump = useJumpClick(wrap);
  const onFar = useCallback((f: boolean) => setFar(f), []);
  return (
    <>
      <Col side="left" aria-label="会话列表">
        <ColHead>
          <Title level="sec" count={convs.length ? `${convs.length} 个` : undefined}>
            全部会话
          </Title>
        </ColHead>
        <div className="cx-new">
          <Button
            size="sm"
            onClick={() => {
              newConv();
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
            selectedId={isNew ? null : selected}
            onPick={pickConv}
            rev={rev}
            label="会话列表"
            empty={emptyOf(phase)}
          />
        </ColScroll>
      </Col>
      <Col side="main" aria-label="消息">
        <ColHead>
          <HeadLine>
            {c && <ConvProfileAvatar conv={c} size={28} className="lm-head-av" />}
            <Title level="page" className="lm-title">
              <span title={c?.title}>{c ? c.title : isNew ? convTitleOf(c) : '未选择会话'}</span>
            </Title>
            {(c || isNew) && <Tag>{convKindOf(c)}</Tag>}
            {c && <Count>{`${c.messages} 条消息 · ${c.segments} 段`}</Count>}
          </HeadLine>
        </ColHead>
        <div className="lm-wrap" ref={wrap}>
          <Timeline convId={isNew ? null : selected} host="full" onFar={onFar} />
          <JumpDown shown={far} count={c && c.platform !== 'web' ? c.unread : 0} onClick={jump} />
        </div>
        {(isNew || c?.platform === 'web') && (
          <div className="cx-bottom">
            <ConvInput conv={c} isNew={isNew} id="chat-input-full" />
          </div>
        )}
      </Col>
      <RelatedCol
        scope="sessions"
        convId={isNew ? null : selected}
        hue={def ? hueOf(def) : undefined}
        label="这个会话相关"
        none={
          isNew
            ? { title: '对话尚未创建', text: '发送第一条消息后，才有记忆、任务和信息' }
            : undefined
        }
      />
    </>
  );
}
export const SESSIONS_DEF: WidgetDef = {
  id: 'sessions',
  name: '会话',
  icon: IconSessions,
  lit: { hue: '#6fb6ff', x: '0%', y: '0%', period: '14s', delay: '-3s' },
  refreshOn: ['message', 'conv:add', 'conv:remove', 'conv:update', 'unread', 'data:reset', 'link'],
  init(w) {
    w.on('message', ({ row }) => {
      if (row && row.role === 'user') w.flash('stream');
    });
    /* 选中的会话被删、整批换了数据以后找不到：忘掉（部件没挂在页面上时也要管） */
    w.on('conv:remove', dropGone);
    w.on('data:reset', dropGone);
  },
  /* 标题栏上的个数，卡片和全屏一样 */
  sub: () => (db.conversations.length ? db.conversations.length + ' 个' : ''),
  /* 卡片标题栏上「14 个」旁边的金色小标签：有未读时写总数 */
  headTag: () => {
    const n = unreadTotal(db.conversations);
    return n > 0 ? (
      <Tag tone="star" size="md">
        <Roll value={n} />
        {' 条未读'}
      </Tag>
    ) : null;
  },
  /* 标题栏右边的「新对话」，在「全屏」钮前面（卡片外壳 shell/DeskCard.tsx 加「全屏」钮） */
  headBtns: () => <NewChatButton id="chat-input" />,
  Card: SessionsCard,
  View: FullView,
};
