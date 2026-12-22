import { useMemo, useRef, useState } from 'react';
import { Seg, Title } from '@luoli/ui/controls';
import { setPrefs, usePrefs } from '../../lib/prefs';
import type { TodayChartKind } from '../../lib/prefs';
import type { TodaySummary } from '../../model/types';
import { binTitle, binUnit, rangeBins, sinceText } from './bins';
import { TokenKeys, useBoxSize } from './chart-parts';
import { splitTokens } from './format';
import { RANGE_HEADS } from './range';
import { ReplyChart } from './ReplyChart';
import type { Surface } from './ticks';
import { TokenChart } from './TokenChart';
import { tokenHourParts } from './tokens';
import type { Stats } from './useToday';

/* 数据统计里图的那一块（卡片和全屏）：标题、「回复 | token」的切换、图。选的是哪张两处共用、记在浏览器里（lib/prefs.ts）。
   切换图、换范围以后标题、刻度马上换，新的图从底线长起来（比入场快），旧的直接没有。
   跨天的范围一根代表多久看图有多宽（bins.ts 的 binUnit），所以在这里量。 */
const TITLES: Record<TodayChartKind, string> = { reply: '各时段的回复', token: '每小时的 token' };
const ITEMS: readonly (readonly [TodayChartKind, string])[] = [
  ['reply', '回复'],
  ['token', 'token'],
];
/** 图里纵轴数字占的宽、全屏图外面那块面的内边距和边（估计，用来定一根代表多久） */
const AXIS_ALLOW = 30;
const WELL_ALLOW = 30;

export function TodayChart({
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
  const kind = usePrefs((p) => p.todayChart);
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
  const title = unit ? binTitle(unit, kind) : TITLES[kind];
  const extra = bins && {
    bins,
    since: sinceText(span),
    label: `${title}：${RANGE_HEADS[range]}`,
  };
  return (
    <section ref={section} className={full ? 'tf-block' : 'tc-chart-sec'} aria-label={title}>
      <div className="tk-head" data-surface={surface}>
        <Title level="sec">{title}</Title>
        {full && kind === 'token' && <TokenKeys />}
        <Seg
          className="tk-seg"
          label="图表"
          value={kind}
          items={ITEMS}
          onPick={(v) => setPrefs({ todayChart: v })}
        />
      </div>
      {full ? <div className="ll-inset tf-chart-well">{chart()}</div> : chart()}
    </section>
  );

  function chart() {
    /* 过去的数还没到：图的地方空着 */
    if (range !== 'today' && (state !== 'ready' || !extra))
      return <div className={full ? 'tf-chart' : 'tc-chart'} />;
    return kind === 'reply' ? (
      <ReplyChart
        key={which}
        surface={surface}
        slots={t.slots ?? []}
        hour={hour}
        minute={minute}
        enter={swapped.current}
        range={extra ?? undefined}
      />
    ) : (
      <TokenChart
        key={which}
        surface={surface}
        parts={rangeParts ?? parts}
        hour={hour}
        enter={swapped.current}
        range={extra ?? undefined}
      />
    );
  }
}
