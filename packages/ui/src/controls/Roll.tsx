import { useEffect, useRef, useState } from 'react';
import type { HTMLAttributes } from 'react';
import { motionOn } from '../motion';
import { nf } from '../util';
import { cx } from './cx';
import { createRoll } from './roll-anim';
import type { RollDriver } from './roll-anim';

export interface RollProps extends Omit<HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** 要显示的数 */
  value: number;
  /** 把数写成文字（默认是千分位）。可以每次渲染都传一个新函数（`fmt={(v) => v.toFixed(1) + '%'}`）：判断格式变没变看写出来的字，不看函数是不是同一个 */
  fmt?: (n: number) => string;
}

/* 滚动数字：值变了就从旧值滚到新值（0.9 秒，曲线 EASE_OUT，用 requestAnimationFrame 走，不用 Motion），
   滚动期间根上有 data-rolling（颜色变白），结束半秒后还原；中途值又变了从当前数接着滚；
   动画关掉时直接到新值；值赶在第一帧之前又变回显示着的数时不滚、只去掉 data-rolling（rollTo）；卸载时停掉。首次挂上直接显示，不滚：第一帧的字就是真值（fmt(value)），
   想让数字从 0 滚上来的，先给 0、之后再给真值。
   只有 fmt 换了、值没变：马上按新的格式把显示着的数重写一遍，不滚、没有 data-rolling；正在滚的时候换了，显示的数马上改成新格式、接着滚。
   里面的文字由这里直接改（node.textContent），React 不管：渲染出来的子节点只用第一次渲染时 fmt(value) 写成的字，之后固定不变，
   所以 React 重渲染时不会碰这个文本节点，不会把显示着的数盖掉。
   滚动、换格式的规矩都在 roll-anim.ts 的 createRoll 里（纯逻辑，有测试）；这里只是每次渲染把 value、fmt 交给它。样式见 controls/roll.css */
export function Roll({ value, fmt = nf, className, ...rest }: RollProps) {
  const el = useRef<HTMLSpanElement>(null);
  const roll = useRef<RollDriver>(null);
  const [first] = useState(() => fmt(value));
  useEffect(() => {
    const node = el.current!;
    if (!roll.current) {
      roll.current = createRoll(node);
      roll.current.setFormat(fmt);
      roll.current.show(value);
      return;
    }
    roll.current.setFormat(fmt);
    return roll.current.to(value, motionOn());
  }, [value]);
  /* 每次渲染都跑（在上面那个之后）：记下这一次的 fmt，把显示着的数按它写一遍，写出来的字没变就什么都不写 */
  useEffect(() => {
    roll.current?.setFormat(fmt);
    roll.current?.reformat();
  });
  return (
    <span className={cx('ll-roll', className)} ref={el} {...rest}>
      {first}
    </span>
  );
}
