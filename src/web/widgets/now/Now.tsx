import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Badge, ToolName } from '../../components/Badge';
import { Pane } from '@luoli/ui/scroll';
import { IconNow } from '../../components/icons';
import { Button, Dot, Empty, Tab, TabList, Tabs } from '@luoli/ui/controls';
import { env } from '@luoli/ui/env';
import { motionOn } from '@luoli/ui/motion';
import { pulse } from '../../lib/fx-dom';
import { lastReplyText, recentReply, relTime } from '../../lib/util';
import { prefs } from '../../lib/prefs';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { nowModel } from '../../model/nowModel';
import type { Session } from '../../model/nowModel';
import {
  burstAnimates,
  hueOfState,
  swapAnimates,
  swapFirst,
  swapPush,
  swapSettle,
  TIER_HUE,
  TIER_TEXT,
  tierOf,
} from '../../model/now-rules';
import type { SwapItem, Tier } from '../../model/now-rules';
import type { FxMark } from '../../model/now-rules';
import { lastOnlineText, STATE_TEXT, STATE_TONE, status, useStatus } from '../../model/status';
import type { Snap } from '../../model/status';
import { useAssistantName } from '../../model/who';
import { nowCtl } from '../../state/actions';
import { PopoverTrigger } from '@luoli/ui/overlay';
import { popHandle } from '../../state/ui';
import { stardustAtEnd, stardustStart } from './stardust';
import { Terminal, TermLine } from './Terminal';
import type { Form, ViewProps, WidgetDef } from '../types';

/* 「此刻」的版面：窗口里上面一块（大徽记、状态名、一行说明）、下面是终端；全屏时最多 3 栏并排。
   上面那一块和窗口标题一起浮在终端上面（贴在标题栏下面）；终端是窗格，它顶上空出的高度（--ll-pane-head）是标题栏加这一块，
   量出来写在 .now 上，全屏时几栏共用 */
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

/* 第二行小字「在哪个会话」（规则和字都没变，全屏、桌面卡片共用） */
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

/* 两种视图共用的：状态、会话列表、「在哪个会话」、选中的会话（每 30 秒重算一次，「3 分钟前」要变） */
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

/* ---------- 桌面上的卡片（小、大两种形态，样式在 styles/now.css） ----------
   主视觉：徽记、状态大字、下面一行「在哪个会话」。几处位置按卡片的宽高排（.now 是按自身宽高查询的容器），不按尺寸的名字：
   - 小形态（1×1）：主视觉在上，底下是最近的一句（当前会话的最后一行，终端里那一行的样子）；
   - 大形态：宽而矮（宽 ≥ 560、高 < 320）时主视觉在左、终端在右占满剩下的宽和整个高；别的（高的、窄的）主视觉是上面一条，终端在下面（窗格，主视觉和标题一起浮在它上面）。
   主视觉各块都是定好位置的，入场（大字缩一点、小字上移）不改任何一块占的地方，终端的贴底和上推也不会被带着动。
   换状态时大字、小字各自换：旧的下沉淡掉，新的浮上来；档（平静、金、红）换了时徽记散一圈星尘；刚挂上、按现场补发的不放（model/now-rules.ts）。 */
