import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { Tag } from '@luoli/ui/controls';
import { SLOW } from '../../lib/debug';
import { NOW } from './anim/cues';
import { useAnim, useTws } from './anim/engine';
import { axisTop, dashFit, maxUpTo } from './chart';
import {
  GLOW_COLOR,
  NOW_LOOK,
  ZERO_LEVEL,
  levelOf,
  liftFactor,
  lookOf,
  mergeSlots,
  mixLook,
  nowTick,
  nowWidth,
  snapPos,
  thinWidth,
  tickAtX,
  tickColor,
  tickGeometry,
  tickHeight,
  tickHeightAt,
  tickReadout,
  ticksPerHour,
  waveDelay,
} from './ticks';

/* 桌面卡片里「各时段的回复」：细竖条，一根是一个时段（15、20 或 30 分钟）真的回复数，只画到「现在」那一根。
   - 每小时几根按图的宽度定（ticks.ts 的 ticksPerHour），窗口大小变了、根数换了，直接换，不走动画；
   - 高度、亮度都按回复数：数越大越高、越亮；数是 0 的画一点点出头、最暗；还没到的时段不画；「现在」那一根白色、宽一些，落在现在的分钟上；
   - 纵轴和横轴的刻度同全屏的曲线：横线标一半和顶（顶是各根里最大的数向上取到偶数，至少 2），横轴标 0、6、12、18、24；
   - 鼠标移上去：这一根那一格有一层淡的底，这一根最亮，顶上一枚小标签「14:20–14:40 · 3」（靠两头时往里挪，不伸出图外），只到「现在」那一根；
   - 鼠标移进卡片（或键盘焦点进卡片）：过去的竖条一根接一根长高，纵轴的横线和数跟着挪（样式在 styles/today-anim.css，数在 ticks.ts 的 liftFactor、WAVE_*）；
   - 入场、更新：每一根的高度、亮度、「现在」那一根的白是补间（引擎见 anim/engine.ts），入场时从底线长起来、从左到右一根接一根；新数据来了从当前值走到新值，纵轴的顶变了各根一起平滑地缩放；
     入场以前（形变期间）没有竖条，刻度、横线、底线在；悬停读数入场期间也能用，小标签里写真的数。
   四周留的空：左边按纵轴的数字的位数留，最宽的那个数的左边缘落在图的左边（卡片的 20 的线上）；右边留 6，横轴的「24」居中在钟面 24 点上；
   上面留 24 放悬停的小标签、再留 14 给长高；下面留 22 放钟点。
   图跟着容器的实际大小画（ResizeObserver 量，1 个单位 = 1 个 CSS 像素），容器的大小由用的地方给（flex 或写死的高）；量到的比能画的小时什么都不画。
   样式：刻度、底线用全屏的 .tf-*（today-full.css），容器和竖条在 card-today.css 的 .tc-chart、.tc-bar。 */
const BAR_R = 2;

