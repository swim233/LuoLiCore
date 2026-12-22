import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Tag } from '@luoli/ui/controls';
import { NOW } from './anim/cues';
import { useAnim, useTw, useTws } from './anim/engine';
import {
  axisTop,
  clampHour,
  dashFit,
  dayChartGeometry,
  hourAtX,
  maxUpTo,
  monotonePath,
  normalizeHours,
  peakTag,
} from './chart';

/* 全屏「今日概况」里每小时的回复：嵌进去的一块面（库的 .ll-inset），里面是
   - 曲线（不抹平、只画到现在）：横线两道（一半、顶）和纵轴的数，底线（实的画到现在，往后虚的），线下渐隐的面，线，「现在」那一点；
   - 横轴 0、6、12、18、24，标在这个钟点在轴上的位置；
   - 右上角一枚小标签：「最多 N 点 · M」（今天没有回复时没有）；
   - 鼠标移上去：这一小时一道竖线、一个点、一枚小标签「N 点 · M」（只到现在这一小时），右上角那一枚淡下去。
   坐标全由 chart.ts 的 dayChartGeometry 算，这里只管量图的实际大小、把它们按动画的进度摆成 SVG（引擎见 anim/engine.ts）。图跟着容器的实际大小画（1 个单位 = 1 个 CSS 像素）；
   容器是 display: none 时量到 0，什么都不画。样式在 styles/today-full.css。
   渐变的 id 用 useId 生成：同一页上可以同时有几份。
   动画：
   - 入场：形状一开始就是对的，一个裁切框从左往右移，线、面一起露出来（线头到哪，面就到哪）；到了「现在」那一点出现，光圈扩一下，右上角的小标签最后淡入；
   - 入场以前（形变期间）：刻度、横线、底线在；曲线、面、「现在」那一点、小标签没有；
   - 更新：每一点的高度是一个补间（引擎的 Tw，存的是占纵轴的比例），新数据来了各点从当前高度走到新的高度，纵轴的顶变了也是同样的平滑（横线和刻度的位置不动，刻度的数直接换）；
   - 悬停读数入场期间也能用：竖线和点跟着画着的线走，小标签里写真的数。 */