interface Fx {
  prev: FxMark;
  cur: FxMark;
}
/* 这一次渲染相对上一次渲染，状态汇总是怎么变的（实时的、按现场补发的各推了几次，和现在的档） */
function useFx(): Fx {
  const cur = status.fxMark();
  const prevRef = useRef(cur);
  const prev = prevRef.current;
  useLayoutEffect(() => {
    prevRef.current = cur;
  });
  return { prev, cur };
}
/* 换字：key 变了（内容换了）就把旧的一项退场、新的一项浮上来；该不该放动画由 swapAnimates 定，不放时直接换成新的。退场走完（0.42 秒）以后从叠里拿掉 */
function useSwap<T>(value: T, key: string, fx: Fx): SwapItem<T>[] {
  const seq = useRef(0);
  const [items, setItems] = useState(() => swapFirst(value, ++seq.current));
  const keyRef = useRef(key);
  useLayoutEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    const animate = swapAnimates(fx.prev, fx.cur, true, motionOn());
    setItems((cur) =>
      animate ? swapPush(cur, value, ++seq.current) : swapFirst(value, ++seq.current),
    );
  }, [key]);
  useEffect(() => {
    if (items.length < 2) return;
    const t = setTimeout(() => setItems(swapSettle), 420);
    return () => clearTimeout(t);
  }, [items]);
  return items;
}
/* 档换了：徽记散一圈星尘（每换一次重新挂一份，样式里的动画跑一遍） */
const BURST_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];
function useBurst(tier: Tier, fx: Fx) {
  const [n, setN] = useState(0);
  useLayoutEffect(() => {
    if (burstAnimates(fx.prev, fx.cur, motionOn())) setN((x) => x + 1);
  }, [tier]);
  return n;
}

/* 一叠字：每一项叠在同一处（网格里的同一格），现在这一项在场，别的在退场 */
function SwapStack<T>({
  items,
  className,
  render,
}: {
  items: SwapItem<T>[];
  className: string;
  render: (v: T, on: boolean) => ReactNode;
}) {
  return (
    <div className={className}>
      {items.map((it) => (
        <div
          key={it.id}
          className={'now-sv' + (it.on ? ' is-on' : '') + (it.enter ? ' is-in' : '')}
          aria-hidden={it.on ? undefined : true}
        >
          {render(it.value, it.on)}
        </div>
      ))}
    </div>
  );
}

/* 小形态底下最近的一句：当前会话最后的那一行，直接用终端里画一行的组件（TermLine），写法和终端里一样；
   这一行变了（新来一行、正在输出的那行长了）自己订阅着重画 */
function NowLast({ session }: { session: Session }) {
  const [ver, bump] = useState(0);
  useEffect(
    () =>
      nowModel.sub((type, convId) => {
        if (convId !== session.convId) return;
        if (type === 'add' || type === 'seed' || type === 'reset' || type === 'update')
          bump((n) => n + 1);
      }),
    [session.convId],
  );
  /* 最近的一句：最后一行里不算每次回复后面的那行用量（stats），那不是一句话 */
  const line = session.lines.findLast((l) => l.kind !== 'stats');
  if (!line) return <NowLastEmpty />;
  return <TermLine line={line} ver={ver} isNew={false} convId={session.convId} />;
}
/* 没有会话可显示：只写现有空状态的标题，不写下面那段说明 */
function NowLastEmpty() {
  const name = useAssistantName();
  return <p className="now-last-empty">{status.online ? '现在很安静' : `${name}离线了`}</p>;
}

/* 会话标签：多一块浮在终端上面的东西，量它的高度写在 .now 上（--now-tabs-h），终端顶上多空出这么高；没有标签时回到 0 */
function useTabsHeight() {
  return useCallback((el: HTMLDivElement | null) => {
    const now = el?.closest<HTMLElement>('.now');
    if (!el || !now) return;
    const fit = () => now.style.setProperty('--now-tabs-h', el.offsetHeight + 'px');
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      now.style.removeProperty('--now-tabs-h');
    };
  }, []);
}

