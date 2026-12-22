import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { replyFree, useFlow } from '@luoli/ui/chat';
import { EASE_OUT_CSS } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { capsuleLine } from '../model/capsule';
import { UNSETTLED } from '../widgets/now/grow';

/* 胶囊里正在输出的那一句（回复，或正在想的内容）。末尾的字和「此刻」里那一行的末尾是同一个：放字的节奏和那边一样
   （库的 useFlow，参数照那边传：回复照 Typed，思考照 FlowText），放出来的直接出现，不落下、不渐显。
   样子是限高一行：折行交给浏览器，里面的整块字往上挪到只露最后一行，已经出现的字不动。
   滚走很久的行从字里丢掉：从最后一行的行首切，浏览器从那里重新折，看得见的字位置不变 */

/** 换行时往上滚多久，从半行处滚起（新的一行一出来就看得见）。滚的途中上下两行各露一半，
    两次换行隔得比 ROLL_GAP_MS 近（来得快）时直接换，不老是半行半行的 */
const ROLL_MS = 100;
const ROLL_GAP_MS = 400;
/** 滚走的行积到这么多就从字里丢掉 */
const DROP_LINES = 3;

export function CapsuleText({
  text,
  kind,
  fromStart,
  onShown,
}: {
  text: string;
  kind: 'reply' | 'think';
  fromStart: boolean;
  /** 画出来过了：以后再画这一行，已经有的字直接显示 */
  onShown: () => void;
}) {
  const { view } = useFlow(
    text,
    kind === 'reply'
      ? { free: replyFree, unsettled: UNSETTLED }
      : { fromStart, unsettled: UNSETTLED },
  );
  useEffect(() => {
    onShown();
  }, []);
  const shown = capsuleLine(text.slice(0, view.end), kind);
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  /* 从第几个字起画。前面的字变了（记号写完了被去掉）就从头 */
  const [cut, setCut] = useState({ at: 0, head: '' });
  const at = shown.startsWith(cut.head) ? cut.at : 0;
  const last = useRef({ over: 0, at: 0, time: 0 });
  const fit = () => {
    const box = boxRef.current!;
    const el = textRef.current!;
    const line = box.clientHeight;
    if (!line) return;
    const over = Math.max(0, el.offsetHeight - line);
    const prev = last.current;
    const rolled = prev.at === at && over > prev.over + 1;
    el.style.transform = over ? `translateY(${-over}px)` : '';
    if (rolled) {
      const now = performance.now();
      el.getAnimations().forEach((a) => a.cancel());
      if (now - prev.time > ROLL_GAP_MS && motionOn())
        el.animate(
          [
            { transform: `translateY(${line / 2 - over}px)` },
            { transform: `translateY(${-over}px)` },
          ],
          { duration: ROLL_MS, easing: EASE_OUT_CSS },
        );
      prev.time = now;
    }
    prev.over = over;
    prev.at = at;
    if (over >= line * DROP_LINES - 1 && !el.getAnimations().length) {
      const start = at + lastLineStart(el, line);
      setCut({ at: start, head: shown.slice(0, start) });
    }
  };
  useLayoutEffect(fit);
  /* 框的大小变了（会话名、用时占的宽度变了）重新摆 */
  const latest = useRef(fit);
  latest.current = fit;
  useLayoutEffect(() => {
    const ro = new ResizeObserver(() => latest.current());
    ro.observe(boxRef.current!);
    return () => ro.disconnect();
  }, []);
  return (
    <span className="sb-stream" data-kind={kind} ref={boxRef}>
      <span className="sb-text" ref={textRef}>
        {shown.slice(at)}
        {shown && <i className="sb-cursor" />}
      </span>
    </span>
  );
}

/** 折行以后最后一行从第几个字开始 */
function lastLineStart(el: HTMLElement, line: number): number {
  const node = el.firstChild as Text;
  const range = document.createRange();
  const top = el.getBoundingClientRect().top + el.offsetHeight - line;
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
