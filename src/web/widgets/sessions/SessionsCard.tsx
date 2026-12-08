import { useEffect } from 'react';
import { Avatar, Badge, Empty, IconButton, RowButton, Tag, Time } from '@luoli/ui/controls';
import { colorOf } from '@luoli/ui/chat';
import { IconMax } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { status } from '../../model/status';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import type { Conversation } from '../../model/types';
import type { CardProps } from '../types';
import { KIND_LABEL, lightUp } from './ConvList';
import { PreviewLog } from './PreviewLog';
import { previewOf } from './preview-rules';
import { pickPreview, sessState } from './sessionsState';

/* 「会话」在桌面上的卡片（左边两列、四行）：左边 340 是全部会话的列表（两行的行：头像、标题、最后一条的预览、时间、未读数；列表放不下时这一列自己滚），
   右边是选中会话的预览（最上面一行是头像、标题、种类、「在全屏中打开」，下面是最近的消息，PreviewLog.tsx）。样式在 styles/card-sessions.css。
   - 预览哪个：刚打开是排在最前面、有未读的，没有未读就是最近有消息的；之后是用户点过的（preview-rules.ts 的 previewOf）；
   - 单击一行：换预览；双击一行、点「在全屏中打开」：进会话全屏并选中它；点卡片的别处进全屏时选中预览着的这个；
   - 看预览不算已读（已读只在全屏里滚到最底下时前进）；
   - 有新用户消息：那一行亮一下，选中的就是这个会话时预览里新消息淡入、上推。 */

const EVENTS: BusEventName[] = [
  'message',
  'conv:add',
  'conv:remove',
  'conv:update',
  'unread',
  'status',
  'data:reset',
  'link',
];

/** 头像：命令行会话是 >_，别的是标题的第一个字（真图是以后的事）。颜色按会话 id 定 */
function ConvAvatar({ conv, size }: { conv: Conversation; size: 22 | 34 }) {
  return (
    <Avatar
      size={size}
      name={conv.title}
      mark={conv.kind === 'cli' ? '>_' : undefined}
      color={colorOf(conv.id)}
      aria-hidden="true"
    />
  );
}

export function SessionsCard({ handle }: CardProps) {
  const rev = useBusRev(EVENTS);
  void rev;
  const phase = useLinkPhase();
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const picked = useStore(sessState, (s) => s.pv);
  /* 连不上服务时不显示旧的列表，免得当成现在的 */
  const convs = phase === 'ready' ? db.sorted() : [];
  const cur = previewOf(convs, picked);
  const conv = db.conv(cur);
  /* 有新用户消息的那一行亮一下 */
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (row && row.role === 'user') requestAnimationFrame(() => lightUp(convId));
      }),
    [],
  );
  const open = (id: string) => handle.openFull('sessions', { convId: id });
  if (!convs.length)
    return (
      <div className="dk-note">
        <Empty
          flat
          title={
            phase === 'loading'
              ? '加载中…'
              : phase === 'down'
                ? '与核心服务的连接中断'
                : '还没有会话'
          }
        >
          {phase === 'down'
            ? '自动重连中'
            : phase === 'ready'
              ? '群里有人发言后，会话会出现在这里'
              : undefined}
        </Empty>
      </div>
    );
  return (
    <div className="dk-sess">
      <div className="dk-sess-left">
        <div className="dk-sess-list ll-scrollbar" role="list" aria-label="会话列表">
          {convs.map((c) => {
            const st = status.conv.get(c.id);
            const last = db.previewOf(c) || '还没有消息';
            return (
              <div role="listitem" key={c.id}>
                <RowButton
                  className="dk-conv"
                  data-conv={c.id}
                  selected={c.id === cur}
                  aria-label={`${c.title}，${c.unread ? c.unread + ' 条新消息，' : ''}${last}`}
                  onClick={() => pickPreview(c.id)}
                  onDoubleClick={() => open(c.id)}
                  lead={<ConvAvatar conv={c} size={34} />}
                  title={c.title}
                  sub={c.last?.event ? <span className="dk-conv-event">{last}</span> : last}
                  side={
                    <>
                      {st ? (
                        <span
                          className="ll-row-meta"
                          data-tone={st.state === 'error' ? 'err' : 'run'}
                        >
                          {st.state === 'error' ? '出错' : '回复中…'}
                        </span>
                      ) : (
                        <Time className="ll-row-meta" value={Date.parse(c.lastAt)} />
                      )}
                      <Badge>{c.unread ? (c.unread > 99 ? '99+' : String(c.unread)) : ''}</Badge>
                    </>
                  }
                />
              </div>
            );
          })}
        </div>
      </div>
      <div className="dk-pv">
        {conv ? (
          <>
            <div className="dk-pv-head">
              <ConvAvatar conv={conv} size={22} />
              <h3 className="dk-pv-name" title={conv.title}>
                {conv.title}
              </h3>
              <Tag>{KIND_LABEL[conv.kind]}</Tag>
              <IconButton
                className="dk-pv-open"
                edge="end"
                title="在全屏中打开"
                aria-label="在全屏中打开"
                onClick={() => open(conv.id)}
              >
                <IconMax />
              </IconButton>
            </div>
            <PreviewLog convId={conv.id} />
          </>
        ) : null}
      </div>
    </div>
  );
}
