import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IconSessions } from '../../components/icons';
import { Pane } from '@luoli/ui/scroll';
import { IconButton, Roll, Tag } from '@luoli/ui/controls';
import { IconChevronLeft } from '@luoli/ui/icons';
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
import { MemoryChips } from './MemoryEntry';
import { Timeline } from './Timeline';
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

/* 全屏：左边列表（宽 240–300px，标题「全部会话」加个数），右边选中会话的时间线；窄屏分两层。
   两栏各是一个窗格：窗口标题浮在两栏上面，各栏自己的头部浮在各自的内容上面 */
function FullView({ params }: ViewProps) {
  const rev = useBusRev(EVENTS);
  const phase = useLinkPhase();
  const convs = phase === 'ready' ? db.sorted() : [];
  const st = useStore(sessState, (s) => s);
  /* 窄屏的两层（列表、详情）：从会话列表点一行、「此刻」里「在会话中打开」带着会话进来时直接看详情，其余看列表 */
  const [detail, setDetail] = useState(!!params?.convId);
  /* 从「此刻」点「在会话中打开」带来的会话：这一帧先照它显示，layout effect 里再写进共用的状态，之后以共用的状态为准 */
  const asked = params?.convId && db.conv(params.convId) ? params.convId : null;
  const applied = useRef<string | null>(null);
  const fromParams = asked && applied.current !== asked ? asked : null;
  /* 选中哪个：共用状态里的（窗口里开着、上次选过的），不在了或没选过就第一个 */
  const selected = fromParams ?? (db.conv(st.cur) ? st.cur : (convs[0]?.id ?? null));
  useLayoutEffect(() => {
    if (fromParams) {
      applied.current = fromParams;
      pickConv(fromParams);
      setDetail(true);
    } else if (selected && st.cur !== selected) {
      /* 自动选的第一个也记下来，免得之后第一个换了、选中的跟着跳；不算「选过」，不改窗口停在哪一层 */
      sessState.set({ cur: selected });
    }
  }, [fromParams, selected, st.cur]);
  /* 选中一个会话只是打开它；算「看过」由时间线看有没有滚到最底下 */
  const select = (id: string) => {
    pickConv(id);
    setDetail(true);
  };
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (convId !== selected && row && row.role === 'user')
          requestAnimationFrame(() => lightUp(convId));
      }),
    [selected],
  );
  const c = db.conv(selected);
  return (
    <div className={'sess' + (detail ? ' is-detail' : '')}>
      <Pane
        className="sess-side is-side"
        top={
          <div className="sess-side-head">
            <span>全部会话</span>
            <span>{phase === 'ready' ? `${convs.length} 个` : ''}</span>
          </div>
        }
      >
        <ConvList
          convs={convs}
          selectedId={selected}
          onPick={(id) => select(id)}
          rev={rev}
          label="会话列表"
          empty={emptyOf(phase)}
        />
      </Pane>
      <Pane
        className="sess-main is-main"
        top={
          <div className="sess-main-head">
            <IconButton
              className="sess-back"
              title="返回列表"
              aria-label="返回列表"
              onClick={() => {
                setDetail(false);
              }}
            >
              <IconChevronLeft />
            </IconButton>
            <h3>{c ? c.title : '没有选中的会话'}</h3>
            {c && <Tag>{KIND_LABEL[c.kind]}</Tag>}
            <span className="sess-meta">
              {c
                ? `${c.messages} 条消息 · ${c.segments} 段${c.platformConversationId ? ' · id ' + c.platformConversationId : ''}`
                : ''}
            </span>
            {c && <MemoryChips convId={c.id} />}
          </div>
        }
      >
        <Timeline convId={selected} />
      </Pane>
    </div>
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
