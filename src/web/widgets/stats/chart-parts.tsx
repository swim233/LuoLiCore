import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { Tag } from '@luoli/ui/controls';
import { labelWidth } from './bins';
import type { AxisLabel, Bins } from './bins';
import { dashFit } from './chart';
import type { HourTick } from './chart';
import { plainText } from './tokens';
import type { TextPart } from './tokens';

/* 数据统计两张图（ReplyChart.tsx、TokenChart.tsx）共用的零件：量图的大小、纵轴和时间轴、悬停的小标签、图例。样式在 styles/stats-chart.css。 */

/** 跨天的图要的东西 */
export interface RangeChart {
  bins: Bins;
  /** 有记录以前空着的地方写的字 */
  since: string;
  /** 读屏用的说法，后面接「共 N 次」一类 */
  label: string;
}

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
/** 跨天的图有记录以前那一段也是虚的 */
const dashed = (x1: number, x2: number, y: number) =>
  x2 - x1 > 1 && (
    <line
      className="tf-base"
      x1={x1}
      x2={x2}
      y1={y}
      y2={y}
      strokeDasharray={dashFit(x2 - x1, 2, 5)}
    />
  );
/** 横着的两道虚线和纵轴的数、0、底线（实的画到「现在」，往后是虚线）。lift：卡片里悬停时横线和数跟着竖条往上挪（styles/stats-anim.css） */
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
      {dashed(g.left, g.baseSolid.from, g.base)}
      {dashed(g.baseFuture.from, g.baseFuture.to, g.base)}
    </>
  );
}

/** 跨天的图：两天之间的竖线 */
export function DaySeps({
  g,
  seps,
}: {
  g: { left: number; cell: number; top: number; base: number };
  seps: readonly number[];
}) {
  return seps.map((j) => (
    <line
      key={j}
      className="tk-sep"
      x1={g.left + g.cell * j}
      x2={g.left + g.cell * j}
      y1={g.top}
      y2={g.base}
    />
  ));
}

/** 跨天的图的时间轴（放哪几个字见 bins.ts 的 axisLabels） */
export function RangeLabels({ labels, y }: { labels: readonly AxisLabel[]; y: number }) {
  return labels.map((l) => (
    <text
      key={l.key}
      className="tf-label"
      data-now={l.now ? '' : undefined}
      x={l.x}
      y={y}
      textAnchor={l.anchor}
    >
      {l.text}
    </text>
  ));
}

/** 有记录以前空着的地方写一句；放不下不写 */
export function Since({
  g,
  first,
  text,
}: {
  g: { left: number; cell: number; top: number; base: number };
  first: number;
  text: string;
}) {
  const room = g.cell * first;
  if (room < labelWidth(text) + 20) return null;
  return (
    <span className="tk-since" style={{ left: g.left + room / 2, top: (g.top + g.base) / 2 }}>
      {text}
    </span>
  );
}

export function HourLabels({ ticks, y }: { ticks: readonly HourTick[]; y: number }) {
  return ticks.map((t) => (
    <text key={t.hour} className="tf-label" x={t.x} y={y} textAnchor={t.anchor}>
      {t.label}
    </text>
  ));
}

/** 分好段的字：有分类的段用那一类写字的颜色（styles/stats-chart.css 的 .tk-parts） */
export function PartsText({ parts }: { parts: readonly TextPart[] }) {
  return (
    <span className="tk-parts">
      {parts.map((p, i) =>
        p.k ? (
          <span key={i} data-k={p.k}>
            {p.text}
          </span>
        ) : (
          p.text
        ),
      )}
    </span>
  );
}

/** 悬停一格时图顶上的小标签：居中在 x，靠两头时往里挪、不伸出图外。texts 是同一件事的几种写法（可以带换行），
    依次试，用第一种不比图宽的；都宽时用最后一种。一种写法是一句话，或分好段的字 */
export function ChartTip({
  x,
  width,
  hue,
  texts,
}: {
  x: number;
  width: number;
  hue: string;
  texts: ReadonlyArray<string | readonly TextPart[]>;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const plain = (t: string | readonly TextPart[]) => (typeof t === 'string' ? t : plainText(t));
  const key = `${width}|${plain(texts[0])}`;
  const [tried, setTried] = useState({ key: '', i: 0 });
  const i = tried.key === key ? tried.i : 0;
  const text = texts[i];
  useLayoutEffect(() => {
    const el = ref.current!;
    if (i < texts.length - 1 && el.offsetWidth > width) {
      setTried({ key, i: i + 1 });
      return;
    }
    el.style.left = Math.max(0, Math.min(width - el.offsetWidth, x - el.offsetWidth / 2)) + 'px';
  });
  return (
    <span className="tk-tip" ref={ref} data-lines={plain(text).includes('\n') ? '' : undefined}>
      <Tag hue={hue}>{typeof text === 'string' ? text : <PartsText parts={text} />}</Tag>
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
