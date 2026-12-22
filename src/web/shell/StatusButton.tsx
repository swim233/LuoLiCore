import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { animate } from 'motion';
import { Button } from '@luoli/ui/controls';
import { EASE_OUT, EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { SwapStack, useFx, useSwap } from '../components/Swap';
import type { Fx } from '../components/Swap';
import { TierBadge } from '../components/TierBadge';
import { calledTool } from '../model/capsule';
import { useNow } from '../lib/now';
import { bus } from '../model/bus';
import { getSource } from '../model/source';
import { beginRetry, useLinkPhase, useRetrying } from '../model/link';
import { nowModel } from '../model/nowModel';
import type { Line } from '../model/nowModel';
import { TIER_HUE } from '../model/now-rules';
import { status, useStatus } from '../model/status';
import { barView, fmtElapsed } from '../model/status-bar';
import type { BarView } from '../model/status-bar';
import { useAssistantName } from '../model/who';
import { fsBusy, openFull } from '../state/actions';
import { desk, useDesk } from '../state/desk';
import { togglePop, useNowPop } from '../state/now-pop';
import { CapsuleText } from './CapsuleText';

/* 顶栏的状态钮：左上角的名字、状态、通向「此刻」的入口都在这一个钮里。里面从左到右：徽记、名字（金色）、状态、后面跟着的内容（样式在 styles/top.css）。
   显示什么见 model/status-bar.ts：空闲时后面一句最淡的小字；工作中变金、展开成一条（最宽 720）：一道竖线、所在的会话、正在输出的那一句、用时；
   出错、离线各是自己的字；连不上核心服务时写「连接中断」，右边一个「立即重连」。
   点它：桌面上浮出「此刻」的小窗，再点收起；全屏开着时切到「此刻」的全屏。
   整个钮是一个元素（.status），点的那个按钮（.sb-hit）盖在上面，徽记在按钮外面：状态换了、连接断了又连上，徽记不重新建，换样子的过渡不断。 */
export function StatusButton() {
  const snap = useStatus();
  const phase = useLinkPhase();
  const retrying = useRetrying();
  const name = useAssistantName();
  const open = useNowPop((s) => s.open);
  const tabsOn = useDesk((s) => !!s.full);
  /* 「上次回复在 20 分钟前」要变：每 30 秒重算；会话列表整批换了（上次回复的时间也可能是新的）时也算 */
  const now = useNow(30_000, { on: (refresh) => bus.on('data:reset', refresh) });
  const view = barView({
    snap,
    down: phase === 'down',
    lastReplyAt: status.lastReplyAt,
    now,
  });
  const down = view.kind === 'down';
  const ref = useRef<HTMLDivElement>(null);
  const fx = useFx(() => status.fxMark());
  /* 状态的字换的时候旧的淡出、新的浮上来（和「此刻」小窗的状态大字一样）。叠里现在这一项换好了，才按新的字量整条的宽度 */
  const words = useSwap({ text: view.text, kind: view.kind }, view.text, fx);
  const word = words.find((it) => it.on)!;
  const wordRef = useRef<HTMLSpanElement>(null);
  /* 宽度变了（种类、字、后面的小字变了，或者标签条出现、消失把可用的宽度换了）：放一段过渡 */
  useStripWidth(ref, [view.kind, word.value.text, view.hint ?? '', retrying, tabsOn].join('|'));
  /* 要在上面那个后面：量整条的目标宽度时，字这一格得是它自己的宽度 */
  useSlotWidth(wordRef, word.id);
  const click = () => {
    const f = desk.get().full;
    if (f) {
      if (f.id !== 'now') openFull('now');
      return;
    }
    /* 全屏正在收回去：等它收完 */
    if (fsBusy()) return;
    togglePop();
  };
  const label = [name, view.text, view.hint].filter(Boolean).join('，');
  return (
    <div
      ref={ref}
      className="status"
      id="top-status"
      data-kind={view.kind}
      data-tone={view.tone}
      data-open={open ? '' : undefined}
      style={{ '--sc': TIER_HUE[view.tone] } as CSSProperties}
    >
      <span className="sb-icon" id="top-badge" aria-hidden="true">
        <TierBadge size={18} ring={28} />
      </span>
      <span className="sb-body" aria-hidden={down ? undefined : true}>
        {!down && <span className="sb-name">{name}</span>}
        <span className="sb-state" ref={wordRef}>
          <SwapStack items={words} className="sb-words" render={(v) => <span>{v.text}</span>} />
        </span>
        {view.kind === 'idle' && view.hint && <span className="sb-hint">{view.hint}</span>}
        {view.kind === 'work' && <WorkTail view={view} ids={snap.list.map((x) => x.id)} fx={fx} />}
      </span>
      {down ? (
        <Button
          size="sm"
          className="sb-retry"
          aria-disabled={retrying}
          onClick={() => {
            if (beginRetry()) getSource().reconnect();
          }}
        >
          {retrying ? '重连中' : '立即重连'}
        </Button>
      ) : (
        <button
          type="button"
          className="sb-hit"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls="now-pop"
          onClick={click}
        />
      )}
    </div>
  );
}

/* 工作中的后半截：一道竖线、所在的会话、正在输出的那一句（回复或正在想的内容，都没有时空着）、用时 */
function WorkTail({ view, ids, fx }: { view: BarView; ids: string[]; fx: Fx }) {
  return (
    <>
      <span className="sb-sep" />
      <span className="sb-loc">{view.where}</span>
      <StreamCell convId={view.convId} fx={fx} />
      <Elapsed ids={ids} />
    </>
  );
}

interface Stream {
  /** 那一行的 id；没有字在输出时是空串 */
  id: string;
  kind: 'reply' | 'think';
  text: string;
  /** 这一行是在页面上从没有字长出来的：第一批字也照节奏放 */
  fromStart: boolean;
  line?: Line;
}
const NONE = (): Stream => ({ id: '', kind: 'reply', text: '', fromStart: false });

/** 一个会话正在输出的那一行（nowModel 里的 cur，在想的时候是 think；逐字累加）。等待、调用工具时没有；
 *  想完了、后面还没有别的时留着（小窗里还在放剩下的字）。只留现在这一行，换下去的由叠里那一项自己拿着 */
function useStream(convId?: string): Stream {
  const [, setN] = useState(0);
  const kept = useRef<Stream>(NONE());
  const emptyId = useRef('');
  const current = () => {
    const s = convId ? nowModel.get(convId) : undefined;
    return { s, line: s?.cur?.streaming ? s.cur : s?.think };
  };
  useEffect(() => {
    if (!convId) return;
    setN((n) => n + 1);
    return nowModel.sub((type, id) => {
      if (type !== 'sessions' && id !== convId) return;
      const { line } = current();
      /* 按现场补发的不算长出来的：直接是最终的样子 */
      if (line && !line.text && !nowModel.replaying()) emptyId.current = line.id;
      setN((n) => n + 1);
    });
  }, [convId]);
  const { s, line } = current();
  const old = kept.current;
  if (line) {
    if (old.id !== line.id) {
      kept.current = { ...NONE(), id: line.id, fromStart: emptyId.current === line.id };
      /* 用过就清：切走又切回来的不从头放 */
      emptyId.current = '';
    }
    Object.assign(kept.current, {
      kind: line.kind === 'think' ? 'think' : 'reply',
      text: line.text,
      line,
    });
  } else if (
    old.line?.kind === 'think' &&
    !old.line.aborted &&
    s?.lines.includes(old.line) &&
    !calledTool(s.lines, old.line)
  ) {
    old.text = old.line.text ?? '';
  } else if (old.id) kept.current = NONE();
  return kept.current;
}

/* 这一格：换了一行（想的 → 回复）时直接换成新的；清空（调用工具了）时旧的很快淡掉（styles/top.css） */
function StreamCell({ convId, fx }: { convId?: string; fx: Fx }) {
  const v = useStream(convId);
  const items = useSwap(v, v.id, fx);
  return (
    <SwapStack
      items={items}
      className="sb-cell"
      render={(x) =>
        x.id ? (
          <CapsuleText
            text={x.text}
            kind={x.kind}
            fromStart={x.fromStart}
            onShown={() => (x.fromStart = false)}
          />
        ) : null
      }
    />
  );
}

/** 用时：从这次回复发出请求起（服务给的时间），每 0.1 秒更新；几个会话同时在回复时从最早的那个起算；都还在等待合并时不显示 */
function Elapsed({ ids }: { ids: string[] }) {
  useNow(100);
  const since = nowModel.requestAt(ids);
  if (since === undefined) return null;
  return <span className="sb-time">{fmtElapsed(Date.now() - since)}</span>;
}

/* 状态的字换了、宽度不一样时，这一格的宽度从旧的走到新的，后面的竖线、会话名跟着挪。
   改宽度要重排：后面那一格能用的宽度跟着变，只能用真实的宽度。退场的旧字不占宽度（styles/top.css） */
function useSlotWidth(ref: RefObject<HTMLElement | null>, key: number) {
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const from = el.getAnimations().length ? el.getBoundingClientRect().width : last.current;
    el.getAnimations().forEach((a) => a.cancel());
    const to = el.offsetWidth;
    last.current = to;
    if (from == null || !motionOn() || Math.abs(from - to) < 1) return;
    el.animate([{ width: `${from}px` }, { width: `${to}px` }], {
      duration: 360,
      easing: EASE_OUT_CSS,
    });
  }, [key]);
}

