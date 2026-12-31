import { useState } from 'react';
import { Empty } from '@luoli/ui/controls';
import { ReadFailed } from '../../components/ReadFailed';
import { usePrefs } from '../../lib/prefs';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import type { CardProps } from '../types';
import { CHART_TITLES } from './bins';
import { Chart } from './Chart';
import { Figures } from './Figures';
import { useSteady } from './motion';
import { ChartSeg, HistoryFailed, Legend } from './parts';
import { RankList, useRankCard } from './RankList';
import { emptyText, rankOf } from './range';
import { useLiveToday, useNowClock, useStats, zero } from './useStats';

/* 「数据统计」的卡片：六个数、图（回复或 token）、会话统计的前两个（窗口矮时一个）；范围的切换在标题那一行（Stats.tsx 的 headBtns）。
   高随内容，各种状态一样高：没有内容、读取失败时上面的「此刻」不跟着变高变矮，点着的切换也不会挪开。
   取到过以后连不上：内容留着、不写连接中断（左上角说过了）；从来没取到过：读取失败加「重试」。
   数据和整页是同一份、同一套算法（useStats.ts）。 */
export function StatsCard({ handle }: CardProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zero();
  const now = useNowClock(t);
  const view = loadViewOf(phase, !!db.today);
  const latest = useStats(t, now);
  const picked = usePrefs((p) => p.statsChart);
  const stats = useSteady(handle, latest);
  const kind = useSteady(handle, picked);
  const top = useRankCard();
  /* 刚打开面板时数还没到：到了以后数从 0 数上来、柱子长上来 */
  const [enter] = useState(view !== 'data');
  if (view !== 'data')
    return (
      <div className="dk-note">
        {view === 'failed' ? (
          <ReadFailed flat title="数据统计读取失败" />
        ) : (
          <Empty flat title="加载中…" />
        )}
      </div>
    );
  if (stats.state === 'failed')
    return (
      <div className="dk-note">
        <HistoryFailed flat />
      </div>
    );
  const token = kind === 'token';
  const ready = stats.state === 'ready';
  const rows = ready ? rankOf(stats.view, kind).slice(0, top) : [];
  return (
    <>
      <Figures stats={stats} full={false} enter={enter} />
      <section className="stats-trend" aria-label={CHART_TITLES[kind]}>
        <div className="stats-trend-hd">
          <div>
            <h3 data-off={token ? '' : undefined} aria-hidden={token || undefined}>
              <span data-fly={token ? undefined : 'trend'}>{CHART_TITLES.reply}</span>
            </h3>
            <Legend fly={token} off={!token} />
          </div>
          <ChartSeg />
        </div>
        <Chart full={false} stats={stats} kind={kind} enter={enter} />
      </section>
      <section className="stats-card-rank" aria-label="会话统计">
        <RankList rows={rows} full={false} range={stats.range} kind={kind} enter={enter} />
        {ready && !rows.length && <p>{emptyText(stats.range, kind)}</p>}
      </section>
    </>
  );
}
