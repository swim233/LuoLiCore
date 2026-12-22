import { useMemo, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent } from 'react';
import { SLOW } from '../../lib/debug';
import { NOW } from './anim/cues';
import { useAnim, useTw, useTws } from './anim/engine';
import { axisLabels } from './bins';
import { roundTopPath } from './chart';
import {
  Axes,
  ChartTip,
  DaySeps,
  HourLabels,
  RangeLabels,
  Since,
  TokenKeys,
  useBoxSize,
} from './chart-parts';
import type { RangeChart } from './chart-parts';
import { abbrCount } from './format';
import type { TokenParts } from './format';
import { TICK_SHAPE, TOKEN_GRID_CLEAR_Y, liftFactor, waveDelay } from './ticks';
import type { Surface } from './ticks';
import { EMPTY_H, threeParts, tokenBar, tokenBarTop, tokenGeometry, tokenReadout } from './tokens';

/* 「每小时的 token」（桌面卡片和全屏是同一个组件）。坐标和高度在 tokens.ts。
   - 卡片里图例在图里左上（悬停的小标签那一条），悬停时让开；全屏的图例在标题行，由外面放；
   - 鼠标移上去：这一小时那一格有一层淡的底，顶上一枚小标签写时段和三项；只到现在这一小时；
   - 卡片里鼠标移进卡片时柱子和横线照回复的图长高（同一个算法），没有 token 的小时不长；
   - 入场：每小时的两根一起从底线长起来、从左到右一小时接一小时，白点在现在这一根长完时淡入；新数据来了从旧值走到新值。 */
interface Props {
  surface: Surface;
  /** 每小时的命中缓存、未命中、输出（24 项） */
  parts: readonly TokenParts[];
  /** 现在是几点（0～23） */
  hour: number;
  /** 点切换换过来的 */
  enter: boolean;
  /** 跨天的范围：parts 是各根的三项，时间轴照它画。没有是今天 */
  range?: RangeChart;
}

