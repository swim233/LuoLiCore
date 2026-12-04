import { useEffect, useRef, useState } from 'react';
import { revealStep } from './home';

/* 往气泡里一批批喂字的假流：首页活的演示和「逐字输出」一页共用。
   每 tickMs 毫秒到 speed 个字（revealStep），到齐以后记下光标停到哪一刻（lingerMs）、流算结束，再过 holdMs 换下一组（轮到下一轮）；
   texts 有几组就轮着播，只有一组就反复播同一组。动画关着时不播：固定显示第一组的全文（round、shown 都是 0）；重新打开从第一组播起。
   speed 每一下读最新的（改了接着往下走，不重来）；restartKey 变了从头来（「逐字输出」一页改了速度、文字时用）。
   离开时定时器全部停掉。 */
export interface FeedOptions {
  texts: readonly string[];
  /** 每一下到几个字 */
  speed: number;
  /** 动画开着 */
  motion: boolean;
  tickMs: number;
  lingerMs: number;
  holdMs: number;
  /** 变了从头来 */
  restartKey?: string;
}
export interface Feed {
  /** 播到第几轮（动画关着时是 0）：气泡的 key、流的标识用它 */
  round: number;
  /** 现在这一组的全文 */
  full: string;
  /** 已经到了的部分 */
  text: string;
  /** 流还没结束 */
  streaming: boolean;
  /** 光标停到哪一刻（Date.now() 的毫秒数） */
  linger: number;
  /** 正在逐字（动画开着、流没结束） */
  live: boolean;
}

export function useFeed({
  texts,
  speed,
  motion,
  tickMs,
  lingerMs,
  holdMs,
  restartKey = '',
}: FeedOptions): Feed {
  const [round, setRound] = useState(0);
  const [text, setText] = useState('');
  const [streaming, setStreaming] = useState(true);
  const [linger, setLinger] = useState(0);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  /* 动画关着时固定显示第一组；重新打开从第一组播起 */
  const shown = motion ? round : 0;
  const full = texts[shown % texts.length]!;
  useEffect(() => {
    if (!motion) {
      setRound(0);
      return;
    }
    let at = 0;
    let next: ReturnType<typeof setTimeout>;
    setText('');
    setStreaming(true);
    setLinger(0);
    const id = setInterval(() => {
      at = revealStep(at, full.length, speedRef.current);
      setText(full.slice(0, at));
      if (at >= full.length) {
        clearInterval(id);
        setLinger(Date.now() + lingerMs);
        setStreaming(false);
        next = setTimeout(() => setRound((r) => r + 1), holdMs);
      }
    }, tickMs);
    return () => {
      clearInterval(id);
      clearTimeout(next);
    };
  }, [round, full, motion, restartKey, tickMs, lingerMs, holdMs]);
  return { round: shown, full, text, streaming, linger, live: motion && streaming };
}
