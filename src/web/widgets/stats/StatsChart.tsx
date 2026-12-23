import { useMemo, useRef, useState } from 'react';
import { Seg, Title } from '@luoli/ui/controls';
import { setPrefs, usePrefs } from '../../lib/prefs';
import type { StatsChartKind } from '../../lib/prefs';
import type { TodaySummary } from '../../model/types';
import { CHART_TITLES, binEvery, binUnit, rangeBins, sinceText } from './bins';
import { Backdrop, TokenKeys, useBoxSize } from './chart-parts';
import type { RangeChart } from './chart-parts';
import { splitTokens } from './format';
import { RANGE_HEADS } from './range';
import { ReplyChart, replyFrame } from './ReplyChart';
import type { Surface } from './ticks';
import { TokenChart, tokenFrame } from './TokenChart';
import { tokenHourParts } from './tokens';
import type { TokenParts } from './format';
import type { Stats } from './useStats';

/* 数据统计里图的那一块（卡片和全屏）：标题、「回复 | token」的切换、图。选的是哪张两处共用、记在浏览器里（lib/prefs.ts）。
   标题只跟着看哪张图换，不随范围变。切换图、换范围以后刻度马上换，新的柱子从底线长起来（比入场快），旧的直接没有；
   量大小的容器和背景不重新挂载。
   跨天的范围一根代表多久看图有多宽（bins.ts 的 binUnit），所以在这里量。 */
const ITEMS: readonly (readonly [StatsChartKind, string])[] = [
  ['reply', '回复'],
  ['token', 'token'],
];
/** 图里纵轴数字占的宽、全屏图外面那块面的内边距和边（估计，用来定一根代表多久） */
const AXIS_ALLOW = 30;
const WELL_ALLOW = 30;

export function StatsChart({
  surface,
  t,
  stats,
  hour,
  minute,
}: {
  surface: Surface;
  t: TodaySummary;
  stats: Stats;
  /** 现在的钟面时间（按核心服务的时区） */
  hour: number;
  minute: number;
}) {
  const kind = usePrefs((p) => p.statsChart);
  const { range, span, history, state } = stats;
  const which = `${kind}:${range}`;
  const [initial] = useState(which);
  /* 这一处挂上以后换过图、换过范围没有：换过以后挂上的图按切换的动画走，没换过的按入场走 */
  const swapped = useRef(false);
  if (which !== initial) swapped.current = true;
  const parts = useMemo(() => tokenHourParts(t.tokenHours), [t.tokenHours]);
  const full = surface === 'full';

  const section = useRef<HTMLElement>(null);
  const size = useBoxSize(section);
  const width = size.w - AXIS_ALLOW - (full ? WELL_ALLOW : 0);
  const unit = range === 'today' || size.w === 0 ? null : binUnit(range, span, width);
  const bins = useMemo(
    () => (unit && history ? rangeBins(history, t, span, unit, kind, hour) : null),
    [history, t, span, unit, kind, hour],
  );
  const rangeParts = useMemo(() => bins?.list.map((b) => splitTokens(b.tokens)), [bins]);
  const title = CHART_TITLES[kind];
  const extra = bins && {
    bins,
    since: sinceText(span),
    label: `${title}，${RANGE_HEADS[range]}，${binEvery(bins.unit, kind)}，`,
  };
  return (
    <section ref={section} className={full ? 'tf-block' : 'tc-chart-sec'} aria-label={title}>
      <div className="tk-head" data-surface={surface}>
        <Title level="sec">{title}</Title>
        {kind === 'token' && <TokenKeys />}
        <Seg
          className="tk-seg"
          label="图表"
          value={kind}
          items={ITEMS}
          onPick={(v) => setPrefs({ statsChart: v })}
        />
      </div>
      {full ? <div className="ll-inset tf-chart-well">{chart()}</div> : chart()}
    </section>
  );

  function chart() {
    /* 过去的数还没到：图的地方空着 */
    const ready = range === 'today' || (state === 'ready' && !!extra);
    return (
      <Figure
        surface={surface}
        kind={kind}
        which={which}
        ready={ready}
        slots={t.slots ?? []}
        parts={rangeParts ?? parts}
        hour={hour}
        minute={minute}
        enter={swapped.current}
        range={extra ?? undefined}
      />
    );
  }
}

/** 图：量大小的容器、背景、柱子。容器和背景一直留着（大小沿用量到的，切换的那一下不重新量：
    卡片里重新量会赶在会话统计藏行之前，量到压矮的高）；柱子按看哪张图、哪个范围（which）重新挂载 */
function Figure({
  surface,
  kind,
  which,
  ready,
  slots,
  parts,
  hour,
  minute,
  enter,
  range,
}: {
  surface: Surface;
  kind: StatsChartKind;
  which: string;
  ready: boolean;
  slots: readonly number[];
  parts: readonly TokenParts[];
  hour: number;
  minute: number;
  enter: boolean;
  range?: RangeChart;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { w, h } = useBoxSize(box);
  return (
    <div className={surface === 'card' ? 'tc-chart' : 'tf-chart'} ref={box}>
      {ready && w >= 120 && h >= 90 && plot()}
    </div>
  );

  function plot() {
    const bins = range?.bins;
    if (kind === 'reply') {
      const frame = replyFrame(surface, slots, hour, minute, bins, w, h);
      return (
        <>
          <Backdrop
            surface={surface}
            g={frame.g}
            ticks={frame.g.ticks}
            range={range}
            first={frame.first}
          />
          <ReplyChart
            key={which}
            surface={surface}
            frame={frame}
            hour={hour}
            enter={enter}
            range={range}
          />
        </>
      );
    }
    const frame = tokenFrame(surface, parts, hour, bins, w, h);
    return (
      <>
        <Backdrop
          surface={surface}
          g={frame.g}
          ticks={frame.g.ticks}
          range={range}
          first={frame.first}
        />
        <TokenChart
          key={which}
          surface={surface}
          frame={frame}
          parts={parts}
          hour={hour}
          enter={enter}
          range={range}
        />
      </>
    );
  }
}
