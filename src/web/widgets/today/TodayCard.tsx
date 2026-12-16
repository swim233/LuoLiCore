import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Empty, Tag, Title } from '@luoli/ui/controls';
import { nf } from '@luoli/ui/util';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import type { TodaySummary } from '../../model/types';
import type { CardProps } from '../types';
import { AnimNum } from './anim/AnimNum';
import { AnimCtx, useAnim, useTw } from './anim/engine';
import { useEntrance } from './anim/entrance';
import { CardChart } from './CardChart';
import { useFitHide } from './card-parts';
import { clampHour, normalizeHours, nowTag } from './chart';
import { abbrCount, cacheRatio, fmtDuration } from './format';
import { CardRank } from './TodayRank';
import { useLiveToday, useNowClock, zero as zeroToday } from './useToday';

/* 「今日概况」在桌面上的卡片：1 列 × 2 行。没有渐变的大数字，和会话卡片一个路子（行、头像、小标签、小节标题）。从上到下是
   - 一排读数格：回复、失败、输入、输出、缓存命中、平均耗时，每格一个小字的名字（11）加一个数（15/600，不超过卡片标题大一档），等宽，格子之间一道细线（不是一格一格的框）；排成两行三格；
   - 各时段的回复（小节标题、右边「现在 N 点 · M」、竖条图，CardChart.tsx；全屏里的图仍是曲线）；
   - 各会话今天的回复（排行，TodayRank.tsx 的 CardRank）：放不下的整行藏掉，一行都放不下就整块藏掉。
   数据取服务给的真数据（useToday.ts），卡片和全屏用同一份；样式在 styles/card-today.css。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：读取失败加「重试」。
   入场和更新的动画见 anim/：入场以前（数据刚到、挂上 80 毫秒以内）数的地方空着、图里没有竖条和右上角的小标签；
   卡片一直在桌面上：全屏打开又还原不重播；页面刚起来、从来没连上过之后连上时播入场。 */
function Cell({
  label,
  title,
  bad,
  children,
}: {
  label: string;
  title?: string;
  bad?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="tc-cell" title={title} data-bad={bad ? '' : undefined}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/* 标题行右边「现在 N 点 · M」（现在这一小时的回复数，按钟头算）：入场以前没有，入场时和「现在」那一根变白同时淡入 */
function NowTag({ text }: { text: string }) {
  const clock = useAnim();
  const tag = useTw(clock, 1, clock.tl.tags, clock.tl.upd.chart);
  return (
    <Tag hue="var(--ll-lit-hue)" style={{ opacity: tag.tw.pre ? 0 : tag.v }}>
      {text}
    </Tag>
  );
}

function Readout({ t, hour, minute }: { t: TodaySummary; hour: number; minute: number }) {
  const { tl } = useAnim();
  const inner = useRef<HTMLDivElement>(null);
  useFitHide(inner);
  const now = clampHour(hour);
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const timing = t.replyTiming;
  const tag = nowTag(normalizeHours(t.hours ?? []), now);
  return (
    <div className="tc">
      <div className="tc-in" ref={inner}>
        <dl className="tc-grid">
          <Cell label="回复">
            <AnimNum value={t.replies} cue={tl.cell.count} />
          </Cell>
          <Cell label="失败" bad={t.failedReplies > 0}>
            <AnimNum value={t.failedReplies} cue={tl.cell.count} />
          </Cell>
          <Cell label="输入" title={nf(t.inputTokens)}>
            <AnimNum value={t.inputTokens} fmt={abbrCount} cue={tl.cell.count} />
          </Cell>
          <Cell label="输出" title={nf(t.outputTokens)}>
            <AnimNum value={t.outputTokens} fmt={abbrCount} cue={tl.cell.count} />
          </Cell>
          <Cell label="缓存命中">
            <AnimNum value={hit * 100} fmt={(v) => v.toFixed(1) + '%'} cue={tl.cell.count} />
          </Cell>
          <Cell label="平均耗时">
            {timing ? (
              <AnimNum value={timing.averageMs} fmt={fmtDuration} cue={tl.cell.count} />
            ) : (
              '—'
            )}
          </Cell>
        </dl>
        <div className="tc-main">
          <section className="tc-chart-sec" aria-label="各时段的回复">
            <div className="tc-sec">
              <Title level="sec">各时段的回复</Title>
              {tag && <NowTag text={tag} />}
            </div>
            <CardChart slots={t.slots ?? []} hour={now} minute={minute} />
          </section>
          <CardRank t={t} />
        </div>
      </div>
    </div>
  );
}

export function TodayCard({ handle }: CardProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zeroToday();
  const { hour, minute } = useNowClock(t.timeZone, live);
  const view = loadViewOf(phase, !!db.today);
  const clock = useEntrance(handle, 'card', view === 'data');
  if (view !== 'data')
    return (
      <div className="dk-note">
        {view === 'failed' ? (
          <ReadFailed flat title="今日概况读取失败" />
        ) : (
          <Empty flat title="加载中…" />
        )}
      </div>
    );
  return (
    <AnimCtx.Provider value={clock}>
      <Readout t={t} hour={hour} minute={minute} />
    </AnimCtx.Provider>
  );
}
