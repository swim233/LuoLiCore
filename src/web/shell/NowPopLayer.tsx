import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ACCENT_SCOPE, AccentProvider, accentStyle } from '@luoli/ui/accent';
import { LitLayers } from '@luoli/ui/lit';
import { motionOn } from '@luoli/ui/motion';
import { isDown, useLinkPhase } from '../model/link';
import { hueOfState } from '../model/now-rules';
import { status, useStatus } from '../model/status';
import { NOW_DEF, NowPop } from '../widgets/now/Now';
import { DIM_HUE } from '../state/desk';
import { closePop, useNowPop } from '../state/now-pop';
import { winAccent } from '../state/win-colors';
import { ErrorBoundary, windowText } from '../components/ErrorBoundary';

/* 「此刻」的小窗和后面压暗桌面的一层：点顶栏的状态钮浮出来，再点状态钮、点小窗外面（暗层）、按 Esc 收起。
   小窗是光面（库的 .ll-lit），颜色跟着「此刻」的状态（空闲淡蓝、工作中金、出错红；连接断了褪成灰，同卡片）；暗层是整个窗口那么大的一层半透明的底，
   压在桌面上面、顶栏下面：桌面上别的卡片压暗、点不到，位置一点不动（暗层是固定定位的，不占版面）。
   进出的过渡：开着（open）和画着（mounted）、显出来（shown）是三件事：
   - 打开：先挂上（shown 为假，是收起的样子），下一帧 shown 变真，CSS 过渡（透明度、上挪、缩放）走到「开着」的样子；
   - 收起：shown 变假，过渡走完（样式的时长，这里多留一点）再卸掉；走到一半又点开：shown 又变真，CSS 从此刻的值原路回去（反向），卸掉的计时取消；
   - 关了动画：不过渡，开就开、收就收（样式里 :root.still，这里也不等）。
   小窗开着时全屏打开、连接断开都收起。 */
const LEAVE_MS = 320;
export function NowPopLayer() {
  const open = useNowPop((s) => s.open);
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);
  const phase = useLinkPhase();
  /* 连接断开：状态钮变成「连接中断」，点不开小窗了，开着的收起 */
  useEffect(() => {
    if (phase === 'down') closePop();
  }, [phase]);
  useLayoutEffect(() => {
    if (open && !mounted) setMounted(true);
  }, [open, mounted]);
  useEffect(() => {
    if (open && mounted) {
      if (!motionOn()) {
        setShown(true);
        return;
      }
      /* 先让浏览器按「收起」的样子算一遍样式，下一帧再变成「开着」，过渡才会播 */
      popRef.current?.getBoundingClientRect();
      const id = requestAnimationFrame(() => setShown(true));
      return () => cancelAnimationFrame(id);
    }
    if (!open) {
      setShown(false);
      if (!motionOn()) {
        setMounted(false);
        return;
      }
      const t = setTimeout(() => setMounted(false), LEAVE_MS);
      return () => clearTimeout(t);
    }
  }, [open, mounted]);
  /* 开了：焦点进小窗；收了：焦点还在小窗里（键盘开的）时还给状态钮 */
  useEffect(() => {
    if (shown) popRef.current?.focus({ preventScroll: true });
  }, [shown]);
  useEffect(() => {
    if (open) return;
    const pop = popRef.current;
    if (pop && pop.contains(document.activeElement))
      document.querySelector<HTMLElement>('#top-status .sb-hit')?.focus({ preventScroll: true });
  }, [open]);
  if (!mounted) return null;
  return (
    <>
      <div className="pop-scrim" data-shown={shown ? '' : undefined} onClick={closePop} />
      <NowPopWindow popRef={popRef} shown={shown} />
    </>
  );
}

/* 小窗自己：光面的颜色在这里算（跟着状态，换色走样式里的 0.9 秒过渡）。里面的控件用「此刻」固定的强调色和状态色（不跟状态变），
   同全屏的「此刻」窗口（state/win-colors.ts） */
function NowPopWindow({
  popRef,
  shown,
}: {
  popRef: React.RefObject<HTMLDivElement | null>;
  shown: boolean;
}) {
  useStatus();
  const hue = isDown() ? DIM_HUE : hueOfState(status.snapshot().state);
  const lit = NOW_DEF.lit;
  const accent = winAccent(NOW_DEF.id, lit.hue);
  return (
    <div
      ref={popRef}
      className={`now-pop ll-lit ${ACCENT_SCOPE}`}
      id="now-pop"
      role="dialog"
      aria-label="此刻"
      tabIndex={-1}
      data-shown={shown ? '' : undefined}
      style={
        {
          '--ll-lit-hue': hue,
          '--ll-lit-x': lit.x,
          '--ll-lit-y': lit.y,
          '--ll-lit-period': lit.period,
          '--ll-lit-delay': lit.delay,
          ...accentStyle(accent),
        } as CSSProperties
      }
    >
      <LitLayers />
      <AccentProvider value={accent}>
        <div className="now-pop-in">
          <ErrorBoundary
            at="now-pop"
            kind="pop"
            {...windowText(NOW_DEF)}
            scope={() => document.getElementById('now-pop')}
          >
            <NowPop />
          </ErrorBoundary>
        </div>
      </AccentProvider>
      <i className="ll-lit-line" aria-hidden="true" />
    </div>
  );
}