export function DayChart({
  hours: hoursIn,
  now: nowIn,
}: {
  hours: readonly number[];
  now: number;
}) {
  const clock = useAnim();
  const hours = useMemo(() => normalizeHours(hoursIn), [hoursIn]);
  const now = clampHour(nowIn);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [pointed, setHover] = useState<number | null>(null);
  // 鼠标停着不动时过了 0 点：停着的那一小时比「现在」晚，曲线上没有这个点了
  const hover = pointed !== null && pointed <= now ? pointed : null;
  useLayoutEffect(() => {
    const el = box.current!;
    const update = () => {
      const w = el.clientWidth,
        h = el.clientHeight;
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g = useMemo(
    () => (size.w >= 120 && size.h >= 100 ? dayChartGeometry(hours, now, size.w, size.h) : null),
    [hours, now, size.w, size.h],
  );
  const tag = peakTag(hours, now);
  const gid = `${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-a`;

  /* 各点的高度（占纵轴的比例）、曲线从左往右画到哪、「现在」那一点、光圈、小标签 */
  const axisMax = axisTop(maxUpTo(hours, now));
  const targets = useMemo(
    () => hours.map((v, i) => (i <= now ? v / axisMax : 0)),
    [hours, now, axisMax],
  );
  const { tl } = clock;
  const grow = useTws(clock, targets, () => NOW, tl.upd.chart);
  const draw = useTw(clock, 1, tl.draw, tl.upd.chart);
  const dot = useTw(clock, 1, tl.dot, tl.upd.chart);
  const burst = useTw(clock, 1, tl.burst, tl.upd.chart);
  const tagsTw = useTw(clock, 1, tl.tags, tl.upd.chart);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!g) return;
    setHover(hourAtX(g, e.clientX - e.currentTarget.getBoundingClientRect().left, now));
  };
  const total = hours.reduce((a, b) => a + b, 0);

  let body = null;
  if (g) {
    const span = g.base - g.top;
    const pts = g.pts.map((p, i) => ({ x: p.x, y: g.base - grow.vs[i] * span }));
    const line = clock.started && g.hasLine ? monotonePath(pts) : '';
    const nowPt = pts[now];
    const area = line
      ? `${line}L${nowPt.x.toFixed(1)} ${g.base}L${pts[0].x.toFixed(1)} ${g.base}Z`
      : '';
    /* 画到哪：1 是全画出来（不裁） */
    const r = draw.tw.pre ? 0 : draw.v;
    const first = pts[0].x;
    const clipW = first - 2 + (nowPt.x - first + 4) * r;
    /* 「现在」那一点：入场以前没有；入场开始以后跟着画着的线走，淡入 */
    const dotOp = dot.tw.pre ? 0 : dot.v;
    const dotY = nowPt.y;
    const b = !burst.tw.pre ? burst.v : 0;
    const hp = hover !== null ? g.pts[hover] : null;
    const hy = hover !== null ? pts[hover].y : 0;
    body = (
      <svg width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--ll-lit-hue)" stopOpacity={0.3} />
            <stop offset="1" stopColor="var(--ll-lit-hue)" stopOpacity={0} />
          </linearGradient>
          <clipPath id={`${gid}-c`}>
            <rect x={0} y={-12} width={Math.max(0, clipW)} height={g.height + 24} />
          </clipPath>
        </defs>
        {g.grid.map((l) => (
          <g key={l.v}>
            <line
              className="tf-grid"
              x1={g.left}
              x2={g.right}
              y1={l.y}
              y2={l.y}
              strokeDasharray={dashFit(g.right - g.left, 3, 5)}
            />
            <text className="tf-label" x={g.left - 10} y={l.y + 4} textAnchor="end">
              {l.v}
            </text>
          </g>
        ))}
        <text className="tf-label" x={g.left - 10} y={g.base + 4} textAnchor="end">
          0
        </text>
        <line
          className="tf-base"
          x1={g.baseSolid.from}
          x2={g.baseSolid.to}
          y1={g.base}
          y2={g.base}
        />
        {g.baseFuture.to > g.baseFuture.from && (
          <line
            className="tf-base"
            x1={g.baseFuture.from}
            x2={g.baseFuture.to}
            y1={g.base}
            y2={g.base}
            strokeDasharray={dashFit(g.baseFuture.to - g.baseFuture.from, 2, 5)}
          />
        )}
        {line && (
          <g clipPath={r < 1 ? `url(#${gid}-c)` : undefined}>
            <path d={area} fill={`url(#${gid})`} />
            <path className="tf-line" d={line} />
          </g>
        )}
        {b > 0 && b < 1 && (
          <circle
            className="ta-ring"
            cx={g.now.x}
            cy={dotY}
            r={5 + 11 * b}
            style={{ opacity: 0.55 * (1 - b) }}
          />
        )}
        <circle
          className="tf-halo"
          cx={g.now.x}
          cy={dotY}
          r={7}
          style={{ opacity: 0.25 * dotOp }}
        />
        <circle cx={g.now.x} cy={dotY} r={4.5} fill="#fff" style={{ opacity: dotOp }} />
        {g.ticks.map((t) => (
          <text key={t.hour} className="tf-label" x={t.x} y={g.height - 6} textAnchor="middle">
            {t.hour}
          </text>
        ))}
        {hp && (
          <>
            <line className="tf-guide" x1={hp.x} x2={hp.x} y1={g.top - 8} y2={g.base} />
            <circle className="tf-dot" cx={hp.x} cy={hy} r={4} />
          </>
        )}
      </svg>
    );
  }
  const hp = g && hover !== null ? g.pts[hover] : null;
  const tagOp = tagsTw.tw.pre ? 0 : tagsTw.v;

  return (
    <div className="ll-inset tf-chart-well">
      <div className="tf-read" data-dim={hover !== null ? '' : undefined}>
        {tag && (
          <Tag hue="var(--ll-lit-hue)" style={{ opacity: tagOp }}>
            {tag}
          </Tag>
        )}
      </div>
      <div
        className="tf-chart"
        ref={box}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`每小时的回复：今天共 ${total} 次，现在 ${now} 点`}
      >
        {body}
        {hp && hover !== null && (
          <Tag className="tf-tip" hue="var(--ll-lit-hue)" style={{ left: hp.x, top: 0 }}>
            {`${hover} 点 · ${hours[hover]}`}
          </Tag>
        )}
      </div>
    </div>
  );
}
