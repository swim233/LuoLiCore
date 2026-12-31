import { useState } from 'react';
import { Empty } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import { usePrefs } from '../../lib/prefs';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import type { ViewProps, WidgetDef } from '../types';
import { useSteady } from './motion';
import { HistoryFailed, RangeSeg } from './parts';
import { rangeLine } from './range';
import { StatsCard } from './StatsCard';
import { StatsMain } from './StatsMain';
import { useLiveToday, useNowClock, useStats, zero } from './useStats';

/* 整页：第一行是范围的切换、日期、核心服务的时区，下面的内容在 StatsMain.tsx，整页一起滚。
   取到过以后连不上：内容留着、不写连接中断（左上角说过了）；从来没取到过：整页中间写「数据统计读取失败」加「重试」（或「加载中…」）。
   过去各天的数读不到时第一行还在，能换回今天。 */
function StatsFull({ handle }: ViewProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zero();
  const now = useNowClock(t);
  const view = loadViewOf(phase, !!db.today);
  const latest = useStats(t, now);
  const picked = usePrefs((p) => p.statsChart);
  const stats = useSteady(handle, latest);
  const kind = useSteady(handle, picked);
  /* 打开时数已经有了的不走入场：数和图是从卡片里接着长过来的 */
  const [enter] = useState(view !== 'data');
  if (view !== 'data')
    return view === 'failed' ? <ReadFailed title="数据统计读取失败" /> : <Empty title="加载中…" />;
  const { range, span, state } = stats;
  return (
    <div className="stats-page ll-col-scroll" data-fly-clip="" data-under-head="">
      {/* 窄窗口里途中往右绕开标题（shell/morph.ts 的 data-dodge） */}
      <div className="stats-top" data-dodge="">
        <RangeSeg />
        <p className="stats-late">{rangeLine(range, span, stats.t.timeZone, state === 'ready')}</p>
      </div>
      {state === 'failed' ? (
        <HistoryFailed />
      ) : (
        <StatsMain stats={stats} kind={kind} enter={enter} />
      )}
    </div>
  );
}

export const STATS_DEF: WidgetDef = {
  id: 'stats',
  name: '数据统计',
  refreshOn: ['today:update', 'data:reset', 'link'],
  /* 一直没取到过数：没有范围可换 */
  headBtns: () => (db.today ? <RangeSeg /> : null),
  Card: StatsCard,
  View: StatsFull,
};
