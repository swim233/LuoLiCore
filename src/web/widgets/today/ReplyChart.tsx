import { useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent, ReactNode } from 'react';
import { SLOW } from '../../lib/debug';
import { NOW } from './anim/cues';
import { useAnim, useTws } from './anim/engine';
import { axisTop, maxUpTo, roundTopPath } from './chart';
import { Axes, ChartTip, HourLabels, useBoxSize } from './chart-parts';
import {
  FULL_PER,
  GLOW_COLOR,
  NOW_LOOK,
  TICK_SHAPE,
  ZERO_LEVEL,
  fullNowWidth,
  fullWidth,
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
import type { Surface } from './ticks';

/* 「各时段的回复」（桌面卡片和全屏是同一个组件）：细竖条，一根是一个时段真的回复数，只画到「现在」那一根。
   - 全屏固定 20 分钟一根；卡片每小时几根按图的宽度定（ticks.ts 的 ticksPerHour），窗口大小变了、根数换了，直接换，不走动画；
   - 高度、亮度都按回复数：数越大越高、越亮；数是 0 的画一点点出头、最暗；还没到的时段不画；「现在」那一根白色、宽一些，落在现在的分钟上；
   - 鼠标移上去：这一根那一格有一层淡的底，这一根最亮，顶上一枚小标签「14:20–14:40 · 3」，只到「现在」那一根；
   - 卡片里鼠标移进卡片（或键盘焦点进卡片）：过去的竖条一根接一根长高，纵轴的横线和数跟着挪（样式在 styles/today-anim.css，数在 ticks.ts 的 liftFactor、WAVE_*）；
   - 入场、更新：每一根的高度、亮度、「现在」那一根的白是补间（引擎见 anim/engine.ts），入场时从底线长起来、从左到右一根接一根；新数据来了从当前值走到新值，纵轴的顶变了各根一起平滑地缩放；
     点切换换过来的（enter）按更快的一套长。入场以前（形变期间）没有竖条，刻度、横线、底线在；悬停读数入场期间也能用，小标签里写真的数。
   图跟着容器的实际大小画（1 个单位 = 1 个 CSS 像素）。样式在 styles/today-chart.css。 */
interface Props {
  surface: Surface;
  /** 服务给的每 5 分钟的回复数（288 项） */
  slots: readonly number[];
  /** 现在的钟面时间（按核心服务的时区） */
  hour: number;
  minute: number;
  /** 点切换换过来的 */
  enter: boolean;
}

export function ReplyChart(props: Props) {
  const box = useRef<HTMLDivElement>(null);
  const size = useBoxSize(box);
  return (
    <div className={props.surface === 'card' ? 'tc-chart' : 'tf-chart'} ref={box}>
      {size.w >= 120 && size.h >= 90 && <Plot {...props} width={size.w} height={size.h} />}
    </div>
  );
}

function Plot({
  surface,
  slots,
  hour,
  minute,
  enter,
  width,
  height,
}: Props & { width: number; height: number }) {
  const clock = useAnim();
  const [hover, setHover] = useState<number | null>(null);
  const card = surface === 'card';
  const per = card ? ticksPerHour(width) : FULL_PER;
  const m = 24 * per;
  const values = useMemo(() => mergeSlots(slots, per), [slots, per]);
  const nowIdx = nowTick(hour, minute, per);
  const max = maxUpTo(values, nowIdx);
  const axisMax = axisTop(max);
  const g = useMemo(
    () => tickGeometry(values, nowIdx, per, width, height, surface),
    [values, nowIdx, per, width, height, surface],
  );

  /* 每一根的高度（占纵轴的比例）、亮度档、「现在」的白：都是补间，同一个次序走（从左到右各错开）。
     根数换了（per 变）直接到位。亮度档同时当「出现了多少」用：数是 0 的那一根只有出头的高，随它出现 */
  const { tl } = clock;
  const [swapped] = useState(enter);
  const cueOf = (j: number) => (swapped ? tl.swap(j, m) : tl.tick(j, m));
  const grow = useTws(
    clock,
    useMemo(
      () => Array.from({ length: m }, (_, j) => (j <= nowIdx ? values[j] / axisMax : 0)),
      [values, m, nowIdx, axisMax],
    ),
    cueOf,
    tl.upd.chart,
    per,
    swapped,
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
    swapped,
  );
  const nowW = useTws(
    clock,
    useMemo(() => Array.from({ length: m }, (_, j) => (j === nowIdx ? 1 : 0)), [m, nowIdx]),
    /* 换过来的这张图里「现在」一长出来就是白的 */
    (j) => (j === nowIdx && !swapped ? tl.dot : NOW),
    tl.upd.chart,
    per,
  );

  /* 悬停长高时各根竖条、横线、数共用的倍数（ticks.ts 的 liftFactor）：会长高的是有回复的那几根（含「现在」） */
  const lift = useMemo(() => {
    if (!card) return 1;
    const span = g.base - g.top;
    let hMax = 0;
    for (let j = 0; j <= nowIdx; j++)
      if (values[j] > 0) hMax = Math.max(hMax, tickHeight(values[j], axisMax, span));
    return liftFactor(hMax, g.base, g.top);
  }, [card, g, values, nowIdx, axisMax]);

  const hv = hover !== null ? Math.min(hover, nowIdx) : null;
  const total = values.reduce((a, b) => a + b, 0);
  const onMove = (e: PointerEvent<HTMLDivElement>) =>
    setHover(tickAtX(g, e.clientX - e.currentTarget.getBoundingClientRect().left));

  const d = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const ticks: ReactNode[] = [];
  {
    const span = g.base - g.top;
    const w1 = card ? thinWidth(g.cell, d) : fullWidth(g.cell, d);
    const w2 = card ? nowWidth(g.cell, d) : fullNowWidth(g.cell, d);
    for (let j = 0; j <= nowIdx; j++) {
      const v = values[j];
      const pres = Math.min(1, lv.vs[j] / ZERO_LEVEL);
      const h = tickHeightAt(v, axisMax, span, grow.vs[j], pres);
      if (h < 0.05) continue;
      const dn = nowW.vs[j];
      const w = w1 + (w2 - w1) * dn;
      const x = snapPos(g.left + g.cell * (j + 0.5) - w / 2, d);
      const path = roundTopPath(x, g.base, w, h, TICK_SHAPE[surface].radius);
      let look = j === hv ? lookOf(1) : lookOf(lv.vs[j]);
      if (dn > 0.002) look = mixLook(look, NOW_LOOK, dn);
      ticks.push(
        <path
          key={j}
          className="tc-bar"
          d={path}
          data-now={j === nowIdx ? '' : undefined}
          data-hover={j === hv ? '' : undefined}
          data-up={card && v > 0 ? '' : undefined}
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
      className="tk-plot"
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={`各时段的回复：今天共 ${total} 次，现在 ${hour} 点`}
    >
      <svg
        width={g.width}
        height={g.height}
        viewBox={`0 0 ${g.width} ${g.height}`}
        style={{ '--tk-slow': SLOW, '--tk-k': lift.toFixed(4) } as CSSProperties}
      >
        <Axes g={g} gap={TICK_SHAPE[surface].labelGap} lift={card} />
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
        <HourLabels ticks={g.ticks} y={g.height - 6} />
      </svg>
      {hv !== null && (
        <ChartTip
          x={g.left + g.cell * (hv + 0.5)}
          width={g.width}
          hue="var(--ll-lit-hue)"
          text={tickReadout(hv, per, values[hv])}
        />
      )}
    </div>
  );
}
