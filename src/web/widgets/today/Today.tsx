import { Count, Empty, Title } from '@luoli/ui/controls';
import { Col, ColHead, ColScroll, HeadLine } from '@luoli/ui/layout';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf } from '../../model/link';
import { IconToday } from '../../components/icons';
import { TodayCard } from './TodayCard';
import { TodayMain } from './TodayMain';
import { TodayRank } from './TodayRank';
import { dateLine } from './format';
import { useToday } from './useToday';
import type { ViewProps, WidgetDef } from '../types';

/* 全屏：两栏（库的 Col）：主栏是「今天」（栏头写日期、星期、服务器的时区；下面八个数字格子、每小时的曲线、token 按用途），
   右栏是各会话今天的回复（点一行去「会话」）。没有左栏。数据见 useToday.ts，卡片和全屏用同一份、同一套算法。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：主栏里写「今日概况读取失败」加「重试」（或「加载中…」），栏头和右栏的栏头仍在（版面不变）。 */
function TodayView({ handle }: ViewProps) {
  const { phase, t, nowHour, landed } = useToday(handle);
  const view = loadViewOf(phase, !!db.today);
  const info = db.today ?? t;
  const line = view === 'data' ? dateLine(info.date, info.timeZone) : '';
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
          {view === 'data' ? (
            <TodayMain t={t} info={info} nowHour={nowHour} />
          ) : view === 'failed' ? (
            <ReadFailed title="今日概况读取失败" />
          ) : (
            <Empty title="加载中…" />
          )}
        </ColScroll>
      </Col>
      <TodayRank info={info} landed={landed} handle={handle} empty={view !== 'data'} />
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
