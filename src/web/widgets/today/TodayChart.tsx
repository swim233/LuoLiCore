import { useMemo, useRef, useState } from 'react';
import { Seg, Title } from '@luoli/ui/controls';
import { setPrefs, usePrefs } from '../../lib/prefs';
import type { TodayChartKind } from '../../lib/prefs';
import type { TodaySummary } from '../../model/types';
import { TokenKeys } from './chart-parts';
import { ReplyChart } from './ReplyChart';
import type { Surface } from './ticks';
import { TokenChart } from './TokenChart';
import { tokenHourParts } from './tokens';

/* 今日概况里图的那一块（卡片和全屏）：标题、「回复 | token」的切换、图。选的是哪张两处共用、记在浏览器里（lib/prefs.ts）。
   切换以后标题、刻度马上换，新的图从底线长起来（比入场快），旧的直接没有。 */
const TITLES: Record<TodayChartKind, string> = { reply: '各时段的回复', token: '每小时的 token' };
const ITEMS: readonly (readonly [TodayChartKind, string])[] = [
  ['reply', '回复'],
  ['token', 'token'],
];

export function TodayChart({
  surface,
  t,
  hour,
  minute,
}: {
  surface: Surface;
  t: TodaySummary;
  /** 现在的钟面时间（按核心服务的时区） */
  hour: number;
  minute: number;
}) {
  const kind = usePrefs((p) => p.todayChart);
  const [initial] = useState(kind);
  /* 这一处挂上以后换过图没有：换过以后挂上的图按切换的动画走，没换过的按入场走 */
  const swapped = useRef(false);
  if (kind !== initial) swapped.current = true;
  const parts = useMemo(() => tokenHourParts(t.tokenHours), [t.tokenHours]);
  const full = surface === 'full';
  return (
    <section className={full ? 'tf-block' : 'tc-chart-sec'} aria-label={TITLES[kind]}>
      <div className="tk-head" data-surface={surface}>
        <Title level="sec">{TITLES[kind]}</Title>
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
    return kind === 'reply' ? (
      <ReplyChart
        key="reply"
        surface={surface}
        slots={t.slots ?? []}
        hour={hour}
        minute={minute}
        enter={swapped.current}
      />
    ) : (
      <TokenChart key="token" surface={surface} parts={parts} hour={hour} enter={swapped.current} />
    );
  }
}
