import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { motionOn } from '@luoli/ui/motion';
import { swapAnimates, swapEnded, swapFirst, swapPush, swapSettle } from '../model/swap-rules';
import type { Mark, SwapItem } from '../model/swap-rules';

/* 换字：几种写法叠在同一处，换的时候旧的下沉淡掉、新的浮上来（「此刻」的状态大字、会话的未读数换成会话数）。
   规则（什么时候放、一叠字怎么进出）是纯逻辑，在 model/swap-rules.ts；样式在 styles/swap.css。 */

/** 这一次渲染相对上一次渲染，数据是怎么变的（实时的、按现场补发的各推了几次，M 里还可以带别的，如「此刻」的档） */
export interface Fx<M extends Mark = Mark> {
  prev: M;
  cur: M;
}
export function useFx<M extends Mark>(read: () => M): Fx<M> {
  const cur = read();
  const prevRef = useRef(cur);
  const prev = prevRef.current;
  useLayoutEffect(() => {
    prevRef.current = cur;
  });
  return { prev, cur };
}

/* 换字：key 变了（内容换了）就把旧的一项退场、新的一项浮上来；该不该放动画由 swapAnimates 定，不放时直接换成新的。
   退场走完（0.42 秒）以后从叠里拿掉；浮上来的动画走完（0.16 秒延迟加 0.51 秒，这里留到 0.72 秒）以后把进场的类（is-in）去掉 */
const ENTER_MS = 720;
export function useSwap<T>(value: T, key: string, fx: Fx): SwapItem<T>[] {
  const seq = useRef(0);
  const [items, setItems] = useState(() => swapFirst(value, ++seq.current));
  const keyRef = useRef(key);
  useLayoutEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    const animate = swapAnimates(fx.prev, fx.cur, true, motionOn());
    setItems((cur) =>
      animate ? swapPush(cur, value, ++seq.current) : swapFirst(value, ++seq.current),
    );
  }, [key]);
  useEffect(() => {
    if (items.length < 2) return;
    const t = setTimeout(() => setItems(swapSettle), 420);
    return () => clearTimeout(t);
  }, [items]);
  useEffect(() => {
    if (!items.some((it) => it.enter)) return;
    const t = setTimeout(() => setItems(swapEnded), ENTER_MS);
    return () => clearTimeout(t);
  }, [items]);
  return items;
}

/* 一叠字：每一项叠在同一处（网格里的同一格），现在这一项在场，别的在退场（退场的不接鼠标、键盘，读屏也不读） */
export function SwapStack<T>({
  items,
  className,
  render,
}: {
  items: SwapItem<T>[];
  className: string;
  render: (v: T, on: boolean) => ReactNode;
}) {
  return (
    <div className={className}>
      {items.map((it) => (
        <div
          key={it.id}
          className={'sw-i' + (it.on ? ' is-on' : '') + (it.enter ? ' is-in' : '')}
          aria-hidden={it.on ? undefined : true}
          inert={!it.on}
        >
          {render(it.value, it.on)}
        </div>
      ))}
    </div>
  );
}