/* 条的宽度跟着内容变：.status 的宽度是样式定的（空闲、出错、离线是内容那么宽，工作中是 min(720, 能用的宽度)），换种样子时从现在的宽度过渡到新的。
   做法：key 变了，在画出来之前量新样子的宽度（先拿掉行内的 width），再把行内的 width 写回起点，用 Motion 逐帧改到终点，走完把行内的 width 拿掉，
   所以结束以后没有残留的宽度。过渡走到一半又换了：起点是这一刻量到的宽度，从那里改道，能中途反向。关了动画时不放，直接到位。
   稳定的宽度（lastW）由 ResizeObserver 跟着记：窗口大小变了、字体换了，下一次的起点也是对的。 */
function useStripWidth(ref: RefObject<HTMLElement | null>, key: string) {
  const lastW = useRef<number | null>(null);
  const run = useRef<{ stop(): void } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const from = run.current ? el.getBoundingClientRect().width : lastW.current;
    run.current?.stop();
    run.current = null;
    el.style.width = '';
    const to = el.getBoundingClientRect().width;
    lastW.current = to;
    if (from == null || !motionOn() || Math.abs(from - to) < 1) return;
    el.style.width = from + 'px';
    const a = animate(from, to, {
      duration: 0.36,
      ease: EASE_OUT,
      onUpdate: (v) => {
        el.style.width = v + 'px';
      },
      onComplete: () => {
        el.style.width = '';
        run.current = null;
      },
    });
    run.current = a;
  }, [key]);
  useEffect(() => {
    const el = ref.current!;
    const ro = new ResizeObserver(() => {
      if (!run.current) lastW.current = el.getBoundingClientRect().width;
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      run.current?.stop();
      el.style.width = '';
    };
  }, []);
}
