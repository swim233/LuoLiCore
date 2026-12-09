import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { Tag } from '@luoli/ui/controls';
import {
  clampHour,
  dashFit,
  dayChartGeometry,
  hourAtX,
  normalizeHours,
  readoutTags,
} from './chart';

/* 全屏「今日概况」里每小时的回复：嵌进去的一块面（库的 .ll-inset），里面是
   - 曲线（抹平、只画到现在）：横线两道（一半、顶）和纵轴的数，底线（实的画到现在，往后虚的），线下渐隐的面，线，「现在」那一点；
   - 横轴 0、6、12、18、24，标在这个钟点在轴上的位置；
   - 右上角两枚小标签：「现在 N 点 · M」「最多 N 点 · M」（同一小时只出「现在」，今天没有回复时没有）；
   - 鼠标移上去：这一小时一道竖线、一个点、一枚小标签「N 点 · M」（只到现在这一小时），右上角的两枚淡下去。
   坐标全由 chart.ts 的 dayChartGeometry 算，这里只管量图的实际大小、把它们摆成 SVG。图跟着容器的实际大小画（1 个单位 = 1 个 CSS 像素）；
   容器是 display: none 时量到 0，什么都不画。样式在 styles/today-full.css。
   渐变的 id 用 useId 生成：形变的副本里 id 会被摘掉，引用仍然指向页面上真身的那一份，副本是静态的，不受影响。 */
export function DayChart({
  hours: hoursIn,
  now: nowIn,
}: {
  hours: readonly number[];
  now: number;
}) {
  const hours = useMemo(() => normalizeHours(hoursIn), [hoursIn]);
  const now = clampHour(nowIn);
  const box = useRef<HTMLDivElement>(null);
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
  const g = useMemo(
    () => (size.w >= 120 && size.h >= 100 ? dayChartGeometry(hours, now, size.w, size.h) : null),
    [hours, now, size.w, size.h],
  );
  const tags = readoutTags(hours, now);
  const gid = `${useId().replace(/[^a-zA-Z0-9_-]/g, '')}-a`;

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!g) return;
    setHover(hourAtX(g, e.clientX - e.currentTarget.getBoundingClientRect().left, now));
  };
  const hp = g && hover !== null ? g.pts[hover] : null;
  const total = hours.reduce((a, b) => a + b, 0);

  return (
    <div className="ll-inset tf-chart-well">
      <div className="tf-read" data-dim={hover !== null ? '' : undefined}>
        {tags.map((t) => (
          <Tag key={t.kind} hue="var(--ll-lit-hue)">
            {t.text}
          </Tag>
        ))}
      </div>
      <div
        className="tf-chart"
        ref={box}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`每小时的回复：今天共 ${total} 次，现在 ${now} 点`}
      >
        {g && (
          <svg width={g.width} height={g.height} viewBox={`0 0 ${g.width} ${g.height}`}>
            <defs>
              <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--ll-lit-hue)" stopOpacity={0.3} />
                <stop offset="1" stopColor="var(--ll-lit-hue)" stopOpacity={0} />
              </linearGradient>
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
            {g.hasLine && (
              <>
                <path d={g.area} fill={`url(#${gid})`} />
                <path className="tf-line" d={g.line} />
              </>
            )}
            <circle className="tf-halo" cx={g.now.x} cy={g.now.y} r={7} />
            <circle cx={g.now.x} cy={g.now.y} r={4.5} fill="#fff" />
            {g.ticks.map((t) => (
              <text key={t.hour} className="tf-label" x={t.x} y={g.height - 6} textAnchor="middle">
                {t.hour}
              </text>
            ))}
            {hp && (
              <>
                <line className="tf-guide" x1={hp.x} x2={hp.x} y1={g.top - 8} y2={g.base} />
                <circle className="tf-dot" cx={hp.x} cy={hp.y} r={4} />
              </>
            )}
          </svg>
        )}
        {hp && hover !== null && (
          <Tag className="tf-tip" hue="var(--ll-lit-hue)" style={{ left: hp.x, top: 0 }}>
            {`${hover} 点 · ${hours[hover]}`}
          </Tag>
        )}
      </div>
    </div>
  );
}
