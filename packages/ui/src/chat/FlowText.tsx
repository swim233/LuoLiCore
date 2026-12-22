import { memo, useLayoutEffect } from 'react';
import { useFlow } from './flow';
import { freshNodes } from './Fresh';
import { cpLen, makeCuts } from './typing';
import type { Cut } from './typing';

/* 逐字显示的纯文字（不过 Markdown、没有光标）：和回复同一个节奏（flow.ts），刚出现的字轻轻落下。
   按换行切成段，每段一块：长文字一帧里只重排正在长的那一段，前面完了的段不重画 */

const Para = memo(function Para({
  text,
  from,
  cuts,
}: {
  text: string;
  /** 这一段从全文的第几个字开始（只有带刚出现的字的段需要） */
  from: number;
  cuts: readonly Cut[] | null;
}) {
  return <div>{cuts ? freshNodes(text, from, cuts) : text || <br />}</div>;
});

export function FlowText({
  text,
  fromStart,
  onCommit,
  unsettled,
}: {
  text: string;
  /** 挂上时已经有的字也照节奏放（默认直接显示） */
  fromStart?: boolean;
  /** 每次画出新的内容以后（这时 DOM 已经改好、还没上屏） */
  onCommit?: () => void;
  /** 见 flow.ts */
  unsettled?: number;
}) {
  const { view } = useFlow(text, { fromStart, unsettled });
  const shown = text.slice(0, Math.min(view.end, text.length));
  useLayoutEffect(() => {
    onCommit?.();
  }, [shown]);
  const cuts = makeCuts(cpLen(shown), view.fresh);
  const paras = shown.split('\n');
  let at = 0;
  return (
    <>
      {paras.map((p, i) => {
        const from = at;
        const len = cpLen(p);
        at += len + 1;
        const mine = cuts.filter((c) => c.to > from && c.from < from + len);
        return (
          <Para key={i} text={p} from={mine.length ? from : 0} cuts={mine.length ? mine : null} />
        );
      })}
    </>
  );
}
