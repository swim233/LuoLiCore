import { useLayoutEffect, useReducer, useRef } from 'react';
import type { ReactNode } from 'react';
import { SOFT, softSteps } from '@luoli/ui/easing';
import { motionOn } from '@luoli/ui/motion';
import { foldSlots } from './fold-rules';
import type { FoldSlot } from './fold-rules';

export interface FoldItem {
  key: string;
  /** 这一行现在是什么样子（平常的、修改中、已删除）。换了就从原来的高平滑地变过去 */
  look?: string;
  node: ReactNode;
}

/** 一串行：多出来的从零长开，没了的收起来再拿走，换样子的从原来的高变过去。第一次画出来的不动 */
export function FoldRows({ items, label }: { items: readonly FoldItem[]; label: string }) {
  const slots = useRef<FoldSlot<FoldItem>[]>([]);
  const first = useRef(true);
  const [, again] = useReducer((n: number) => n + 1, 0);
  slots.current = foldSlots(
    slots.current,
    items.map((item) => ({ key: item.key, item })),
  );
  useLayoutEffect(() => {
    first.current = false;
  }, []);
  return (
    <div role="list" aria-label={label}>
      {slots.current.map((s) => (
        <FoldRow
          key={s.key}
          look={s.item.look ?? ''}
          out={s.out}
          still={first.current}
          onGone={() => {
            slots.current = slots.current.filter((x) => x.key !== s.key || !x.out);
            again();
          }}
        >
          {s.item.node}
        </FoldRow>
      ))}
    </div>
  );
}

function FoldRow({
  look,
  out,
  still,
  onGone,
  children,
}: {
  look: string;
  out: boolean;
  /** 第一次就在的 */
  still: boolean;
  onGone: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(still ? { look, out } : null);
  /* 换之前的高：观察者在绘制前报，提交时读到的还是上一次的 */
  const tall = useRef(0);
  const run = useRef<Animation | null>(null);
  const gone = useRef(onGone);
  gone.current = onGone;
  useLayoutEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      tall.current = el.getBoundingClientRect().height;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = box.current!;
    const prev = was.current;
    was.current = { look, out };
    if (prev && prev.look === look && prev.out === out) return;
    const from = prev ? tall.current : 0;
    run.current?.cancel();
    const to = out ? 0 : el.getBoundingClientRect().height;
    if (!motionOn() || from === to) {
      if (out) gone.current();
      return;
    }
    const a = el.animate(
      [
        { height: `${from}px`, opacity: prev ? 1 : 0 },
        { height: `${to}px`, opacity: out ? 0 : 1 },
      ],
      { duration: SOFT.ms, easing: softSteps(to - from), fill: out ? 'forwards' : 'none' },
    );
    run.current = a;
    el.dataset.run = '';
    a.onfinish = () => {
      delete el.dataset.run;
      if (out) gone.current();
    };
  }, [look, out]);
  return (
    <div className="rl-fold" ref={box} inert={out} data-out={out ? '' : undefined}>
      {children}
    </div>
  );
}
