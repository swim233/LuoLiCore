import { useCallback, useEffect, useState } from 'react';
import { Badge, ToolName } from '../../components/Badge';
import { TierBadge } from '../../components/TierBadge';
import { Pane } from '@luoli/ui/scroll';
import { SwapStack, useFx, useSwap } from '../../components/Swap';
import { IconNow } from '../../components/icons';
import { Button, Dot, Empty, IconButton, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { IconMax, IconMin } from '@luoli/ui/icons';
import { pulse } from '../../lib/fx-dom';
import { lastReplyText, recentReply, relTime } from '../../lib/util';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { nowModel } from '../../model/nowModel';
import type { Session } from '../../model/nowModel';
import { hueOfState, TIER_TEXT, tierOf } from '../../model/now-rules';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../../model/status';
import type { Snap } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { closePop } from '../../state/now-pop';
import { openFull } from '../../state/actions';
import { PopoverTrigger } from '@luoli/ui/overlay';
import { popHandle } from '../../state/ui';
import { stardustAtEnd, stardustStart } from './stardust';
import { Terminal } from './Terminal';
import type { ViewProps, WidgetDef } from '../types';

/* 「此刻」有两处：全屏（NowFull，最多 3 栏并排）和顶栏状态钮点开的小窗（NowPop，桌面上浮出来；样式在 styles/now-pop.css）。「此刻」不是桌面上的部件，没有卡片。
   窗口里上面一块（大徽记、状态名、一行说明）、下面是终端。全屏时上面那一块浮在终端上面；终端是窗格，它顶上空出的高度（--ll-pane-head）是标题栏加这一块，
   量出来写在 .now 上，几栏共用；小窗里上面一块是一块平的，终端在它下面 */
function useNowSessions() {
  const [n, setN] = useState(0);
  useEffect(
    () =>
      nowModel.sub((type) => {
        if (type === 'sessions') setN((x) => x + 1);
      }),
    [],
  );
  useEffect(() => {
    const off = bus.on('data:reset', () => setN((x) => x + 1));
    return off;
  }, []);
  return n;
}
/* 终端的键：一个会话对象一个。会话被拿掉（空闲清理、缩回）后还在显示时对象没变，键也不变，终端不重建（滚动位置、贴底状态都在）；
   同一个会话再回复时接着用原来的对象（nowModel 的 retained），也不重建；换成别的对象才重建（从底部开始） */
const sessKeys = new WeakMap<Session, number>();
let sessKeyN = 0;
const sessKey = (s: Session) => {
  let k = sessKeys.get(s);
  if (k === undefined) sessKeys.set(s, (k = ++sessKeyN));
  return s.convId + '#' + k;
};
const sessionFor = (id: string | null) =>
  id
    ? nowModel.get(id) || (nowModel.last && nowModel.last.convId === id ? nowModel.last : null)
    : null;

/* 量浮着的那一块：它排在终端前面，ref 比终端里的 layout effect 先执行 */
function useNowTop() {
  return useCallback((el: HTMLDivElement | null) => {
    const now = el?.parentElement;
    if (!el || !now) return;
    const fit = () => {
      const v = `calc(var(--head-h) + ${el.offsetHeight}px)`;
      if (now.style.getPropertyValue('--ll-pane-head') !== v)
        now.style.setProperty('--ll-pane-head', v);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
}

function NowEmpty() {
  const name = useAssistantName();
  return (
    <div className="now-empty ll-pane-sc">
      <Empty flat title={status.online ? '现在很安静' : `${name}离线了`}>
        {status.online
          ? `有人叫${name}时，这里会实时显示那个会话的对话`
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
    const title = db.conv(status.lastReplyConv)?.title;
    return !title
      ? lastReplyText(status.lastReplyAt)
      : recentReply(status.lastReplyAt)
        ? `刚刚回复过 · ${title}`
        : `上次回复 · ${title} · ${relTime(status.lastReplyAt)}`;
  }
  return '没有进行中的对话';
}
/* 状态大字：「调用工具」后面的工具名另放（ToolName），不在字里 */
const stateTextOf = (snap: Snap) => (snap.state === 'tool' ? '调用工具' : STATE_TEXT[snap.state]);

/* 全屏、小窗共用的：状态、会话列表、「在哪个会话」、选中的会话（每 30 秒重算一次，「3 分钟前」要变） */
function useNowInfo() {
  const snap = useStatus();
  useNowSessions();
  const [sel, setSel] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);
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

/* 大徽记只认悬停：不进 Tab 顺序、不写 role（Base UI 给 span 触发元素的默认是 tabindex=0 加 role=button，这里显式去掉，和换成库的浮层以前一样） */
function BadgeSpot({ size }: { size: number }) {
  return (
    <PopoverTrigger
      handle={popHandle}
      openOnHover
      delay={0}
      closeDelay={0}
      nativeButton={false}
      tabIndex={undefined}
      role={undefined}
      render={<span style={{ display: 'inline-grid' }} />}
    >
      <Badge size={size} />
    </PopoverTrigger>
  );
}

/* ---------- 全屏：最多 3 栏并排（不分形态，样子没变） ----------
   上面那一块和窗口标题一起浮在终端上面（贴在标题栏下面）；终端是窗格，它顶上空出的高度（--ll-pane-head）是标题栏加这一块，量出来写在 .now 上，几栏共用 */
function NowFull({ handle }: { handle: ViewProps['handle'] }) {
  const { snap, list, last, where } = useNowInfo();
  const topRef = useNowTop();
  let cols: Session[] = list.slice(-3);
  if (!cols.length && last) cols = [last];
  const host = (
    <div className="now-cols" style={{ '--n': Math.max(1, cols.length) }}>
      {!cols.length && (
        <Pane className="now-col">
          <NowEmpty />
        </Pane>
      )}
      {cols.map((s) => {
        const x = status.conv.get(s.convId);
        return (
          <Pane
            className="now-col"
            key={sessKey(s)}
            top={
              <div className="now-col-head">
                <Dot tone={STATE_TONE[x ? x.state : 'idle']} />
                <b>{s.title}</b>
                <span className="st">
                  {x
                    ? x.state === 'tool'
                      ? '调用 ' + (x.tool || '工具')
                      : STATE_TEXT[x.state]
                    : s.active
                      ? ''
                      : '已回复'}
                </span>
                <Button
                  className="now-open"
                  onClick={() => handle.openFull('sessions', { convId: s.convId })}
                >
                  在会话中打开
                </Button>
              </div>
            }
          >
            <Terminal session={s} />
          </Pane>
        );
      })}
    </div>
  );
  return (
    <div className="now is-full">
      <div className="now-top" ref={topRef}>
        <BadgeSpot size={52} />
        <div className="now-meta">
          <div className="now-state">
            {snap.state === 'tool' ? '调用工具' : STATE_TEXT[snap.state]}
            <ToolName />
          </div>
          <div className="now-where">{where}</div>
        </div>
      </div>
      {host}
    </div>
  );
}

/* ---------- 小窗：点顶栏的状态钮浮出来 ----------
   上面是状态（徽记 56、状态大字、下面一行「在哪个会话」，右上两个图标钮「全屏」「收起」），下面是终端（正在回复的会话的；空闲时是最近结束的那个；窗格，在状态那一块下面）。
   两个以上会话在回复时终端上面多一行会话标签。换状态时大字、小字各自换：旧的下沉淡掉，新的浮上来（components/Swap.tsx）；档换了时徽记散一圈星尘。
   小窗开着时「全屏」先收起小窗再进「此刻」的全屏 */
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
          <IconButton
            aria-label="全屏"
            title="全屏"
            onClick={() => {
              closePop();
              openFull('now');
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
                    {ss.title}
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
      <Pane className="pop-host">
        {s ? <Terminal key={sessKey(s)} session={s} dim /> : <NowEmpty />}
      </Pane>
    </>
  );
}

/* 「此刻」只有全屏这一个视图（桌面上没有它的卡片） */
const NowView = ({ handle }: ViewProps) => <NowFull handle={handle} />;

export const NOW_DEF: WidgetDef = {
  id: 'now',
  name: '此刻',
  icon: IconNow,
  defaultSize: '2x2',
  lit: { hue: '#9fb0ff', x: '4%', y: '104%', period: '11s', delay: '0s' },
  refreshOn: ['status'],
  /* 部件色跟着状态：空闲、离线是原来的淡蓝，等待合并到重试中是金，出错是红（model/now-rules.ts） */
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
