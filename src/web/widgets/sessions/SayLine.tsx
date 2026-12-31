import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { replyFree, useFlow } from '@luoli/ui/chat';
import { softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { calledTool, capsuleLine } from '../../model/capsule';
import { nowModel } from '../../model/nowModel';
import type { Line } from '../../model/nowModel';
import { useDesk } from '../../state/desk';
import { UNSETTLED } from '../now/grow';

/* 左上角会话名下面的一行：她正在说（或正在想）的那一句。「此刻」卡片能看到时不写；开着别的整页、会话资料时才写。
   末尾的字和「此刻」里那一行的末尾是同一个，放字的节奏照那边（useFlow）。样子是限高一行：折行交给浏览器，整块往上挪到只露最后一行。
   滚走很久的行从最后一行的行首切掉，浏览器从那里重新折，看得见的字位置不变 */

const ROLL_MS = 150;
/** 滚的时候上边淡掉 10 像素，下边 5：不淡的话，上一行被切掉一半的字挨着上面的状态，像两行叠住。
 *  图只在滚的动画里有，停着时不留蒙版。里面不能写变量：Chrome 只在动画的第一帧代入一次，后面变了不跟 */
const MASK =
  'linear-gradient(transparent, var(--ll-mask) 10px, var(--ll-mask) calc(100% - 5px), transparent)';
/** 滚走的行积到这么多就从字里丢掉 */
const DROP_LINES = 3;

export function SayLine({ convId }: { convId: string | undefined }) {
  const hidden = useDesk((s) => (s.full ? s.full.id === 'now' : !s.info));
  return <Say convId={hidden ? undefined : convId} />;
}

interface Stream {
  line: Line;
  /** 这一行是在页面上从没有字长出来的：第一批字也照节奏放 */
  fromStart: boolean;
}

/** 一个会话正在输出的那一行。等待、调用工具时没有；想完了、后面还没有别的时留着（剩下的字还在放） */
function useStream(convId: string | undefined): Stream | null {
  const [, again] = useState(0);
  const kept = useRef<Stream | null>(null);
  const emptyId = useRef('');
  useEffect(() => {
    if (!convId) return;
    return nowModel.sub((type, id) => {
      if (type !== 'sessions' && id !== convId) return;
      const s = nowModel.get(convId);
      const line = s?.cur?.streaming ? s.cur : s?.think;
      /* 按现场补发的不算长出来的：直接是最终的样子 */
      if (line && !line.text && !nowModel.replaying()) emptyId.current = line.id;
      again((n) => n + 1);
    });
  }, [convId]);
  const s = convId ? nowModel.get(convId) : undefined;
  const line = s?.cur?.streaming ? s.cur : s?.think;
  const old = kept.current;
  if (line) {
    if (old?.line !== line) kept.current = { line, fromStart: emptyId.current === line.id };
  } else if (
    old &&
    !(
      old.line.kind === 'think' &&
      !old.line.aborted &&
      s?.lines.includes(old.line) &&
      !calledTool(s.lines, old.line)
    )
  )
    kept.current = null;
  return kept.current;
}

function Say({ convId }: { convId: string | undefined }) {
  const now = useStream(convId);
  /* 没有了的淡掉，淡的时候字还在 */
  const last = useRef(now);
  if (now?.line.text) last.current = now;
  const v = last.current;
  return (
    <span className="lt-say" aria-hidden="true" data-on={now?.line.text ? '' : undefined}>
      {v && (
        <Roll
          key={v.line.id}
          text={v.line.text ?? ''}
          kind={v.line.kind === 'think' ? 'think' : 'reply'}
          fromStart={v.fromStart}
        />
      )}
    </span>
  );
}

function Roll({
  text,
  kind,
  fromStart,
}: {
  text: string;
  kind: 'reply' | 'think';
  fromStart: boolean;
}) {
  const { view } = useFlow(
    text,
    kind === 'reply'
      ? { free: replyFree, unsettled: UNSETTLED }
      : { fromStart, unsettled: UNSETTLED },
  );
  const shown = capsuleLine(text.slice(0, view.end), kind);
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  /* 从第几个字起画。前面的字变了（记号写完了被去掉）就从头 */
  const [cut, setCut] = useState({ at: 0, head: '' });
  const at = shown.startsWith(cut.head) ? cut.at : 0;
  const last = useRef({ over: 0, at: 0 });
  const fit = () => {
    const line = boxRef.current!.clientHeight;
    const el = textRef.current!;
    if (!line) return;
    const over = Math.max(0, el.offsetHeight - line);
    const prev = last.current;
    last.current = { over, at };
    el.style.marginTop = `${-over}px`;
    if (prev.at === at && over > prev.over && motionOn()) {
      el.getAnimations().forEach((a) => a.cancel());
      el.animate([{ transform: `translateY(${line}px)` }, { transform: 'none' }], {
        duration: ROLL_MS,
        easing: softSteps(line),
      });
      fadeEdges(boxRef.current!);
    }
    if (over >= line * DROP_LINES - 1 && !el.getAnimations().length) {
      const start = at + lastLineStart(el, line);
      setCut({ at: start, head: shown.slice(0, start) });
    }
  };
  useLayoutEffect(fit);
  /* 左列拉宽拉窄了重新摆 */
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => latest.current());
    ro.observe(boxRef.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <span className="lt-say-in" data-kind={kind} ref={boxRef}>
      <span ref={textRef}>{shown.slice(at)}</span>
    </span>
  );
}

/** 滚的这一会儿把蒙版上下两段淡的移进框里，再移出去（停着时的位置在 say.css）。上一次还没滚完时从眼前的位置接着 */
function fadeEdges(box: HTMLElement) {
  const { maskPosition, maskSize } = getComputedStyle(box);
  box.getAnimations().forEach((a) => a.cancel());
  const inside = { maskPosition: '0 0', maskSize: '100% 100%' };
  box.animate(
    [
      { maskImage: MASK, maskPosition, maskSize },
      { ...inside, offset: 0.12 },
      { ...inside, offset: 0.6 },
      { maskImage: MASK },
    ],
    ROLL_MS,
  );
}

/** 折行以后最后一行从第几个字开始 */
function lastLineStart(el: HTMLElement, line: number): number {
  const node = el.firstChild as Text;
  const range = document.createRange();
  const top = el.getBoundingClientRect().bottom - line;
  let lo = 0;
  let hi = node.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    range.setStart(node, mid);
    range.setEnd(node, mid + 1);
    if (range.getBoundingClientRect().bottom > top + line / 2) hi = mid;
    else lo = mid + 1;
  }
  /* 别切在代理对中间 */
  const code = node.data.charCodeAt(lo);
  return code >= 0xdc00 && code <= 0xdfff ? lo - 1 : lo;
}