function NowCard({ form }: { form: Form }) {
  const { snap, list, where, setSel, curId } = useNowInfo();
  const fx = useFx();
  const tabsRef = useTabsHeight();
  const tier = tierOf(snap.state);
  const text = stateTextOf(snap);
  const stItems = useSwap(
    { text, tier, tool: snap.state === 'tool' ? snap.tool : undefined },
    text,
    fx,
  );
  const whItems = useSwap(where, where, fx);
  const burst = useBurst(tier, fx);
  const s = sessionFor(curId);
  const small = form === 'small';
  return (
    <div className="now is-card">
      <div className="now-bd" data-no-open>
        <BadgeSpot size={92} />
        {burst > 0 && (
          <span
            key={burst}
            className="now-bu"
            style={{ '--bu': TIER_HUE[tier] } as CSSProperties}
            aria-hidden="true"
          >
            {BURST_ANGLES.map((a) => (
              <i key={a} style={{ '--a': a + 'deg' } as CSSProperties} />
            ))}
          </span>
        )}
      </div>
      <div className="now-sr">
        <SwapStack
          items={stItems}
          className="now-st"
          render={(v, on) => (
            <>
              <span className="w-big" style={{ color: TIER_TEXT[v.tier] }}>
                {v.text}
              </span>
              {/* 工具名跟着这一项走：在场的这一项用实时的（工具换了就跟着换），退场的那一项留着它当时的 */}
              {on ? <ToolName /> : v.tool ? <span className="badge-tool">{v.tool}</span> : null}
            </>
          )}
        />
      </div>
      <div className="now-wh w-up">
        <SwapStack items={whItems} className="now-whs" render={(v) => <span>{v}</span>} />
      </div>
      {small ? (
        <div className="now-last w-q">{s ? <NowLast session={s} /> : <NowLastEmpty />}</div>
      ) : (
        <>
          {list.length >= 2 && (
            <div className="now-tabs-wrap" ref={tabsRef}>
              <Tabs value={curId} onValueChange={(v) => setSel(String(v))}>
                <TabList className="now-tabs" aria-label="进行中的对话" activateOnFocus>
                  {list.map((ss) => {
                    const st = status.conv.get(ss.convId);
                    return (
                      <Tab key={ss.convId} value={ss.convId}>
                        <Dot tone={STATE_TONE[st ? st.state : 'idle']} />
                        {ss.title}
                      </Tab>
                    );
                  })}
                </TabList>
              </Tabs>
            </div>
          )}
          <Pane className="now-host">
            {s ? <Terminal key={sessKey(s)} session={s} dim /> : <NowEmpty />}
          </Pane>
        </>
      )}
    </div>
  );
}

function NowView({ mode, form, handle }: ViewProps) {
  return mode === 'full' ? <NowFull handle={handle} /> : <NowCard form={form} />;
}

export const NOW_DEF: WidgetDef = {
  id: 'now',
  name: '此刻',
  icon: IconNow,
  defaultSize: '2x2',
  lit: { hue: '#9fb0ff', x: '4%', y: '104%', period: '11s', delay: '0s' },
  refreshOn: ['status'],
  /* 部件色跟着状态：空闲、离线是原来的淡蓝，等待合并到重试中是金，出错是红（model/now-rules.ts） */
  litHue: () => hueOfState(status.snapshot().state),
  smallOpensFull: true,
  init(w) {
    /* 有人触发洛璃（等待合并，或者不等待、直接开始的回复；任务到点也一样，Telegram 里它先有等待合并）：「此刻」自动展开成浮窗，
       受设置里的开关控制；网页会话里的回复不自动展开；刷新、重连时按现场补发的（replay）是已经在进行的回复，不展开 */
    const expand = ({ convId, replay }: { convId: string; replay?: boolean }) => {
      const c = db.conv(convId);
      if (!replay && prefs.get().autoNow && c && c.platform !== 'web') nowCtl.autoExpand();
    };
    w.on('reply:wait', expand);
    w.on('reply:start', expand);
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
  thumb() {
    const s = status.snapshot();
    const short = env.narrow;
    if (s.state === 'offline') return short ? '离线' : `离线 · ${lastOnlineText()}`;
    if (!s.count) {
      if (!status.lastReplyAt) return short ? '空闲' : '空闲 · 今天还没有新的回复';
      return short
        ? '空闲 · ' + (recentReply(status.lastReplyAt) ? '刚刚回复过' : relTime(status.lastReplyAt))
        : '空闲 · ' + lastReplyText(status.lastReplyAt);
    }
    const name = s.state === 'tool' ? '调用 ' + (s.tool || '工具') : STATE_TEXT[s.state];
    return (
      <>
        <em>{name}</em> · {s.count >= 2 ? s.count + ' 个会话' : s.list[0].title}
      </>
    );
  },
  View: NowView,
};