export function TokenChart(props: Props) {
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
  parts,
  hour,
  enter,
  range,
  width,
  height,
}: Props & { width: number; height: number }) {
  const clock = useAnim();
  const { tl } = clock;
  const [hover, setHover] = useState<number | null>(null);
  const [swapped] = useState(enter);
  const card = surface === 'card';
  const bins = range?.bins;
  const m = parts.length;
  /* 含现在的那一根（今天就是现在这一小时）、第一根有记录的 */
  const last = bins ? bins.now : hour;
  const first = bins ? bins.first : 0;
  const key = bins ? `${bins.unit}:${m}` : 0;
  const g = useMemo(
    () => tokenGeometry(parts, last, width, height, surface, bins ? { first } : undefined),
    [parts, last, first, bins, width, height, surface],
  );
  const span = g.base - g.top;
  const cueOf = (h: number) => (swapped ? tl.swap(h, m) : tl.tick(h, m));
  const drawn = (h: number) => h >= first && h <= last;

  /* 长出来的程度（走入场的次序）和三项各占纵轴顶的比例（只在数变了时走） */
  const grow = useTws(
    clock,
    useMemo(
      () => Array.from({ length: m }, (_, h) => (h >= first && h <= last ? 1 : 0)),
      [m, first, last],
    ),
    cueOf,
    tl.upd.chart,
    key,
    swapped,
  );
  const fracs = (k: keyof TokenParts) => parts.map((p, h) => (drawn(h) ? p[k] / g.axisMax : 0));
  const hit = useTws(clock, fracs('hit'), () => NOW, tl.upd.chart, key);
  const miss = useTws(clock, fracs('miss'), () => NOW, tl.upd.chart, key);
  const out = useTws(clock, fracs('out'), () => NOW, tl.upd.chart, key);
  const dot = useTw(clock, 1, tl.mark(cueOf(last)), tl.upd.chart, swapped);
  const dotOpacity = dot.tw.pre ? 0 : dot.v;

  const bars = parts
    .slice(0, last + 1)
    .map((_, h) =>
      tokenBar({ hit: hit.vs[h], miss: miss.vs[h], out: out.vs[h] }, span, surface, grow.vs[h]),
    );
  /* 悬停长高的倍数按走完以后的高算 */
  const lift = card
    ? liftFactor(
        Math.max(
          0,
          ...parts.slice(first, last + 1).map((p) => {
            const q = { hit: p.hit / g.axisMax, miss: p.miss / g.axisMax, out: p.out / g.axisMax };
            return tokenBarTop(tokenBar(q, span, surface, 1));
          }),
        ),
        g.base,
        g.top,
        TOKEN_GRID_CLEAR_Y,
      )
    : 1;

  /* 鼠标停着不动时过了 0 点，停着的位置夹在「现在」以内 */
  const hv = hover !== null ? Math.max(first, Math.min(hover, last)) : null;
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const h = Math.floor(
      (e.clientX - e.currentTarget.getBoundingClientRect().left - g.left) / g.cell,
    );
    setHover(Math.max(0, Math.min(last, Number.isFinite(h) ? h : 0)));
  };
  const total = parts.reduce((a, p) => ({ input: a.input + p.hit + p.miss, out: a.out + p.out }), {
    input: 0,
    out: 0,
  });
  const { size } = g;

  return (
    <div
      className="tk-plot"
      data-on={hv !== null ? '' : undefined}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      role="img"
      aria-label={
        range
          ? `${range.label}输入 ${abbrCount(total.input)}、输出 ${abbrCount(total.out)}`
          : `每小时的 token：今天输入 ${abbrCount(total.input)}、输出 ${abbrCount(total.out)}，现在 ${hour} 点`
      }
    >
      <svg
        width={g.width}
        height={g.height}
        viewBox={`0 0 ${g.width} ${g.height}`}
        style={{ '--tk-slow': SLOW, '--tk-k': lift.toFixed(4) } as CSSProperties}
      >
        {hv !== null && (
          <rect
            className="tc-slot tk-slot"
            x={g.left + g.cell * hv}
            y={g.top}
            width={g.cell}
            height={height - TICK_SHAPE[surface].bottom - g.top}
          />
        )}
        {bins && <DaySeps g={g} seps={bins.seps} />}
        <Axes g={g} gap={TICK_SHAPE[surface].labelGap} fmt={abbrCount} lift={card} />
        {bars.map((bar, h) => {
          if (!drawn(h) || grow.vs[h] <= 0.001) return null;
          const x = g.left + g.cell * (h + 0.5) - size.all / 2;
          const p = parts[h];
          const empty = !p.hit && !p.miss && !p.out;
          return (
            <g
              key={h}
              className="tc-bar tk-hour"
              data-h={h}
              data-up={card && !empty ? '' : undefined}
              style={{ '--tk-n': `${waveDelay(h, m).toFixed(1)}ms` } as CSSProperties}
            >
              {empty ? (
                <path
                  className="tk-empty"
                  d={roundTopPath(x, g.base, size.main, EMPTY_H * grow.vs[h], 1)}
                />
              ) : (
                <>
                  {bar.main.map((s) => (
                    <path
                      key={s.kind}
                      data-k={s.kind}
                      d={roundTopPath(x, g.base - s.from, size.main, s.h, s.round ? bar.radius : 0)}
                    />
                  ))}
                  {bar.out && (
                    <path
                      data-k="out"
                      d={roundTopPath(x + size.main + size.gap, g.base, size.out, bar.out.h, 1.5)}
                    />
                  )}
                </>
              )}
            </g>
          );
        })}
        {bins ? (
          <RangeLabels
            labels={axisLabels(bins.marks, g.left, g.cell, g.width, card ? 44 : 60)}
            y={g.height - 6}
          />
        ) : (
          <>
            <circle className="tk-dot" cx={g.dot.x} cy={g.dot.y} r={g.dot.r} opacity={dotOpacity} />
            <HourLabels ticks={g.ticks} y={g.height - 6} />
          </>
        )}
      </svg>
      {range && <Since g={g} first={first} text={range.since} />}
      {card && (
        <div className="tk-in" style={{ left: g.left }}>
          <TokenKeys />
        </div>
      )}
      {hv !== null && (
        <ChartTip
          x={g.left + g.cell * (hv + 0.5)}
          width={g.width}
          hue="var(--stats-miss)"
          text={bins ? `${bins.texts[hv]} · ${threeParts(parts[hv])}` : tokenReadout(hv, parts[hv])}
          short={bins ? threeParts(parts[hv]) : tokenReadout(hv, parts[hv], true)}
        />
      )}
    </div>
  );
}
