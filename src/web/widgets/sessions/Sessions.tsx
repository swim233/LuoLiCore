import { useEffect, useLayoutEffect, useRef } from 'react';
import type { CSSProperties } from 'react';
import { IconSessions } from '../../components/icons';
import { Count, Roll, Tag, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { useStore } from '@luoli/ui/store';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { link, useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { SessionsCard } from './SessionsCard';
import { previewOf, unreadTotal } from './preview-rules';
import { ConvList, emptyOf, KIND_LABEL, lightUp } from './ConvList';
import { dropGone, pickConv, sessState } from './sessionsState';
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

/* 全屏：三栏（库的 Col）：左边全部会话的列表，中间选中会话的时间线，右边这个会话的记忆、任务、信息（RelatedCol）。
   - 选中哪个：「此刻」点「在会话中打开」、卡片上双击一行带着会话进来的先用它；其余是共用状态里选过的（窗口里开着、上次选过的）；
     没选过或已经不在了，就是桌面卡片上预览着的那个（卡片预览哪个见 preview-rules.ts 的 previewOf），也就是排在最前面、有未读的，没有未读是最近有消息的；
   - 选中一个会话只是打开它；算「看过」由时间线看有没有滚到最底下；
   - 中间的栏头盖在时间线上面（内容从它下面滚过去）；窗口最小宽 1200，不为窄屏另排。 */
function FullView({ params }: ViewProps) {
  const rev = useBusRev(EVENTS);
  const phase = useLinkPhase();
  const convs = phase === 'ready' ? db.sorted() : [];
  const st = useStore(sessState, (s) => s);
  /* 从「此刻」点「在会话中打开」带来的会话：这一帧先照它显示，layout effect 里再写进共用的状态，之后以共用的状态为准 */
  const asked = params?.convId && db.conv(params.convId) ? params.convId : null;
  const applied = useRef<string | null>(null);
  const fromParams = asked && applied.current !== asked ? asked : null;
  const selected = fromParams ?? (db.conv(st.cur) ? st.cur : previewOf(convs, st.pv));
  useLayoutEffect(() => {
    if (fromParams) {
      applied.current = fromParams;
      pickConv(fromParams);
    } else if (selected && st.cur !== selected) {
      /* 自动选的也记下来，免得之后默认的换了、选中的跟着跳 */
      sessState.set({ cur: selected });
    }
  }, [fromParams, selected, st.cur]);
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (convId !== selected && row && row.role === 'user')
          requestAnimationFrame(() => lightUp(convId));
      }),
    [selected],
  );
  const c = db.conv(selected);
  const def = getDef('sessions');
  return (
    <>
      <Col side="left" aria-label="会话列表">
        <ColHead>
          <Title level="sec" count={phase === 'ready' ? `${convs.length} 个` : undefined}>
            全部会话
          </Title>
        </ColHead>
        <ColScroll style={{ '--ll-scroll-pt': '0px' } as CSSProperties}>
          <ConvList
            bleed
            convs={convs}
            selectedId={selected}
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
            <Title level="page" className="sx-title">
              <span title={c?.title}>{c ? c.title : '没有选中的会话'}</span>
            </Title>
            {c && <Tag>{KIND_LABEL[c.kind]}</Tag>}
            {c && <Count>{`${c.messages} 条消息 · ${c.segments} 段`}</Count>}
          </HeadLine>
        </ColHead>
        <Timeline convId={selected} />
      </Col>
      <RelatedCol
        scope="sessions"
        convId={selected}
        hue={def ? hueOf(def) : undefined}
        label="这个会话相关"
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
    /* 选中的会话被删、整批换了数据以后找不到：各自忘掉（部件没挂在页面上时也要管） */
    w.on('conv:remove', dropGone);
    w.on('data:reset', dropGone);
  },
  /* 标题栏上的个数，卡片和全屏一样 */
  sub: () =>
    link.get().phase === 'ready' && db.conversations.length ? db.conversations.length + ' 个' : '',
  /* 卡片标题栏上「14 个」旁边的金色小标签：有未读时写总数 */
  headTag: () => {
    if (link.get().phase !== 'ready') return null;
    const n = unreadTotal(db.conversations);
    return n > 0 ? (
      <Tag tone="star" size="md">
        <Roll value={n} />
        {'\u00a0条未读'}
      </Tag>
    ) : null;
  },
  /* 点卡片进全屏：全屏里选中卡片上预览着的那个会话 */
  beforeCardOpen() {
    const id = previewOf(db.sorted(), sessState.get().pv);
    if (id) pickConv(id);
  },
  Card: SessionsCard,
  View: FullView,
};
