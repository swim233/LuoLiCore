import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import { nf } from '@luoli/ui/util';
import type { Cue } from './cues';
import { useAnim, useTw } from './engine';

/* 数字：入场时从 0 数上去，之后新数据来了从当前数滚到新数（引擎见 engine.ts，时间见 cues.ts）。
   - 入场以前（形变期间）空着，什么也不写；
   - 占的地方不变：写一份最终的字（看不见，只用来撑宽），数字叠在它上面，靠左（默认）或靠右（align="end"，右对齐的数字），
     所以数字位数变了、空着的时候旁边的东西都不动；
   - render 把写出来的字换成元素（比如把单位包起来另给样式），两份字用同一个；
   - 数的过程中和数完半秒内字是白的（库的 .ll-roll 的 data-rolling）。 */
const HOLD = 500;

export function AnimNum({
  value,
  fmt = nf,
  cue,
  align,
  render = (text) => text,
  jump,
}: {
  value: number;
  fmt?: (n: number) => string;
  cue: Cue;
  align?: 'end';
  render?: (text: string) => ReactNode;
  /** 挂上时直接写最终的数 */
  jump?: boolean;
}) {
  const clock = useAnim();
  const count = useTw(clock, value, cue, clock.tl.upd.num, false, jump);
  useLayoutEffect(() => {
    clock.keepUntil(count.tw.end() + HOLD);
  });
  const pre = count.tw.pre;
  const text = pre ? '' : fmt(count.v);
  const rolling =
    !pre &&
    count.tw.from !== count.tw.to &&
    count.now >= count.tw.start &&
    count.now < count.tw.end() + HOLD;
  return (
    <span className="ll-roll ta-num" data-align={align} data-rolling={rolling ? '' : undefined}>
      <span className="ta-num-size" aria-hidden="true">
        {render(fmt(value))}
      </span>
      <span className="ta-num-live">{render(text)}</span>
    </span>
  );
}
