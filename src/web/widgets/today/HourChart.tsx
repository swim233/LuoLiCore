import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chartGeometry, READOUT_FONT } from './chart';

/* 每小时回复数的曲线（光带）。bare：桌面卡片里的样子，只有底线、线、线下面的面和「现在」那一点，没有横线、刻度和读数（小标签由卡片自己用 HTML 画）；
   不写 bare 时多画两道虚的横线、钟点的刻度和两个读数。坐标全由 chart.ts 的纯函数算，这里只管量图的实际大小、把它们摆成 SVG。
   图跟着容器的实际大小画（ResizeObserver 量，1 个单位 = 1 个 CSS 像素），不是拉伸一张定死尺寸的图：字、线宽、点的大小不变形。
   容器是 display: none 时量到 0，什么都不画。
   平时画的：两道虚的横线、底线（画到现在，往后是虚的）、线下面带细点的渐隐面、线（带一圈光，颜色沿线从部件色 25% 渐到部件色再到白）、「现在」那一点（白点加一圈往外散的光，
   光的动画关动画时不放）；钟点的刻度和两个读数（现在这一小时、最多的那一小时）。样式在 styles/card-today.css。
   渐变、蒙版的 id 用 useId 生成：同一页上可以同时有几份（形变的副本里 id 会被摘掉，引用仍然指向页面上真身的那一份，副本是静态的，不受影响）。 */
export function HourChart({
  hours,
  now,
  bare,
}: {
  hours: readonly number[];
  now: number;
  bare?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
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

  /* 读数小标签里字的真实宽度：用画布量（字体取这个容器的），量不到时用 chart.ts 里的估计 */
  const measure = useMemo(() => {
    let ctx: CanvasRenderingContext2D | null = null;
    return (text: string, fontSize: number) => {
      try {
        ctx ??= document.createElement('canvas').getContext('2d');
        const family = box.current ? getComputedStyle(box.current).fontFamily : 'sans-serif';
        if (!ctx) throw new Error('no canvas');
        ctx.font = `600 ${fontSize}px ${family}`;
        return ctx.measureText(text).width;
      } catch {
        return text.length * fontSize * 0.8;
      }
    };
  }, []);

  const g = useMemo(
    () =>
      size.w >= 40 && size.h >= 60
        ? chartGeometry(hours, now, size.w, size.h, measure, bare ? { top: 30, footer: 8 } : {})
        : null,
    [hours, now, size.w, size.h, measure, bare],
  );
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gs = `${uid}-s`,
    ga = `${uid}-a`,
    gp = `${uid}-p`,
    gm = `${uid}-m`;

  return (
    <div className="td-chart" ref={box}>
      {g && (
        <svg
          className="td-svg"
          width={g.width}
          height={g.height}
          viewBox={`0 0 ${g.width} ${g.height}`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient
              id={gs}
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={0}
              x2={Math.max(1, g.now.x)}
              y2={0}
            >
              <stop offset={0} stopColor="var(--ll-lit-hue)" stopOpacity={0.25} />
              <stop offset={0.55} stopColor="var(--ll-lit-hue)" />
              <stop offset={1} stopColor="#fff" />
            </linearGradient>
            <linearGradient
              id={ga}
              gradientUnits="userSpaceOnUse"
              x1={0}
              y1={g.top}
              x2={0}
              y2={g.base}
            >
              <stop offset={0} stopColor="var(--ll-lit-hue)" stopOpacity={0.4} />
              <stop offset={1} stopColor="var(--ll-lit-hue)" stopOpacity={0} />
            </linearGradient>
            <pattern id={gp} width={6} height={6} patternUnits="userSpaceOnUse">
              <rect width={6} height={6} fill="#fff" fillOpacity={0.55} />
              <circle cx={3} cy={3} r={1} fill="#fff" />
            </pattern>
            <mask id={gm}>
              <rect width={g.width} height={g.height} fill={`url(#${gp})`} />
            </mask>
          </defs>
          {!bare &&
            g.grid.map((y) => <path key={y} className="td-grid" d={`M0 ${y}H${g.width}`} />)}
          <path className="td-base" d={`M${g.baseSolid.from} ${g.base}H${g.baseSolid.to}`} />
          {g.baseFuture.to > g.baseFuture.from && (
            <path className="td-fut" d={`M${g.baseFuture.from} ${g.base}H${g.baseFuture.to}`} />
          )}
          {!bare && (
            <g className="td-ticks">
              {g.ticks.map((t) => (
                <text key={t.hour} x={t.x} y={g.base + 20} textAnchor={t.anchor}>
                  {t.label}
                </text>
              ))}
            </g>
          )}
          {g.hasLine && (
            <>
              <path className="td-area" d={g.area} fill={`url(#${ga})`} mask={`url(#${gm})`} />
              <path className="td-ln2" d={g.line} />
              <path className="td-ln" d={g.line} stroke={`url(#${gs})`} />
            </>
          )}
          <circle className="td-halo" cx={g.now.x} cy={g.now.y} r={6} />
          <circle cx={g.now.x} cy={g.now.y} r={4.2} fill="#fff" />
          {!bare &&
            g.readouts.map((r) => (
              <g key={r.kind} className="td-rd">
                <rect x={r.x} y={r.y} width={r.w} height={r.h} rx={r.h / 2} />
                <text x={r.tx} y={r.ty} textAnchor="middle" fontSize={READOUT_FONT}>
                  {r.text}
                </text>
              </g>
            ))}
        </svg>
      )}
    </div>
  );
}
