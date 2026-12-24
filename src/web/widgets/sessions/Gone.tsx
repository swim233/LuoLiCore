import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Chevron } from '@luoli/ui/controls';
import { cssBezier, DUR_CARD, DUR_MORPH, EASE_MORPH } from '@luoli/ui/easing';
import type { GoneText } from './gone-rules';

/* 移出了上下文的消息的两个零件：收成的那一行，和消息本身外面那层。样式在 styles/gone.css */

const SMALL = 'scale(0.6)';
/* 消息本身的那一层。缩放只在移出、放回时做：气泡缩向那一行、从那一行长回来。停着的时候不缩放，
   所以点开、收回是原大小淡入淡出。中途又变了（放回、点开）从走到的大小接着走 */
export function GoneFold({
  gone,
  shut,
  children,
}: {
  gone: boolean;
  shut: boolean;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef({ gone, shut });
  const anim = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const prev = was.current;
    was.current = { gone, shut };
    if (prev.gone === gone && prev.shut === shut) return;
    const el = box.current?.querySelector<HTMLElement>(':scope > .lm');
    if (!el) return;
    const running = anim.current?.playState === 'running';
    // 停着时点开、收回：不缩放
    if (!running && prev.gone === gone) return;
    const from = running ? getComputedStyle(el).transform : !gone && prev.shut ? SMALL : 'none';
    anim.current?.cancel();
    anim.current = null;
    const to = gone && shut ? SMALL : 'none';
    if (from === to || el.closest('.still')) return;
    anim.current = el.animate([{ transform: from }, { transform: to }], {
      duration: el.closest('[data-tall]') ? DUR_MORPH : DUR_CARD,
      easing: cssBezier(EASE_MORPH),
    });
  }, [gone, shut]);
  return (
    <div className="gi-fold" ref={box} inert={shut}>
      {children}
    </div>
  );
}

/** 收成的那一行：和「监听触发」那一行同一个写法（.evt、.evt-head），两边各一段框的上边。
    移出过的那几条上面放着（不占高度，不露出来时看不见）：出现、消失才能过渡。on：这一行露出来；open：框的上边也露出来 */
export function GoneLine({
  text,
  on,
  open,
  onToggle,
}: {
  text: GoneText | undefined;
  on: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="gl" data-on={on ? '' : undefined} data-open={open ? '' : undefined}>
      <i />
      <div className="evt is-fold gone-evt" inert={!on}>
        <button type="button" className="evt-head" aria-expanded={open} onClick={onToggle}>
          <span className="gone-label">
            {text?.name && <span className="gone-name">{text.name}</span>}
            <span className="gone-what">{text?.text}</span>
          </span>
          <Chevron edge="end" dir={open ? 'down' : 'right'} />
        </button>
      </div>
      <i />
    </div>
  );
}
