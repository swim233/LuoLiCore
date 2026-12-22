import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { Tag } from '@luoli/ui/controls';
import { dashFit } from './chart';
import type { HourTick } from './chart';

/* 今日概况两张图（ReplyChart.tsx、TokenChart.tsx）共用的零件：量图的大小、纵轴和时间轴、悬停的小标签、图例。样式在 styles/today-chart.css。 */

/** 容器的实际大小（CSS 像素）。容器藏起来量到 0 时留着上一次的 */
export function useBoxSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const update = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (w > 0 && h > 0) setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

interface Frame {
  left: number;
  right: number;
  base: number;
  grid: ReadonlyArray<{ v: number; y: number }>;
  baseSolid: { from: number; to: number };
  baseFuture: { from: number; to: number };
}
/** 横着的两道虚线和纵轴的数、0、底线（实的画到「现在」，往后是虚线）。lift：卡片里悬停时横线和数跟着竖条往上挪（styles/today-anim.css） */
export function Axes({
  g,
  gap,
  fmt = String,
  lift,
}: {
  g: Frame;
  gap: number;
  fmt?: (v: number) => string;
  lift?: boolean;
}) {
  return (
    <>
      {g.grid.map((l) => (
        <g
          key={l.y}
          data-lift={lift ? '' : undefined}
          style={lift ? ({ '--tk-dy': `${(l.y - g.base).toFixed(2)}px` } as CSSProperties) : {}}
        >
          <line
            className="tf-grid"
            x1={g.left}
            x2={g.right}
            y1={l.y}
            y2={l.y}
            strokeDasharray={dashFit(g.right - g.left, 3, 5)}
          />
          <text className="tf-label" x={g.left - gap} y={l.y + 4} textAnchor="end">
            {fmt(l.v)}
          </text>
        </g>
      ))}
      <text className="tf-label" x={g.left - gap} y={g.base + 4} textAnchor="end">
        0
      </text>
      <line className="tf-base" x1={g.baseSolid.from} x2={g.baseSolid.to} y1={g.base} y2={g.base} />
      {g.baseFuture.to - g.baseFuture.from > 1 && (
        <line
          className="tf-base"
          x1={g.baseFuture.from}
          x2={g.baseFuture.to}
          y1={g.base}
          y2={g.base}
          strokeDasharray={dashFit(g.baseFuture.to - g.baseFuture.from, 2, 5)}
        />
      )}
    </>
  );
}

export function HourLabels({ ticks, y }: { ticks: readonly HourTick[]; y: number }) {
  return ticks.map((t) => (
    <text key={t.hour} className="tf-label" x={t.x} y={y} textAnchor={t.anchor}>
      {t.label}
    </text>
  ));
}

/** 悬停一格时图顶上的小标签：居中在 x，靠两头时往里挪、不伸出图外。给了 short、而整句比图还宽时换成短的 */
export function ChartTip({
  x,
  width,
  hue,
  text,
  short,
}: {
  x: number;
  width: number;
  hue: string;
  text: string;
  short?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const key = `${width}|${text}`;
  const [tooWide, setTooWide] = useState('');
  const useShort = short !== undefined && tooWide === key;
  useLayoutEffect(() => {
    const el = ref.current!;
    if (short !== undefined && !useShort && el.offsetWidth > width) {
      setTooWide(key);
      return;
    }
    el.style.left = Math.max(0, Math.min(width - el.offsetWidth, x - el.offsetWidth / 2)) + 'px';
  });
  return (
    <span className="tk-tip" ref={ref}>
      <Tag hue={hue}>{useShort ? short : text}</Tag>
    </span>
  );
}

const KEYS = [
  ['hit', '命中缓存'],
  ['miss', '未命中'],
  ['out', '输出'],
] as const;
export function TokenKeys({ children }: { children?: ReactNode }) {
  return (
    <span className="tk-keys">
      {KEYS.map(([k, label]) => (
        <span className="tk-key" key={k}>
          <svg width="8" height="8" aria-hidden="true">
            <rect width="8" height="8" rx="2.5" data-k={k} />
          </svg>
          {label}
        </span>
      ))}
      {children}
    </span>
  );
}
