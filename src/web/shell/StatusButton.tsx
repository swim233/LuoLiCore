import { useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { animate } from 'motion';
import { Button } from '@luoli/ui/controls';
import { EASE_OUT } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { TierBadge } from '../components/TierBadge';
import { bus } from '../model/bus';
import { getSource } from '../model/source';
import { beginRetry, useLinkPhase, useRetrying } from '../model/link';
import { nowModel } from '../model/nowModel';
import { TIER_HUE } from '../model/now-rules';
import { status, useStatus } from '../model/status';
import { barView, fmtElapsed, streamTail } from '../model/status-bar';
import type { BarView } from '../model/status-bar';
import { useAssistantName } from '../model/who';
import { fsBusy, openFull } from '../state/actions';
import { desk, useDesk } from '../state/desk';
import { togglePop, useNowPop } from '../state/now-pop';

/* 顶栏的状态钮：并掉原来的状态、「此刻」和左上角的名字。里面从左到右：徽记、名字（金色）、状态、后面跟着的内容（样式在 styles/top.css）。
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
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    /* 「上次回复在 20 分钟前」要变：每 30 秒重算；会话列表整批换了（上次回复的时间也可能是新的）时也算 */
    const t = setInterval(() => setNow(Date.now()), 30_000);
    const off = bus.on('data:reset', () => setNow(Date.now()));
    return () => {
      clearInterval(t);
      off();
    };
  }, []);
  const view = barView({
    snap,
    down: phase === 'down',
    lastReplyAt: status.lastReplyAt,
    now,
  });
  const down = view.kind === 'down';
  const ref = useRef<HTMLDivElement>(null);
  /* 宽度变了（种类、字、后面的小字变了，或者标签条出现、消失把可用的宽度换了）：放一段过渡 */
  useStripWidth(ref, [view.kind, view.text, view.hint ?? '', retrying, tabsOn].join('|'));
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
        <span className="sb-state">{view.text}</span>
        {view.kind === 'idle' && view.hint && <span className="sb-hint">{view.hint}</span>}
        {view.kind === 'work' && <WorkTail view={view} ids={snap.list.map((x) => x.id)} />}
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

/* 工作中的后半截：一道竖线、所在的会话、正在输出的那一句（没有字在输出时空着）、用时 */
function WorkTail({ view, ids }: { view: BarView; ids: string[] }) {
  return (
    <>
      <span className="sb-sep" />
      <span className="sb-loc">{view.where}</span>
      <StreamText convId={view.convId} />
      <Elapsed ids={ids} />
    </>
  );
}

/** 一个会话正在输出的那一行的文字（nowModel 里的 cur，逐字累加）；不在输出（等待、思考、调用工具）时是空的 */
function useStreamText(convId?: string) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!convId) {
      setText('');
      return;
    }
    const read = () => {
      const cur = nowModel.get(convId)?.cur;
      setText(cur?.streaming ? (cur.text ?? '') : '');
    };
    read();
    return nowModel.sub((type, id) => {
      if (type === 'sessions' || id === convId) read();
    });
  }, [convId]);
  return text;
}

/* 放不下时截掉前面、留着最新的：容器是 direction: rtl、字回到 ltr（styles/top.css 的 .sb-stream），溢出的是左边；
   溢出了才给左边加淡出的遮罩（data-cut），没溢出时不遮 */
function StreamText({ convId }: { convId?: string }) {
  const text = streamTail(useStreamText(convId));
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => el.toggleAttribute('data-cut', el.scrollWidth > el.clientWidth + 1);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  return (
    <span className="sb-stream" ref={ref}>
      <span className="sb-text">
        {text}
        {text && <i className="sb-cursor" />}
      </span>
    </span>
  );
}

/** 用时：从这次回复触发起（服务给的时间），每 0.1 秒更新；几个会话同时在回复时从最早的那个起算 */
function Elapsed({ ids }: { ids: string[] }) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const fallback = useRef(Date.now());
  useEffect(() => {
    const t = setInterval(tick, 100);
    return () => clearInterval(t);
  }, []);
  const since = nowModel.replyAt(ids) ?? fallback.current;
  return <span className="sb-time">{fmtElapsed(Date.now() - since)}</span>;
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