export function CardChart({
  slots,
  hour,
  minute,
}: {
  /** 服务给的每 5 分钟的回复数（288 项） */
  slots: readonly number[];
  /** 现在的钟面时间（按核心服务的时区） */
  hour: number;
  minute: number;
}) {
  const clock = useAnim();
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

  const per = ticksPerHour(size.w);
  const m = 24 * per;
  const values = useMemo(() => mergeSlots(slots, per), [slots, per]);
  const nowIdx = nowTick(hour, minute, per);
  const max = maxUpTo(values, nowIdx);
  const axisMax = axisTop(max);
  const g = useMemo(
    () =>
      size.w >= 120 && size.h >= 90 ? tickGeometry(values, nowIdx, per, size.w, size.h) : null,
    [values, nowIdx, per, size.w, size.h],
  );

  /* 每一根的高度（占纵轴的比例）、亮度档、「现在」的白：都是补间，同一个次序走（从左到右各错开）。
     根数换了（per 变）直接到位。亮度档同时当「出现了多少」用：数是 0 的那一根只有出头的高，随它出现 */
  const { tl } = clock;
  const cueOf = (j: number) => tl.tick(j, m);
  const grow = useTws(
    clock,
    useMemo(
      () => Array.from({ length: m }, (_, j) => (j <= nowIdx ? values[j] / axisMax : 0)),
      [values, m, nowIdx, axisMax],
    ),
    cueOf,
    tl.upd.chart,
    per,
  );
  const lv = useTws(
    clock,
    useMemo(
      () => Array.from({ length: m }, (_, j) => (j <= nowIdx ? levelOf(values[j], max) : 0)),
      [values, m, nowIdx, max],
    ),
    cueOf,
    tl.upd.chart,
    per,
  );
  const nowW = useTws(
    clock,
    useMemo(() => Array.from({ length: m }, (_, j) => (j === nowIdx ? 1 : 0)), [m, nowIdx]),
    (j) => (j === nowIdx ? tl.dot : NOW),
    tl.upd.chart,
    per,
  );

  /* 悬停长高时各根竖条、横线、数共用的倍数（ticks.ts 的 liftFactor）：会长高的是有回复的那几根（含「现在」） */
  const lift = useMemo(() => {
    if (!g) return 1;
    const span = g.base - g.top;
    let hMax = 0;
    for (let j = 0; j <= nowIdx; j++)
      if (values[j] > 0) hMax = Math.max(hMax, tickHeight(values[j], axisMax, span));
    return liftFactor(hMax, g.base, g.top);
  }, [g, values, nowIdx, axisMax]);

  const hv = hover !== null ? Math.min(hover, nowIdx) : null;
  const hoverX = g && hv !== null ? g.left + g.cell * (hv + 0.5) : null;
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !g || hoverX === null) return;
    el.style.left =
      Math.max(0, Math.min(g.width - el.offsetWidth, hoverX - el.offsetWidth / 2)) + 'px';
  }, [hoverX, g, hv]);
  const total = values.reduce((a, b) => a + b, 0);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!g) return;
    setHover(tickAtX(g, e.clientX - e.currentTarget.getBoundingClientRect().left));
  };

  const d = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const ticks: ReactNode[] = [];
  if (g) {
    const span = g.base - g.top;
    const w1 = thinWidth(g.cell, d);
    const w2 = nowWidth(g.cell, d);
    const f = (n: number) => +n.toFixed(2);
    for (let j = 0; j <= nowIdx; j++) {
      const v = values[j];
      const pres = Math.min(1, lv.vs[j] / ZERO_LEVEL);
      const h = tickHeightAt(v, axisMax, span, grow.vs[j], pres);
      if (h < 0.05) continue;
      const y = g.base - h;
      const dn = nowW.vs[j];
      const w = w1 + (w2 - w1) * dn;
      const x = snapPos(g.left + g.cell * (j + 0.5) - w / 2, d);
      const r = Math.min(BAR_R, w / 2, h);
      const path =
        `M${f(x)} ${f(g.base)}V${f(y + r)}A${r} ${r} 0 0 1 ${f(x + r)} ${f(y)}` +
        `H${f(x + w - r)}A${r} ${r} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(g.base)}Z`;
      let look = j === hv ? lookOf(1) : lookOf(lv.vs[j]);
      if (dn > 0.002) look = mixLook(look, NOW_LOOK, dn);
      ticks.push(
        <path
          key={j}
          className="tc-bar"
          d={path}
          data-now={j === nowIdx ? '' : undefined}
          data-hover={j === hv ? '' : undefined}
          data-up={v > 0 ? '' : undefined}
          style={
            {
              fill: tickColor(look.white),
              fillOpacity: look.alpha,
              filter:
                look.glow > 0.4
                  ? `drop-shadow(0 0 ${look.glow.toFixed(1)}px ${GLOW_COLOR})`
                  : undefined,
              '--tk-n': `${waveDelay(j, m).toFixed(1)}ms`,
            } as CSSProperties
          }
        />,
      );
    }
  }

  return (
    <div
      className="tc-chart"
      ref={box}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={`各时段的回复：今天共 ${total} 次，现在 ${hour} 点`}
    >
      {g && (
        <svg
          width={g.width}
          height={g.height}
          viewBox={`0 0 ${g.width} ${g.height}`}
          style={{ '--tk-slow': SLOW, '--tk-k': lift.toFixed(4) } as CSSProperties}
        >
          {g.grid.map((l) => (
            <g
              key={l.v}
              data-lift=""
              style={{ '--tk-dy': `${(l.y - g.base).toFixed(2)}px` } as CSSProperties}
            >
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
          {hv !== null && (
            <rect
              className="tc-slot"
              x={g.left + g.cell * hv}
              y={g.top}
              width={g.cell}
              height={g.base - g.top}
            />
          )}
          {ticks}
          {g.ticks.map((t) => (
            <text key={t.hour} className="tf-label" x={t.x} y={g.height - 6} textAnchor="middle">
              {t.hour}
            </text>
          ))}
        </svg>
      )}
      {hoverX !== null && hv !== null && (
        <span className="tc-tip" ref={tipRef}>
          <Tag hue="var(--ll-lit-hue)">{tickReadout(hv, per, values[hv])}</Tag>
        </span>
      )}
    </div>
  );
}
