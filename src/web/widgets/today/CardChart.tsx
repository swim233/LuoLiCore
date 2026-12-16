import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Tag } from '@luoli/ui/controls';
import {
  axisGutter,
  axisTop,
  clampHour,
  dashFit,
  dayChartGeometry,
  hourAtX,
  hourBars,
  maxUpTo,
  normalizeHours,
} from './chart';
import type { DayPad } from './chart';

/* 桌面卡片里每小时的回复：24 根柱子，每小时一根（真的每小时的数、不抹平），只画到现在这一小时；纵轴标一半和顶、横轴标 0、6、12、18、24（刻度和全屏的曲线图同一套），
   鼠标移上去：这一小时那一格有一层淡的底，那一根亮到最亮，顶上一枚小标签「14 点 · 12」；现在这一根平时就亮一档。全屏的图仍是曲线（DayChart.tsx）。
   按卡片的尺寸调了四周留的空：
   - 左边按纵轴的数字的位数留，最宽的那个数的左边缘落在图的左边（卡片的 20 的线上）；右边留 6（「24」半个字宽 6.1），横轴的「24」居中在钟面 24 点上，右边缘落在 20 的线上；
   - 上面留 24，放悬停的小标签；下面留 22，放钟点。
   图跟着容器的实际大小画（ResizeObserver 量，1 个单位 = 1 个 CSS 像素），容器的大小由用的地方给（flex 或写死的高）；量到的比能画的小时什么都不画。
   样式：刻度、底线用全屏的 .tf-*（today-full.css），容器和柱子在 card-today.css 的 .tc-chart、.tc-bar。 */
const GRID_TOP = 24;
const GRID_BOTTOM = 22;
const GRID_RIGHT = 6;

export function CardChart({
  hours: hoursIn,
  now: nowIn,
}: {
  hours: readonly number[];
  now: number;
}) {
  const hours = useMemo(() => normalizeHours(hoursIn), [hoursIn]);
  const now = clampHour(nowIn);
  const box = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<number | null>(null);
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
  const pad = useMemo<DayPad>(
    () => ({
      l: axisGutter(axisTop(maxUpTo(hours, now))),
      r: GRID_RIGHT,
      t: GRID_TOP,
      b: GRID_BOTTOM,
    }),
    [hours, now],
  );
  const g = useMemo(
    () =>
      size.w >= 120 && size.h >= 90 ? dayChartGeometry(hours, now, size.w, size.h, pad) : null,
    [hours, now, size.w, size.h, pad],
  );
  const bars = useMemo(() => (g ? hourBars(g, hours, now) : null), [g, hours, now]);
  /* 悬停的小标签居中在这一小时上，靠近两头时往里挪，不伸出图外 */
  const hoverX = g && bars && hover !== null ? g.left + bars.slot * (hover + 0.5) : null;
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !g || hoverX === null) return;
    el.style.left =
      Math.max(0, Math.min(g.width - el.offsetWidth, hoverX - el.offsetWidth / 2)) + 'px';
  }, [hoverX, g]);
  const total = hours.reduce((a, b) => a + b, 0);

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!g) return;
    setHover(hourAtX(g, e.clientX - e.currentTarget.getBoundingClientRect().left, now));
  };

  return (
    <div
      className="tc-chart"
      ref={box}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={`每小时的回复：今天共 ${total} 次，现在 ${now} 点`}
    >
      {g && bars && (
        <svg width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`}>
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
              <text className="tf-label" x={g.left - 8} y={l.y + 4} textAnchor="end">
                {l.v}
              </text>
            </g>
          ))}
          <text className="tf-label" x={g.left - 8} y={g.base + 4} textAnchor="end">
            0
          </text>
          <line
            className="tf-base"
            x1={bars.baseSolid.from}
            x2={bars.baseSolid.to}
            y1={g.base}
            y2={g.base}
          />
          {bars.baseFuture.to > bars.baseFuture.from && (
            <line
              className="tf-base"
              x1={bars.baseFuture.from}
              x2={bars.baseFuture.to}
              y1={g.base}
              y2={g.base}
              strokeDasharray={dashFit(bars.baseFuture.to - bars.baseFuture.from, 2, 5)}
            />
          )}
          {hover !== null && (
            <rect
              className="tc-slot"
              x={g.left + bars.slot * hover}
              y={g.top}
              width={bars.slot}
              height={g.base - g.top}
            />
          )}
          {bars.bars.map((b) => (
            <path
              key={b.hour}
              className="tc-bar"
              d={b.d}
              data-now={b.hour === now ? '' : undefined}
              data-hover={b.hour === hover ? '' : undefined}
            />
          ))}
          {g.ticks.map((t) => (
            <text key={t.hour} className="tf-label" x={t.x} y={g.height - 6} textAnchor="middle">
              {t.hour}
            </text>
          ))}
        </svg>
      )}
      {hoverX !== null && hover !== null && (
        <span className="tc-tip" ref={tipRef}>
          <Tag hue="var(--ll-lit-hue)">{`${hover} 点 · ${hours[hover]}`}</Tag>
        </span>
      )}
    </div>
  );
}
