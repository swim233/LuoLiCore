import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { motionOn } from '@luoli/ui/motion';
import { Tooltip } from '@luoli/ui/overlay';
import { nf } from '@luoli/ui/util';
import { NUM_MS, easeOut, onSettle } from './motion';

/* 数字：值变了从正写着的数滚到新的数，滚动时颜色不变。
   写法（fmt）把数拆成「数字、单位、数字、单位」，数字和单位各占一个 span：字号不同，展开、收起时各自飞（data-fly）。
   几个 span 一直是同一批，字由这里直接改，React 不管。所有的数共用一个逐帧的循环，卡片和整页里同一个数每一帧写的都一样。 */

export type Fmt = (v: number) => readonly string[];
/** null 是没有这个数（没有回复时的耗时），写「—」；undefined 是还没取到，空着 */
export type Value = number | null | undefined;

const rolling = new Set<Roll>();
let raf = 0;
function frame(now: number) {
  for (const r of rolling) r.step(easeOut((now - r.t0) / NUM_MS));
  raf = rolling.size ? requestAnimationFrame(frame) : 0;
}
onSettle(() => {
  for (const r of rolling) r.step(1);
});

class Roll {
  t0 = 0;
  private cur = 0;
  private from = 0;
  private to: Value;
  private fmt: Fmt = (v) => [String(v)];
  constructor(
    private spans: readonly Element[],
    from?: number,
  ) {
    this.to = from;
    this.cur = from ?? 0;
  }

  /** 从没有数到有数，从 0 数上来；jump 是直接写上 */
  set(value: Value, fmt: Fmt, jump: boolean) {
    this.fmt = fmt;
    if (value !== this.to) {
      if (typeof this.to !== 'number') this.cur = 0;
      this.to = value;
      this.stop();
      if (typeof value !== 'number' || jump || !motionOn()) this.cur = value ?? 0;
      else {
        this.from = this.cur;
        this.t0 = performance.now();
        rolling.add(this);
        raf ||= requestAnimationFrame(frame);
      }
    }
    this.write();
  }
  step(k: number) {
    if (typeof this.to !== 'number') return this.stop();
    this.cur = k < 1 ? this.from + (this.to - this.from) * k : this.to;
    if (k >= 1) this.stop();
    this.write();
  }
  stop() {
    rolling.delete(this);
  }
  private write() {
    const { to } = this;
    const text = to === undefined ? [] : to === null ? ['—'] : this.fmt(this.cur);
    this.spans.forEach((e, i) => {
      const t = text[i] ?? '';
      if (e.textContent !== t) e.textContent = t;
    });
  }
}

export function Num({
  value,
  fmt,
  slots = 1,
  from,
  fly,
}: {
  value: Value;
  fmt: Fmt;
  /** 最多拆成几段 */
  slots?: number;
  /** 挂上时从几滚过来，不写是直接写上 */
  from?: number;
  /** 展开、收起时飞的名字，几段各加上序号 */
  fly?: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const roll = useRef<Roll>(null);
  useLayoutEffect(() => {
    const first = !roll.current;
    roll.current ??= new Roll([...box.current!.children], from);
    roll.current.set(value, fmt, first && from === undefined);
  });
  useEffect(() => () => roll.current?.stop(), []);
  return (
    <span className="stats-num" ref={box}>
      {Array.from({ length: slots }, (_, i) => (
        <span
          key={i}
          className={i % 2 ? 'stats-unit' : 'stats-digits'}
          data-fly={fly && `${fly}-${i}`}
        />
      ))}
    </span>
  );
}

/** 缩写的数：完整的在提示气泡里，读屏念的也是完整的（气泡读屏念不到） */
export function Whole({
  value,
  side,
  children,
}: {
  /** 还没取到时没有，气泡和读屏的都不出 */
  value: number | undefined;
  side: 'top' | 'right' | 'left';
  children: ReactNode;
}) {
  const full = value === undefined ? '' : nf(value);
  return (
    <>
      <Tooltip content={full} disabled={!full} side={side}>
        <span aria-hidden="true">{children}</span>
      </Tooltip>
      <span className="sr-only">{full}</span>
    </>
  );
}
