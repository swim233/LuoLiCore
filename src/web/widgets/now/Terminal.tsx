import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { colorOf, Hl, Markdown, Pic, Term, TermDay, TermRow, Typed } from '@luoli/ui/chat';
import { bezierAt, EASE_OUT, EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { isSliding } from '@luoli/ui/slide';
import { isWheeling } from '@luoli/ui/wheel';
import { fmtTime } from '@luoli/ui/util';
import { JumpDown, jumpToBottom } from '../../components/JumpDown';
import { jumpShown } from '../../components/jump-rules';
import { useAssistantName } from '../../model/who';
import { markOf } from '../../model/quote';
import { nowModel } from '../../model/nowModel';
import { lineImageMark, useLineImageOpener } from '../../model/open-image';
import type { Line, Session } from '../../model/nowModel';
import { useDayNow } from './hooks';
import { pushAmount } from './push';
import { ThinkBody, ToolBody } from './TermDetail';
import type { Host, OnRowStep, OnView } from './TermDetail';
import { PUSH_MS, UNSETTLED } from './grow';
import { memoryToKeep, usableMemory } from './term-memory';
import type { TermMemory } from './term-memory';
import { withDays } from './term-days';
import { stardustAt } from './stardust';

/* 「此刻」的终端：一行是库的终端行（TermRow）：时间、名字、记号、正文四格；洛璃的回复 ✦、工具调用 ◇、状态和统计 ·，洛璃的行和工具的行带抬起的面。
   名字一列宽 6 个字（--ll-term-who-w，样式在 now-full.css；库默认 3.4 只够三个汉字；名字里的中文是界面字，全是汉字时放得下 6 个），超出时末尾带省略号、截在整字上，悬停看全名。新行进来时整体平滑上推，最上面的行滚到浮着的头部下面，在那里糊掉。
   两处用它：全屏的主栏（host="col"：终端自己是栏的滚动区，栏头盖在上面）和顶栏小窗（host="pane"：窗格的滚动区）。
   行用 @tanstack/react-virtual 排（动态高度）；洛璃正在说的那一行是光标打字（库的 Typed）：按 Markdown 排版，高度随放出的字变。
   滚动：挂上时从底部开始；停在底部时（离底小于 STICK_PX）新内容贴底、照常上推；往上翻着时新内容不把人拉回底部、也不上推，
   视野里的行不跳；离底超过可见高度的三分之一时右下角浮出「到底部」的钮（components/JumpDown.tsx，会话的时间线也用它），点了回到最底下、恢复贴底。
   换到别的全屏再回来：往上翻着的话，回来时停在原来看的那一行（每个会话各记一份，记在模块里，termMemory）。
   换日的分隔（库的 TermDay，放在哪几行前面见 term-days.ts）和行一样是虚拟列表里的一项（排、量高度、认位置都用项的 id；分隔的 id 只由那一天决定），
   但它不是消息：不算进行，「到底部」的钮、停在底部、记着的最后一行都只看行；上推时它跟着它那一天的第一行（那一行是新来的，它也算新来的）。
   思考行、工具行能展开（TermDetail.tsx），高度一帧一帧地过渡（grow.tsx），这些变高不走上推。用户点开合时行头留在原处（toggleView）：收起后下面的内容不够滚时行区域先垫着高度（hold），往上翻时放掉。 */
const animated = new Set<string>(); // 已经放过淡入的行：虚拟滚动把它重新挂上时不重放
/* 窗口宽度变了（形变、调整大小、进出全屏）：折行变了，行高跟着变，之后这么久内的变高不上推 */
const RESIZE_QUIET_MS = 400;
/* 离底小于这么多像素算停在底部。比会话时间线的 80px 小：这里一行才 22px，往上翻一两行就该算离开了 */
const STICK_PX = 40;
/* 用户刚做了滚动的操作（滚轮、触摸、按键、点滚动条）后这么久内的向上滚动，算用户往上翻（哪怕离底还没到 STICK_PX） */
const USER_MS = 250;
/* 视野上下多画多少行（再往外的行往上翻时才画出来）。画得越多展开时越卡：140 行全画出来（overscan 200）展开时最长的一帧比 12 多约 100ms */
const OVERSCAN = 12;

/* 洛璃正在说的一行。文字是 nowModel 里就地累加的（line.text），到一批来一次 delta：这里自己订阅，只重画这一行；
   同一行可能同时挂在两处（小窗和全屏里的列），各挂各的、各按全文放。流结束（streaming 变假）由外面的 TermLine 重画带进来 */
function StreamBody({
  line,
  convId,
  onSettled,
}: {
  line: Line;
  convId: string;
  onSettled: () => void;
}) {
  const [text, setText] = useState(line.text || '');
  useEffect(() => {
    setText(line.text || ''); // 挂上到订阅之间来的字
    return nowModel.sub((type, cid, l) => {
      if (type === 'delta' && cid === convId && l && l.id === line.id) setText(l.text || '');
    });
  }, [line.id, convId]);
  return (
    <Typed
      streamId={convId}
      cursor="block"
      unsettled={UNSETTLED}
      text={text}
      streaming={!!line.streaming}
      lingerUntil={line.lingerUntil || 0}
      onSettled={onSettled}
      onRevealed={(cursor) => {
        if (line.completed) stardustAt(convId, cursor);
      }}
    />
  );
}

/* 终端里的一行 */
const TermLine = memo(function TermLine({
  line,
  ver,
  isNew,
  convId,
  host,
  onView,
  onRowStep,
  root,
}: {
  line: Line;
  ver: number;
  isNew: boolean;
  convId: string;
  host: Host;
  onView: OnView;
  onRowStep: OnRowStep;
  root: RefObject<HTMLElement | null>;
}) {
  const [settled, setSettled] = useState(false);
  const openImage = useLineImageOpener(line, convId, root);
  const assistantName = useAssistantName();
  void ver;
  const cls = [
    line.task && 'is-task',
    line.retry && 'is-retry',
    line.kind === 'stats' && 'is-stats',
    isNew && motionOn() && 'is-new',
  ]
    .filter(Boolean)
    .join(' ');
  const time = fmtTime(line.at);
  if (line.kind === 'user') {
    // 转发自、回复了哪一条：名字后面、正文前面一小段淡的字（只写名称）
    const mark = markOf(line.quote, assistantName);
    return (
      <TermRow
        kind="user"
        className={cls}
        time={time}
        who={<span title={line.name}>{line.name}</span>}
        whoColor={colorOf(line.uid || line.name || '')}
      >
        {mark && <span className="tl-mark">{mark}</span>}
        <Hl text={line.text || ''} hits />
        {line.images && line.images.length > 0 && (
          <>
            {line.text ? ' ' : ''}
            <br />
            {line.images.map((img, i) => (
              <Pic
                key={i}
                info={img}
                box={76}
                fallback={[76, 54]}
                onOpen={() => openImage(i)}
                openMark={lineImageMark(line, i)}
              />
            ))}
          </>
        )}
      </TermRow>
    );
  }
  const who = <span title={assistantName}>{assistantName}</span>;
  if (line.kind === 'luoli')
    return (
      <TermRow kind="luoli" className={cls} time={time} who={who}>
        {line.streaming || (line.lingerUntil && !settled) ? (
          <StreamBody line={line} convId={convId} onSettled={() => setSettled(true)} />
        ) : (
          <Markdown text={line.text || ''} hits={false} />
        )}
      </TermRow>
    );
  if (line.kind === 'tool')
    return (
      <TermRow kind="tool" className={cls} time={time} who={who}>
        <ToolBody
          line={line}
          host={host}
          onView={onView}
          onRowStep={onRowStep}
          onOpenImage={openImage}
        />
      </TermRow>
    );
  if (line.kind === 'think')
    return (
      <TermRow kind="dim" className={cls} time={time}>
        <ThinkBody line={line} convId={convId} host={host} onView={onView} onRowStep={onRowStep} />
      </TermRow>
    );
  /* 状态（等待合并、重试、出错、任务触发……）和统计（用时、用量；没有时间和记号，字对在正文那一列） */
  const stats = line.kind === 'stats';
  return (
    <TermRow
      kind="dim"
      className={cls}
      tone={line.err ? 'danger' : undefined}
      time={stats ? undefined : time}
      mark={stats ? '' : undefined}
    >
      <span title={line.title}>{line.text}</span>
    </TermRow>
  );
});

/* 往上翻着时（边翻边记）记下视野里的第一行和最后一行是哪行，换到别的全屏、会话的对象换了回来时停在原来看的那一行。每个会话一份，不存页面以外的地方 */
const termMemory = new Map<string, TermMemory>();

/** host：终端放在哪。col 是全屏的主栏（终端自己是栏的滚动区，栏头盖在上面，「到底部」的钮浮在栏的右下角）；pane 是小窗里的窗格（滚动区是窗格的，钮浮在窗格的下浮层里） */
export function Terminal({ session, host = 'pane' }: { session: Session; host?: Host }) {
  const clipRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const [, bump] = useState(0);
  const vers = useRef(new Map<string, number>());
  const mounted = useRef(false);
  /* 挂上以后才来的行（add 事件）。挂上时就有的行、开头补进来的行（seed）不算 */
  const live = useRef(new Set<string>());
  /* 提交的序号，和每一行第一次画出来是第几次提交（见下面的上推） */
  const commitNo = useRef(0);
  const bornAt = useRef(new Map<string, number>());
  /* 全屏里不写最后那行统计（用时、输入、输出）：栏头和右栏已经写了；小窗没有它们，留着 */
  const lines = host === 'col' ? session.lines.filter((l) => l.kind !== 'stats') : session.lines;
  /* 过了零点才变的「现在」：换日的分隔里「今天」「昨天」靠它 */
  const dayNow = useDayNow();
  /* 虚拟列表里排的是项：行，加行与行之间换日的分隔（每次提交重排一遍，最多 140 行）。最后一项总是一行 */
  const items = withDays(lines, dayNow);
  /* 滚动：停在底部（新内容贴底）还是往上翻着；视野里第一行的位置（行 id 和它离视口顶边多远，保持它不动）；
     「到底部」的平滑滚动由库的滑动（@luoli/ui/slide）做，滑的途中 isSliding 为真。
     记下过的位置认不认，按全部的行算（小窗里记下的可能是全屏不写的统计行），换日的分隔也算 */
  const [saved] = useState(() =>
    usableMemory(termMemory.get(session.convId), [...items, ...session.lines]),
  );
  const stick = useRef(!saved);
  const anchor = useRef<{ id: string; off: number } | null>(saved ? saved.anchor : null);
  const lastTop = useRef(0);
  const userAt = useRef(-1e9);
  const pressed = useRef(false);
  /* 离底超过可见高度的三分之一：「到底部」的钮出现（jump-rules.ts） */
  const [far, setFar] = useState(false);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  /* 可以放行的高度（去掉上下的内边距）和上内边距（虚拟器的 scrollMargin：行区域从这里开始） */
  const [view, setView] = useState({ h: 300, top: 0, bottom: 0 });
  const viewH = view.h;
  const geom = useRef(view);
  geom.current = view;
  /* 行区域至少这么高：收起了展开的内容以后，下面不够滚时靠它让行头留在原处 */
  const [hold, setHold] = useState(0);
  /* 点开合以后离底很近、但没有正好在底：等下一次新内容来了再回到贴底（当场贴过去行头就动了） */
  const rejoin = useRef(false);
  const quietUntil = useRef(0);
  /* 高度正在过渡、刚走了一帧的行：这一帧的变高不算进上推 */
  const gliding = useRef(new Set<string>());
  /* 用户点的开合正在过渡：点的时候的滚动位置，收起时行头已经滚出视野的话要带回到哪 */
  const toggling = useRef<{ id: string; top: number; headTop?: number } | null>(null);
  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => clipRef.current,
    estimateSize: () => 25,
    gap: 0,
    /* 行高取量到的带小数的值（一行 25.6 或 21.6）：虚拟器默认取整，每行多 0.4，行越多后面的行越往下掉（19 行时最后一行低 7.2） */
    measureElement: (el, entry) =>
      entry?.borderBoxSize?.[0]?.blockSize ?? (el as HTMLElement).offsetHeight,
    /* 只画视野附近的行，多画 OVERSCAN 行。打开全屏时拿到的是挂上那一刻的画面：虚拟器的位置只靠滚动事件更新，
       事件要到下一帧才来，所以第一次渲染时就得把位置定在底部（initialOffset 给一个超过总高的数，它会画最后的那些行），
       不然副本里底部是空的，要等滚动事件来了才补上 */
    overscan: OVERSCAN,
    initialOffset: () => 1e9,
    getItemKey: (i) => items[i]?.id ?? i,
    initialRect: { width: 400, height: 300 },
    scrollMargin: view.top,
  });
  useEffect(() => {
    const off = nowModel.sub((type, convId, line) => {
      if (convId !== session.convId) return;
      if (type === 'add' && line) live.current.add(line.id);
      if (rejoin.current && (type === 'add' || type === 'think' || type === 'delta')) {
        rejoin.current = false;
        stick.current = true;
      }
      if (type === 'add' || type === 'seed' || type === 'reset') {
        bump((n) => n + 1);
      } else if ((type === 'update' || type === 'view') && line) {
        /* 开合是用户点的，不上推（另一处终端里点的也一样） */
        if (type === 'view') quietUntil.current = performance.now() + RESIZE_QUIET_MS;
        vers.current.set(line.id, (vers.current.get(line.id) || 0) + 1);
        bump((n) => n + 1);
      }
    });
    return off;
  }, [session.convId]);
  useLayoutEffect(() => {
    const clip = clipRef.current!;
    const measure = () => {
      const cs = getComputedStyle(clip);
      const top = parseFloat(cs.paddingTop) || 0,
        bottom = parseFloat(cs.paddingBottom) || 0;
      const h = Math.max(0, clip.clientHeight - top - bottom);
      setView((v) => (v.h === h && v.top === top && v.bottom === bottom ? v : { h, top, bottom }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(clip);
    measure();
    mounted.current = true;
    /* 虚拟器的位置只靠滚动事件更新：滚动范围是 0（内容放得下）时挂上以后不会有滚动事件，它还停在 initialOffset 那个超过总高的数上，
       只画最后的 OVERSCAN 行。下一帧补发一次，让它读到真实的滚动位置 */
    const sync = requestAnimationFrame(() => clip.dispatchEvent(new Event('scroll')));
    /* 「到底部」的钮浮在窗格的下浮层里（在内容和底部的渐进模糊上面，@luoli/ui/scroll 的 Pane 的 .ll-pane-bot） */
    setPane(clip.parentElement?.querySelector<HTMLElement>(':scope > .ll-pane-bot') ?? null);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(sync);
    };
  }, []);
  const total = virt.getTotalSize();
  /* 能滚到的最底下：用行区域自己的高度算，不用 scrollHeight。上推动画正在进行时行区域带着 translateY，scrollHeight 把这段平移也算进去，
     再次渲染时会多滚下去一截，和上推抵消，看上去新行直接就到位了 */
  const bottomTop = () => {
    const clip = clipRef.current;
    if (!clip) return 0;
    const rows = rowsRef.current;
    const content = rows
      ? rows.offsetHeight + geom.current.top + geom.current.bottom
      : clip.scrollHeight;
    return Math.max(0, content - clip.clientHeight);
  };
  /* 「到底部」的钮出不出现：滚动、每次提交（来了新内容、行高量出来）、窗口大小变了都要重算 */
  const updateFar = () => {
    const clip = clipRef.current;
    if (!clip) return;
    const f = jumpShown(bottomTop() - clip.scrollTop, clip.clientHeight);
    setFar((v) => (v === f ? v : f));
  };
  const push = useRef<Animation | null>(null);
  /* 滚动：停在底部还是往上翻着，只由用户的操作改（滚轮、触摸、按键、拖滚动条：操作后 USER_MS 内，或者鼠标还按着）：
     往上滚（哪怕离底还没到 STICK_PX，不然慢慢往上拖时每次渲染都被钉回底部）就是离开，向下滚到离底小于 STICK_PX 就是回到底部。
     程序自己滚的（贴底、保持视野里的行不动、内容变矮浏览器夹住滚动位置）不改它，不然往上翻着时补回来的那一点会把人又钉回去 */
  /* 往上翻着：记下视野里第一行（浮着的头部下面露出来的第一行）的位置，之后保持它不动。每次滚动、每次提交都要重记 */
  const captureAnchor = () => {
    const clip = clipRef.current;
    anchor.current = null;
    if (!clip || stick.current) return;
    const edge = clip.scrollTop + geom.current.top;
    for (let i = 0; i < items.length; i++) {
      const m = virt.measurementsCache[i];
      if (m && m.end > edge) {
        anchor.current = { id: items[i].id, off: m.start - clip.scrollTop };
        return;
      }
    }
  };
  /* 边翻边记：卸掉时才记的话，会话从「服务说的上次回复」换成新来的回复时（对象换了，终端重建），新的终端先渲染、旧的才卸掉，新的读到的是空的 */
  const remember = () => {
    const m = memoryToKeep(stick.current, anchor.current, lastLineId.current);
    if (m) termMemory.set(session.convId, m);
    else termMemory.delete(session.convId);
  };
  const onScroll = () => {
    const clip = clipRef.current!;
    const top = clip.scrollTop;
    /* 和上次记下的一样：是程序自己滚的（贴底、补回视野里的行的位置），不是用户 */
    if (Math.abs(top - lastTop.current) < 0.5) return;
    const up = top < lastTop.current;
    lastTop.current = top;
    if (isSliding(clip)) {
      updateFar();
      return;
    }
    /* 用户的鼠标滚轮缓动在走也算用户在滚：滑行要 0.3 秒以上，最后一个滚轮事件过了 USER_MS 以后的滚动事件不能当成程序自己滚的 */
    const byUser =
      pressed.current || performance.now() - userAt.current < USER_MS || isWheeling(clip);
    if (byUser) {
      rejoin.current = false;
      /* 垫着的高度滚出视野多少放掉多少 */
      if (hold) setHold((h) => Math.min(h, Math.ceil(top + geom.current.h)));
      const near = bottomTop() - top < STICK_PX;
      const next = up ? false : near ? true : stick.current;
      if (next !== stick.current) {
        stick.current = next;
        if (!next) push.current?.cancel(); /* 往上翻了：还没推完的上推停下，行区域回到原位 */
      }
    }
    captureAnchor();
    remember();
    updateFar();
  };
  const touch = () => {
    userAt.current = performance.now();
  };
  useEffect(() => {
    const up = () => {
      pressed.current = false;
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);
  /* 点「到底部」：回到最底下，恢复贴底。近的平滑滚过去，远的先跳到离底一屏的地方再滑完；滚的途中内容还在长，每一帧重算目标；用户自己操作（滚轮、点按、触摸、按键）就放手 */
  const toLatest = () => {
    const clip = clipRef.current!;
    flushSync(() => setHold(0));
    stick.current = true;
    jumpToBottom(clip, { bottom: bottomTop });
  };
  /* 用户点开、收起、显示全部：被点的那一行的行头留在原处（贴底时也是），之后离底近的照旧贴底。
     行在虚拟列表里按自己的起点定位，上面的行不变它就不动，要防的只是贴底把它推上去、内容变矮时浏览器把滚动位置夹回来。
     例外：行头已经滚到上面看不见了（点的是长内容末尾的「收起」），变矮时把行头带回顶上，不然点完落在很后面的行上 */
  const toggleView = (line: Line, next: Pick<Line, 'open' | 'all'>) => {
    const clip = clipRef.current!;
    const i = items.findIndex((x) => x.id === line.id);
    const before = virt.measurementsCache[i];
    if (!before) return;
    const top = clip.scrollTop;
    const headHidden = before.start - top < geom.current.top - 0.5;
    const closing = next.open === false || (next.open === undefined && next.all === false);
    stick.current = false;
    rejoin.current = false;
    quietUntil.current = performance.now() + RESIZE_QUIET_MS;
    toggling.current = {
      id: line.id,
      top,
      headTop: headHidden && closing ? before.start - geom.current.top : undefined,
    };
    flushSync(() => {
      setHold(Math.ceil(top + geom.current.h));
      nowModel.setView(session.convId, line, next);
    });
    /* 关了动画：当场到位 */
    if (!motionOn()) rowStep(line, 1);
  };
  /* 展开内容的高度走了一帧（grow.tsx）：不等 ResizeObserver，当场把新行高交给虚拟器，同一帧里下面的行、滚动位置跟上 */
  const rowStep = (line: Line, p: number) => {
    const clip = clipRef.current;
    const i = items.findIndex((x) => x.id === line.id);
    const row = rowsRef.current?.querySelector<HTMLElement>(`:scope > [data-index="${i}"]`);
    if (!clip || !row) return;
    const t = toggling.current?.id === line.id ? toggling.current : null;
    gliding.current.add(line.id);
    flushSync(() => {
      virt.resizeItem(i, parseFloat(getComputedStyle(row).height));
      bump((n) => n + 1);
    });
    if (!t) return;
    /* 虚拟器对起点在视野上面的行会自己改滚动位置，按点的时候的改回来 */
    clip.scrollTop =
      t.headTop === undefined ? t.top : t.top + (t.headTop - t.top) * bezierAt(EASE_OUT, p);
    lastTop.current = clip.scrollTop;
    if (p >= 1) {
      toggling.current = null;
      const below = bottomTop() - clip.scrollTop;
      if (below < 1) stick.current = true;
      else if (below < STICK_PX) rejoin.current = true;
      remember();
    }
    captureAnchor();
    updateFar();
  };
  const toggleRef = useRef(toggleView);
  toggleRef.current = toggleView;
  const onView = useCallback<OnView>((line, next) => toggleRef.current(line, next), []);
  const stepRef = useRef(rowStep);
  stepRef.current = rowStep;
  const onRowStep = useCallback<OnRowStep>((line, p) => stepRef.current(line, p), []);
  /* 行区域的高度变了（行高量出来、折行变了）时，停在底部的跟着重新贴底。
     关了动画（或系统「减少动态效果」）时窗口不形变，挂上以后的渲染次数少：量出真实行高后虚拟器不再触发渲染，
     挂上时贴底用的是量之前的总高，终端停在最上面。开着动画时窗口的形变多触发了几次渲染，把这个问题盖住了 */
  useEffect(() => {
    const rows = rowsRef.current;
    const clip = clipRef.current;
    if (!rows || !clip) return;
    const ro = new ResizeObserver(() => {
      if (!stick.current || isSliding(clip)) return;
      const to = bottomTop();
      if (Math.abs(clip.scrollTop - to) < 0.5) return;
      clip.scrollTop = to;
      lastTop.current = clip.scrollTop; // 程序自己滚的：onScroll 里不当成用户的操作
    });
    ro.observe(rows);
    return () => ro.disconnect();
  }, []);
  /* 离开时往上翻着的：记下位置；停在底部的不用记，回来就是从底部开始 */
  const lastLineId = useRef<string | undefined>(undefined);
  lastLineId.current = lines[lines.length - 1]?.id;
  useEffect(() => {
    const convId = session.convId;
    return () => {
      const m = memoryToKeep(stick.current, anchor.current, lastLineId.current);
      if (m) termMemory.set(convId, m);
      else termMemory.delete(convId);
    };
  }, [session.convId]);
  /* 末尾来了新行、末尾的行变长时，先把整体往下挪回去，再用 .3 秒推到原位（平滑上推）。
     总高变了不一定是它（挂载后第一次量出真实行高、开头补进较早的行、窗口宽度变化引起折行变化），这些不推：
     推多少按行算，规则和原因见 push.ts。窗口宽度变了以后 RESIZE_QUIET_MS 内的变高也不推（折行变化是分几次量出来的）。
     往上翻着时不推（新内容在看不到的地方） */
  const prevSizes = useRef(new Map<string, number>());
  const prevTotal = useRef(0);
  const prevWidth = useRef(-1);
  useLayoutEffect(() => {
    const clip = clipRef.current!;
    const rows = rowsRef.current;
    const stuck = stick.current;
    const before = clip.scrollTop;
    /* 这一次提交里把视野里的行补回了原位：它就是要保持不动的那一行，不重记（行高还在陆续量出来，重记会换成露出一小条的上一行，之后多挪一截） */
    let corrected = false;
    /* 挂上的第一次提交里行区域的上留白还没量（view.top 是初值 0）：这时记下、补回视野里的行的位置都是错的（回来时停在原来看的那一行就差一个栏头），等量出来的下一次提交再做 */
    const geomOk = Math.abs(view.top - (parseFloat(getComputedStyle(clip).paddingTop) || 0)) < 0.5;
    if (stuck) {
      /* 贴底（「到底部」的平滑滚动途中由它自己滚） */
      if (!isSliding(clip)) clip.scrollTop = bottomTop();
    } else if (anchor.current && geomOk) {
      /* 往上翻着：视野里的行不跳——开头补进来的行、最前面的行被挤掉、上面的行量出真实高度，都会让它的位置变，把滚动位置补回去 */
      const i = items.findIndex((x) => x.id === anchor.current!.id);
      const m = i >= 0 ? virt.measurementsCache[i] : undefined;
      if (m) {
        const d = m.start - clip.scrollTop - anchor.current.off;
        if (Math.abs(d) > 0.5) {
          clip.scrollTop += d;
          corrected = true;
        }
      }
    }
    /* 程序自己改了滚动位置：记下，onScroll 里才不会把它当成用户往上滚（用户往上滚还没来得及处理的，不能记下来） */
    if (clip.scrollTop !== before) lastTop.current = clip.scrollTop;
    const no = commitNo.current++;
    const now = performance.now();
    const width = clip.clientWidth;
    if (prevWidth.current >= 0 && Math.abs(width - prevWidth.current) > 0.5) {
      quietUntil.current = now + RESIZE_QUIET_MS;
      if (hold) setHold(0);
    }
    prevWidth.current = width;
    const sizes = new Map<string, number>();
    items.forEach((x, i) => sizes.set(x.id, virt.measurementsCache[i]?.size ?? 0));
    /* 换日的分隔和它后面那一行（那一天的第一行）一起算：那一行是挂上以后才来的，分隔也是 */
    const pushLive = new Set(live.current);
    items.forEach((x, i) => {
      const next = items[i + 1];
      if ('day' in x && next && live.current.has(next.id)) pushLive.add(x.id);
    });
    /* 高度在过渡的行自己一帧帧地长，不再上推 */
    for (const id of gliding.current) {
      if (prevSizes.current.has(id)) prevSizes.current.set(id, sizes.get(id) ?? 0);
    }
    gliding.current.clear();
    const dy = pushAmount({
      ids: items.map((x) => x.id),
      sizes,
      prev: prevSizes.current,
      live: pushLive,
      born: bornAt.current,
      no,
      gap: virt.options.gap,
    });
    prevSizes.current = sizes;
    /* 行不满一屏时从顶上排，不用滚，也不上推；这一次刚好排满（总高超过可放行的高度）时，只推超出的那一截。
       垫着高度时（hold）同理：新内容先填进空着的地方，超过了才滚 */
    const totalNow = virt.getTotalSize();
    const floor = Math.max(geom.current.h, hold);
    const wasFull = prevTotal.current >= floor;
    prevTotal.current = totalNow;
    const pushDy = wasFull ? dy : Math.min(dy, Math.max(0, totalNow - floor));
    for (const k of bornAt.current.keys()) if (!sizes.has(k)) bornAt.current.delete(k);
    for (const k of live.current) if (!sizes.has(k)) live.current.delete(k);
    const moving =
      stuck && now >= quietUntil.current && motionOn() && clip.isConnected && mounted.current;
    if (moving && pushDy > 0.5 && rows) {
      /* 和第 4.1 版一样：从「此刻还没推完的偏移」再加上这次变高的量出发，推回 0。
         不能直接从 dy 开始：新行先按估计的高度挂上、量出真高度后又变一次，后一次的动画会顶掉前一次，整行的上推就只剩下零头 */
      const cur = new DOMMatrixReadOnly(getComputedStyle(rows).transform).m42 || 0;
      /* 起点不能超过已经滚过的量：内容从不满一屏变成超过一屏时，整体最多挪回没滚时的位置。
         一次长高很多的行（展开着的参数、结果）先按估计高度排、量出来又变一次，不夹住会把整屏先往下甩一截 */
      const from = Math.min(cur + pushDy, clip.scrollTop);
      push.current?.cancel();
      push.current = rows.animate(
        [{ transform: `translateY(${from}px)` }, { transform: 'translateY(0px)' }],
        { duration: PUSH_MS, easing: EASE_OUT_CSS },
      );
    }
    if (geomOk) {
      if (!corrected) captureAnchor();
      remember();
    }
    updateFar();
  });
  const virtItems = virt.getVirtualItems();
  const jumpBtn = <JumpDown shown={far} onClick={toLatest} />;
  return (
    <>
      <div
        className={host === 'col' ? 'term ll-col-scroll' : 'term ll-pane-sc'}
        data-host={host}
        data-under-head={host === 'col' ? '' : undefined}
        ref={clipRef}
        role="log"
        aria-live="polite"
        aria-label="实时对话"
        data-conv={session.convId}
        onScroll={onScroll}
        onWheel={touch}
        onTouchMove={touch}
        onPointerDown={() => {
          pressed.current = true;
          touch();
        }}
        onKeyDown={touch}
      >
        <Term
          className="term-rows"
          ref={rowsRef}
          style={{
            position: 'relative',
            height: Math.max(total, viewH, hold),
            left: 'auto',
            right: 'auto',
            bottom: 'auto',
            display: 'block',
          }}
        >
          {virtItems.map((v) => {
            const item = items[v.index];
            if (!item) return null;
            if (!bornAt.current.has(item.id)) bornAt.current.set(item.id, commitNo.current);
            const isNew = 'line' in item && !animated.has(item.id) && mounted.current;
            animated.add(item.id);
            return (
              <div
                key={v.key}
                data-index={v.index}
                ref={virt.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  right: 0,
                  transform: `translateY(${v.start - view.top}px)`,
                }}
              >
                {'line' in item ? (
                  <TermLine
                    line={item.line}
                    ver={vers.current.get(item.id) || 0}
                    isNew={isNew}
                    convId={session.convId}
                    host={host}
                    onView={onView}
                    onRowStep={onRowStep}
                    root={clipRef}
                  />
                ) : (
                  <TermDay value={item.day} now={dayNow} />
                )}
              </div>
            );
          })}
        </Term>
      </div>
      {host === 'col' ? jumpBtn : pane && createPortal(jumpBtn, pane)}
    </>
  );
}
