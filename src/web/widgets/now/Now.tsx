import { useState } from 'react';
import { ToolName } from '../../components/Badge';
import { TierBadge } from '../../components/TierBadge';
import { Pane } from '@luoli/ui/scroll';
import { SwapStack, useFx, useSwap } from '../../components/Swap';
import { IconNow, IconSessions } from '../../components/icons';
import { Dot, Empty, IconButton, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { IconMax, IconMin } from '@luoli/ui/icons';
import { pulse } from '../../lib/fx-dom';
import { useNow } from '../../lib/now';
import { lastReplyText, recentReply, relTime } from '../../lib/util';
import { db } from '../../model/db';
import { nowModel } from '../../model/nowModel';
import { hueOfState, TIER_TEXT, tierOf } from '../../model/now-rules';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../../model/status';
import type { Snap } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { closePop } from '../../state/now-pop';
import { openFull, showConvOnDesk } from '../../state/actions';
import { stardustAtEnd, stardustStart } from './stardust';
import { NowFull } from './NowFull';
import { sessionFor, sessKey, useNowSessions } from './hooks';
import { Terminal } from './Terminal';
import { WorkerBlock } from '../../components/worker/WorkerList';
import type { ViewProps, WidgetDef } from '../types';
import { convNameOf } from '../../model/conv-kind';

/* 「此刻」有两处：全屏（NowFull.tsx，三栏）和顶栏状态钮点开的小窗（NowPop，桌面上浮出来；样式在 styles/now-pop.css）。「此刻」不是桌面上的部件，没有卡片。
   小窗里上面一块（大徽记、状态名、一行说明）是一块平的，终端（Terminal.tsx，全屏的主栏也用它）在它下面，是窗格 */

function NowEmpty() {
  const name = useAssistantName();
  return (
    <div className="now-empty ll-pane-sc">
      <Empty flat title={status.online ? '空闲中' : `${name}离线了`}>
        {status.online
          ? `有人触发${name}时，这里会实时显示该会话的对话`
          : '连上 Telegram 后，这里会实时显示进行中的对话'}
      </Empty>
    </div>
  );
}

/* 第二行小字「在哪个会话」（全屏、小窗共用） */
function whereOf(snap: Snap): string {
  if (snap.state === 'offline') return '连不上 Telegram · ' + lastOnlineText();
  if (snap.count >= 2)
    return snap.count + ' 个会话在回复：' + snap.list.map((x) => x.title).join('、');
  if (snap.count === 1) return snap.list[0].title;
  if (status.lastReplyAt) {
    // 上次回复由服务告诉面板（启动时从数据库取，之后每次回复结束时更新）
    const last = db.conv(status.lastReplyConv);
    const title = last && convNameOf(last.title, last.kind);
    return !title
      ? lastReplyText(status.lastReplyAt)
      : recentReply(status.lastReplyAt)
        ? `刚刚回复过 · ${title}`
        : `上次回复 · ${title} · ${relTime(status.lastReplyAt)}`;
  }
  return '空闲中';
}
/* 状态大字：「调用工具」后面的工具名另放（ToolName），不在字里 */
const stateTextOf = (snap: Snap) => (snap.state === 'tool' ? '调用工具' : STATE_TEXT[snap.state]);

/* 全屏、小窗共用的：状态、会话列表、「在哪个会话」、选中的会话（每 30 秒重算一次，「3 分钟前」要变） */
function useNowInfo() {
  const snap = useStatus();
  useNowSessions();
  const [sel, setSel] = useState<string | null>(null);
  useNow(30_000);
  const list = nowModel.list();
  const last = nowModel.last;
  const pickSel = () => {
    if (!list.length) return last ? last.convId : null;
    if (sel && list.some((x) => x.convId === sel)) return sel;
    const act = list.filter((x) => x.active);
    return (act.length ? act[act.length - 1] : list[list.length - 1]).convId;
  };
  return { snap, list, last, where: whereOf(snap), setSel, curId: pickSel() };
}

/* ---------- 小窗：点顶栏的状态钮浮出来 ----------
   上面是状态（徽记 56、状态大字、下面一行「在哪个会话」，右上三个图标钮「在会话中打开」「全屏」「收起」），下面是终端（正在回复的会话的；空闲时是最近结束的那个；窗格，在状态那一块下面）。
   两个以上会话在回复时终端上面多一行会话标签。换状态时大字、小字各自换：旧的下沉淡掉，新的浮上来（components/Swap.tsx）；档换了时徽记散一圈星尘。
   小窗开着时「全屏」先收起小窗再进「此刻」的全屏；「在会话中打开」收起小窗，在桌面的会话卡片里选中这个会话 */
export function NowPop() {
  const { snap, list, where, setSel, curId } = useNowInfo();
  const fx = useFx(() => status.fxMark());
  const tier = tierOf(snap.state);
  const text = stateTextOf(snap);
  const stItems = useSwap(
    { text, tier, tool: snap.state === 'tool' ? snap.tool : undefined },
    text,
    fx,
  );
  const whItems = useSwap(where, where, fx);
  const s = sessionFor(curId);
  const top = (
    <div className="pop-top">
      <div className="pop-head">
        <div className="pop-state">
          <span className="pop-moon">
            <TierBadge size={56} />
          </span>
          <div className="pop-info">
            <SwapStack
              items={stItems}
              className="pop-big"
              render={(v, on) => (
                <>
                  <span className="pop-big-t" style={{ color: TIER_TEXT[v.tier] }}>
                    {v.text}
                  </span>
                  {/* 工具名跟着这一项走：在场的这一项用实时的（工具换了就跟着换），退场的那一项留着它当时的 */}
                  {on ? <ToolName /> : v.tool ? <span className="badge-tool">{v.tool}</span> : null}
                </>
              )}
            />
            <SwapStack items={whItems} className="pop-sub" render={(v) => <span>{v}</span>} />
          </div>
        </div>
        <div className="pop-actions">
          {/* 在桌面的会话卡片里选中这个会话（不进全屏），小窗收起 */}
          {s && (
            <IconButton
              aria-label="在会话中打开"
              title="在会话中打开"
              onClick={() => showConvOnDesk(s.convId)}
            >
              {IconSessions}
            </IconButton>
          )}
          <IconButton
            aria-label="全屏"
            title="全屏"
            onClick={() => {
              closePop();
              openFull('now', curId ? { convId: curId } : undefined);
            }}
          >
            <IconMax />
          </IconButton>
          <IconButton edge="end" aria-label="收起" title="收起" onClick={closePop}>
            <IconMin />
          </IconButton>
        </div>
      </div>
      {list.length >= 2 && (
        <div className="pop-tabs">
          <Tabs value={curId} onValueChange={(v) => setSel(String(v))}>
            <TabList className="now-tabs" aria-label="进行中的对话" activateOnFocus>
              {list.map((ss) => {
                const st = status.conv.get(ss.convId);
                return (
                  <Tab key={ss.convId} value={ss.convId} size="sm">
                    <Dot tone={STATE_TONE[st ? st.state : 'idle']} />
                    {convNameOf(ss.title, db.conv(ss.convId)?.kind)}
                  </Tab>
                );
              })}
            </TabList>
          </Tabs>
        </div>
      )}
    </div>
  );
  return (
    <>
      {top}
      <WorkerBlock where="pop" current={curId} />
      <Pane className="pop-host">
        {s ? <Terminal key={sessKey(s)} session={s} /> : <NowEmpty />}
      </Pane>
    </>
  );
}

/* 「此刻」只有全屏这一个视图（桌面上没有它的卡片） */
const NowView = ({ params, handle }: ViewProps) => <NowFull params={params} handle={handle} />;

export const NOW_DEF: WidgetDef = {
  id: 'now',
  name: '此刻',
  icon: IconNow,
  lit: { hue: '#9fb0ff', x: '4%', y: '104%', period: '11s', delay: '0s' },
  refreshOn: ['status'],
  /* 部件色跟着状态：空闲、离线是淡蓝，等待合并到重试中是金，出错是红（model/now-rules.ts） */
  litHue: () => hueOfState(status.snapshot().state),
  init(w) {
    w.on('reply:start', ({ convId }) => stardustStart(convId));
    /* 回复正常完成时的星尘：最后一个字出现时从光标散开（逐字放完的那一刻，Typed.tsx 各处各自调 stardustAt）；这里只管没有光标可散的情况。
       「自行决定」的回复被丢掉（discarded）时什么都没发出，不放 */
    w.on('reply:end', ({ convId, discarded }) => {
      if (!discarded) stardustAtEnd(convId);
    });
    w.on('reply:error', () => {
      w.flash('error');
      pulse(document.getElementById('top-status'));
    });
  },
  View: NowView,
};
