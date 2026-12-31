import { useCallback, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Title } from '@luoli/ui/controls';
import type { StatsChartKind } from '../../lib/prefs';
import { CHART_TITLES } from './bins';
import { Chart } from './Chart';
import { Figures } from './Figures';
import { createFollow } from './follow';
import { ChartSeg, Legend } from './parts';
import { RankList } from './RankList';
import { emptyText, rankOf } from './range';
import { TokenUse } from './TokenUse';
import type { Stats } from './useStats';

/* 整页「数据统计」有数时的内容（第一行的范围在 Stats.tsx）：八个数、图、下面两栏（会话统计、token 消耗分布）。
   卡片里没有的东西展开时跟着飞的字挪、最后才淡进来，见 follow.ts。 */
export function StatsMain({
  stats,
  kind,
  enter,
}: {
  stats: Stats;
  kind: StatsChartKind;
  enter: boolean;
}) {
  const body = useRef<HTMLDivElement>(null);
  const ready = stats.state === 'ready';
  const rows = ready ? rankOf(stats.view, kind) : [];
  const token = kind === 'token';
  const follow = useRef<(k: number) => void>(null);
  const onStep = useCallback((k: number) => {
    follow.current ??= createFollow(body.current!.closest<HTMLElement>('.stats-page')!);
    follow.current(k);
  }, []);
  return (
    <div className="stats-body" ref={body}>
      <Figures stats={stats} full enter={enter} />
      <section aria-label={CHART_TITLES[kind]}>
        <div className="stats-sec">
          <Title level="sec">
            <span
              className={token ? 'stats-late' : undefined}
              data-fly={token ? undefined : 'trend'}
            >
              {CHART_TITLES[kind]}
            </span>
          </Title>
          <Legend fly={token} off={!token} />
          <ChartSeg />
        </div>
        <Chart full stats={stats} kind={kind} enter={enter} onStep={onStep} />
      </section>
      <div className="stats-two">
        <section aria-label="会话统计">
          <div className="stats-sec stats-late">
            <Title level="sec" count={rows.length ? `${rows.length} 个` : undefined}>
              会话统计
            </Title>
          </div>
          {ready && !rows.length && <p className="stats-none">{emptyText(stats.range, kind)}</p>}
          <RankScroll count={rows.length}>
            <RankList rows={rows} full range={stats.range} kind={kind} enter={enter} />
          </RankScroll>
        </section>
        <TokenUse by={stats.view.tokensByPurpose} ready={ready} enter={enter} />
      </div>
    </div>
  );
}

/** 会话统计的滚动区：下面还有时底边淡出 */
function RankScroll({ count, children }: { count: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const look = () => {
    const el = box.current!;
    el.toggleAttribute('data-more', el.scrollHeight - el.clientHeight - el.scrollTop > 2);
  };
  useLayoutEffect(look, [count]);
  return (
    <div className="stats-rank-scroll ll-scroll" ref={box} data-fly-clip="" onScroll={look}>
      {children}
    </div>
  );
}
