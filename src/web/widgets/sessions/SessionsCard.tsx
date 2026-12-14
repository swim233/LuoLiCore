import { useEffect } from 'react';
import { IconButton, Tag } from '@luoli/ui/controls';
import { IconMax } from '@luoli/ui/icons';
import { useStore } from '@luoli/ui/store';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import type { CardProps } from '../types';
import { ConvAvatar, ConvRowButton, KIND_LABEL, convsOf, emptyOf, lightUp } from './ConvList';
import { PreviewLog } from './PreviewLog';
import { previewOf } from './preview-rules';
import { openFromCard, pickPreview, sessState } from './sessionsState';

/* 「会话」在桌面上的卡片（左边两列、四行）：左边 340 是全部会话的列表（两行的行：头像、标题、最后一条的预览、时间、未读数；列表放不下时这一列自己滚），
   右边是选中会话的预览（最上面一行是头像、标题、种类、「在全屏中打开」，下面是最近的消息，PreviewLog.tsx）。样式在 styles/card-sessions.css。
   - 预览哪个：刚打开是排在最前面、有未读的，没有未读就是最近有消息的；之后是用户点过的（preview-rules.ts 的 previewOf）；
   - 单击一行：换预览；双击一行、点「在全屏中打开」：进会话全屏并选中它；点卡片的别处进全屏时选中预览着的这个；
     从卡片进全屏的这几种都把预览定在这个会话上（sessionsState.ts 的 openFromCard），读完还原回来卡片还是它；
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

export function SessionsCard({ handle }: CardProps) {
  const rev = useBusRev(EVENTS);
  void rev;
  const phase = useLinkPhase();
  useAssistantName(); // 助手的名字变了，预览里的名字跟着变
  const picked = useStore(sessState, (s) => s.pv);
  /* 连不上服务时手上取到的列表留着（顶栏说过了） */
  const convs = convsOf(phase);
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
  const open = (id: string) => {
    openFromCard(id);
    handle.openFull('sessions', { convId: id });
  };
  if (!convs.length) return <div className="dk-note">{emptyOf(phase, true)}</div>;
  return (
    <div className="dk-sess">
      <div className="dk-sess-left">
        <div className="dk-sess-list ll-col-scroll" role="list" aria-label="会话列表">
          {convs.map((c) => (
            <div role="listitem" key={c.id}>
              <ConvRowButton
                conv={c}
                className="dk-conv"
                selected={c.id === cur}
                onClick={() => pickPreview(c.id)}
                onDoubleClick={() => open(c.id)}
              />
            </div>
          ))}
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
