import { Count, Empty, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { db } from '../../model/db';
import { IconToday } from '../../components/icons';
import { TodayCard } from './TodayCard';
import { TodayMain } from './TodayMain';
import { TodayRank } from './TodayRank';
import { dateLine } from './format';
import { useToday } from './useToday';
import type { ViewProps, WidgetDef } from '../types';

/* 全屏：两栏（库的 Col）：主栏是「今天」（栏头写日期、星期、服务器的时区；下面八个数字格子、每小时的曲线、token 按用途），
   右栏是各会话今天的回复（点一行去「会话」）。没有左栏。数据见 useToday.ts，卡片和全屏用同一份、同一套算法。
   连接中断、还没取到时，主栏里写一句，栏头和右栏的栏头仍在（版面不变）。 */
function TodayView({ handle }: ViewProps) {
  const { phase, t, nowHour, landed } = useToday(handle);
  const down = phase === 'down' || (!db.today && phase === 'loading');
  const info = db.today ?? t;
  const line = down ? '' : dateLine(info.date, info.timeZone);
  return (
    <>
      <Col side="main" aria-label="今天">
        <ColHead>
          <HeadLine>
            <Title level="page">今天</Title>
            {line && <Count>{line}</Count>}
          </HeadLine>
        </ColHead>
        <ColScroll underHead className="tf-scroll">
          {down ? (
            <Empty title={phase === 'down' ? '与核心服务的连接中断' : '加载中…'}>
              {phase === 'down' ? '自动重连中' : undefined}
            </Empty>
          ) : (
            <TodayMain t={t} info={info} nowHour={nowHour} />
          )}
        </ColScroll>
      </Col>
      <TodayRank info={info} landed={landed} handle={handle} down={down} />
    </>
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
