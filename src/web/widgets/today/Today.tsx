import { Count, Empty, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import { IconToday } from '../../components/icons';
import { AnimCtx } from './anim/engine';
import { useEntrance } from './anim/entrance';
import { TodayCard } from './TodayCard';
import { TodayMain } from './TodayMain';
import { TodayRank } from './TodayRank';
import { dateLine } from './format';
import { useLiveToday, useNowClock, zero } from './useToday';
import type { ViewProps, WidgetDef } from '../types';

/* 全屏：两栏（库的 Col）：主栏是「今天」（栏头写日期、星期、核心服务的时区；下面八个数字格子、图、token 消耗分布），
   右栏是会话统计（点一行去「会话」）。没有左栏。数据见 useToday.ts，卡片和全屏用同一份、同一套算法。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：主栏里写「今日概况读取失败」加「重试」（或「加载中…」），栏头和右栏的栏头仍在（版面不变）。
   入场的动画（见 anim/）：数据到了、形变走完（没有形变就马上）才开始，两栏共用一份钟、一起开始；形变期间数的地方空着、图里没有柱子。 */
function TodayView({ handle }: ViewProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zero();
  const { hour, minute } = useNowClock(t.timeZone, live);
  const view = loadViewOf(phase, !!db.today);
  const clock = useEntrance(handle, 'full', view === 'data');
  const line = view === 'data' ? dateLine(t.date, t.timeZone) : '';
  return (
    <AnimCtx.Provider value={clock}>
      <Col side="main" aria-label="今天">
        <ColHead>
          <HeadLine>
            <Title level="page">今天</Title>
            {line && <Count>{line}</Count>}
          </HeadLine>
        </ColHead>
        <ColScroll underHead className="tf-scroll">
          {view === 'data' ? (
            <TodayMain t={t} hour={hour} minute={minute} />
          ) : view === 'failed' ? (
            <ReadFailed title="今日概况读取失败" />
          ) : (
            <Empty title="加载中…" />
          )}
        </ColScroll>
      </Col>
      <TodayRank info={t} handle={handle} empty={view !== 'data'} />
    </AnimCtx.Provider>
  );
}
export const TODAY_DEF: WidgetDef = {
  id: 'today',
  name: '今日概况',
  icon: IconToday,
  lit: { hue: '#5eead4', x: '98%', y: '-6%', period: '13s', delay: '-7s' },
  refreshOn: ['today:update', 'data:reset', 'link'],
  Card: TodayCard,
  View: TodayView,
};
