import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '@luoli/ui/store';
import { Pane } from '@luoli/ui/scroll';
import { JumpDown } from '../../components/JumpDown';
import { bus } from '../../model/bus';
import type { BusEventName } from '../../model/bus';
import { db } from '../../model/db';
import { useLinkPhase } from '../../model/link';
import { useBusRev } from '../../model/rev';
import { useAssistantName } from '../../model/who';
import { ConvRowButton, convsOf, emptyOf, lightUp } from './ConvList';
import { ConvHeadTitle, ConvInput, hasInput, useJumpClick } from './ConvPane';
import { currentOf } from './conv-rules';
import { pickConv, recordCurrent, sessState } from './sessionsState';
import { Timeline } from './Timeline';

/* 「会话」在桌面上的卡片（左边的大块）：左边 340 是全部会话的列表（两行的行：头像、标题、最后一条的预览、时间、未读数；列表放不下时这一列自己滚），
   右边是当前会话的完整时间线（和全屏主栏的是同一个东西，只是窄一些，Timeline.tsx）：最上面一行是头像、标题、种类，下面能滚动看完整的历史，
   网页会话下面是输入区（和全屏的是同一个）。样式在 styles/card-sessions.css。
   - 当前会话只有一个，卡片和全屏共用（sessionsState.ts）：页面刚打开是排在最前面、有未读的，没有未读就是最近有消息的；之后只随用户的选择变；
   - 点一行换当前会话（点列表的行不进全屏，卡片里点哪里都不进全屏，标题栏最右边的钮和双击标题栏才进：shell/DeskCard.tsx）；
   - 标题栏右边的「新对话」（widgets 的 headBtns）：右边换成一个空的新对话，列表里没有选中的行，输入框得到焦点；发出第一句才建会话；
   - 已读同全屏：时间线停在最底下、浏览器窗口有焦点才算（Timeline.tsx）；
   - 有新用户消息：那一行亮一下。 */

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

export function SessionsCard() {
  const rev = useBusRev(EVENTS);
  void rev;
  const phase = useLinkPhase();
  useAssistantName(); // 助手的名字变了，列表里的名字跟着变
  const st = useStore(sessState, (s) => s);
  /* 连不上服务时手上取到的列表留着（顶栏说过了） */
  const convs = convsOf(phase);
  const cur = currentOf(convs, st);
  const conv = db.conv(cur);
  /* 默认选出来的会话记进状态：之后别的会话来了新消息，选中的不跟着换 */
  useLayoutEffect(() => {
    recordCurrent(convs);
  });
  /* 有新用户消息的那一行亮一下 */
  useEffect(
    () =>
      bus.on('message', ({ convId, row }) => {
        if (row && row.role === 'user') requestAnimationFrame(() => lightUp(convId));
      }),
    [],
  );
  /* 「到底部」的钮：离底够不够远（Timeline 报），点了回到最底下；数字是这个会话的未读数（网页会话没有未读） */
  const [far, setFar] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const jump = useJumpClick(wrap);
  const onFar = useCallback((f: boolean) => setFar(f), []);
  if (!convs.length && !st.isNew) return <div className="dk-note">{emptyOf(phase, true)}</div>;
  const input = hasInput(conv, st.isNew);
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
                onClick={() => pickConv(c.id)}
              />
            </div>
          ))}
          {!convs.length && emptyOf(phase, true)}
        </div>
      </div>
      <div className="dk-pv" ref={wrap}>
        <Pane
          className="dk-pane"
          top={
            <div className="dk-pv-head">
              <ConvHeadTitle conv={conv} isNew={st.isNew} />
            </div>
          }
          bottom={
            <div className="dk-pv-bot" data-input={input ? '' : undefined}>
              <JumpDown
                shown={far}
                count={conv && conv.platform !== 'web' ? conv.unread : 0}
                onClick={jump}
              />
              <ConvInput conv={conv} isNew={st.isNew} id="chat-input" className="dk-chat-in" />
            </div>
          }
        >
          <Timeline convId={cur} host="card" onFar={onFar} />
        </Pane>
      </div>
    </div>
  );
}
