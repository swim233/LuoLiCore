import { Count, Empty, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import { IconStats } from '../../components/icons';
import { AnimCtx } from './anim/engine';
import { useEntrance } from './anim/entrance';
import { StatsCard } from './StatsCard';
import { StatsMain } from './StatsMain';
import { StatsRank } from './StatsRank';
import { RANGE_HEADS, rangeLine } from './range';
import { HistoryFailed, RangeSeg } from './range-parts';
import { useLiveToday, useNowClock, useStats, zero } from './useStats';
import type { ViewProps, WidgetDef } from '../types';

/* 全屏：两栏（库的 Col）：主栏（栏头写范围、日期、核心服务的时区和范围的选择；下面八个数字格子、图、token 消耗分布），
   右栏是会话统计（点一行去「会话」）。没有左栏。数据见 useStats.ts，卡片和全屏用同一份、同一套算法。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：主栏里写「数据统计读取失败」加「重试」（或「加载中…」），栏头和右栏的栏头仍在（版面不变）。
   入场的动画（见 anim/）：数据到了、形变走完（没有形变就马上）才开始，两栏共用一份钟、一起开始；形变期间数的地方空着、图里没有柱子。 */
function StatsFull({ handle }: ViewProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zero();
  const now = useNowClock(t);
  const view = loadViewOf(phase, !!db.today);
  const stats = useStats(t, now);
  const { range, state } = stats;
  const clock = useEntrance(handle, 'full', view === 'data' && state === 'ready');
  const line =
    view === 'data' ? rangeLine(range, stats.span, stats.t.timeZone, state === 'ready') : '';
  return (
    <AnimCtx.Provider value={clock}>
      <Col side="main" aria-label={RANGE_HEADS[range]}>
        <ColHead>
          <HeadLine>
            <Title level="page">{RANGE_HEADS[range]}</Title>
            {line && <Count>{line}</Count>}
            <RangeSeg className="st-head" />
          </HeadLine>
        </ColHead>
        <ColScroll underHead className="tf-scroll">
          {view === 'data' && state !== 'failed' ? (
            <StatsMain stats={stats} />
          ) : view === 'data' ? (
            <HistoryFailed />
          ) : view === 'failed' ? (
            <ReadFailed title="数据统计读取失败" />
          ) : (
            <Empty title="加载中…" />
          )}
        </ColScroll>
      </Col>
      <StatsRank
        view={stats.view}
        range={range}
        handle={handle}
        empty={view !== 'data' || state !== 'ready'}
      />
    </AnimCtx.Provider>
  );
}
export const STATS_DEF: WidgetDef = {
  id: 'stats',
  name: '数据统计',
  icon: IconStats,
  lit: { hue: '#5eead4', x: '98%', y: '-6%', period: '13s', delay: '-7s' },
  refreshOn: ['today:update', 'data:reset', 'link'],
  headBtns: () => <RangeSeg className="st-title" />,
  Card: StatsCard,
  View: StatsFull,
};
