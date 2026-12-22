import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Empty } from '@luoli/ui/controls';
import { nf } from '@luoli/ui/util';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf, useLinkPhase } from '../../model/link';
import type { CardProps } from '../types';
import { AnimNum } from './anim/AnimNum';
import { AnimCtx, useAnim } from './anim/engine';
import { useEntrance } from './anim/entrance';
import { useFlip } from './anim/flip';
import { useFitHide } from './card-parts';
import { clampHour } from './chart';
import { abbrCount, cacheRatio, fmtDuration, replyTimes, unitParts } from './format';
import { StatsChart } from './StatsChart';
import { CardRank } from './StatsRank';
import { HistoryFailed, RangeSeg } from './range-parts';
import { useLiveToday, useNowClock, useStats, zero as zeroToday } from './useStats';
import type { Stats } from './useStats';

/* 「数据统计」在桌面上的卡片：1 列 × 2 行。没有渐变的大数字，和会话卡片一个路子（行、头像、小标签、小节标题）。从上到下是
   - 一排读数：回复、失败、输入、输出、缓存命中、平均耗时，数在上、名字在下，单位小一号淡一点；没有分隔线，两端贴在卡片的线上，空在项之间分，某个数换了宽度时各项滑到新位置；卡片窄了排成两行三格；
   - 图（小节标题、切换、「各时段的回复」或「每小时的 token」，StatsChart.tsx，和全屏同一个）；
   - 会话统计（排行，StatsRank.tsx 的 CardRank）：放不下的整行藏掉，一行都放不下就整块藏掉。
   数据取服务给的真数据（useStats.ts），卡片和全屏用同一份；样式在 styles/card-stats.css。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：读取失败加「重试」。
   入场和更新的动画见 anim/：入场以前（数据刚到、挂上 80 毫秒以内）数的地方空着、图里没有竖条；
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
    <div className="tc-cell" data-flip={label} title={title} data-bad={bad ? '' : undefined}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/* 数里的单位（k、M、%、秒、分）单独包一层，样式在 card-stats.css */
const withUnits = (text: string) =>
  unitParts(text).map((p, i) =>
    p.unit ? (
      <i className="tc-unit" key={i}>
        {p.text}
      </i>
    ) : (
      p.text
    ),
  );

function Readout({ stats }: { stats: Stats }) {
  const { view: v, t, hour, minute } = stats;
  const { tl, started } = useAnim();
  const inner = useRef<HTMLDivElement>(null);
  useFitHide(inner);
  const now = clampHour(hour);
  const hit = cacheRatio(v.cacheReadTokens, v.inputTokens);
  const timing = replyTimes(v.replyTiming);
  const grid = useRef<HTMLDListElement>(null);
  /* 写出来的最终的数：它们变了，各项的位置才可能跟着变 */
  const shown = [
    v.replies,
    v.failedReplies,
    abbrCount(v.inputTokens),
    abbrCount(v.outputTokens),
    (hit * 100).toFixed(1),
    timing ? fmtDuration(timing.averageMs) : '',
  ].join(' ');
  useFlip(grid, shown, started);
  return (
    <div className="tc">
      <div className="tc-in" ref={inner} data-flip-base="">
        <RangeSeg className="st-below" />
        <dl className="tc-grid" ref={grid}>
          <Cell label="回复">
            <AnimNum value={v.replies} cue={tl.cell.count} />
          </Cell>
          <Cell label="失败" bad={v.failedReplies > 0}>
            <AnimNum value={v.failedReplies} cue={tl.cell.count} />
          </Cell>
          <Cell label="输入" title={nf(v.inputTokens)}>
            <AnimNum value={v.inputTokens} fmt={abbrCount} cue={tl.cell.count} render={withUnits} />
          </Cell>
          <Cell label="输出" title={nf(v.outputTokens)}>
            <AnimNum
              value={v.outputTokens}
              fmt={abbrCount}
              cue={tl.cell.count}
              render={withUnits}
            />
          </Cell>
          <Cell label="缓存命中">
            <AnimNum
              value={hit * 100}
              fmt={(v) => v.toFixed(1) + '%'}
              cue={tl.cell.count}
              render={withUnits}
            />
          </Cell>
          <Cell label="平均耗时">
            {timing ? (
              <AnimNum
                value={timing.averageMs}
                fmt={fmtDuration}
                cue={tl.cell.count}
                render={withUnits}
              />
            ) : /* 还在取的时候什么都不写，但这一行的高要占着，不然名字往上跳 */
            stats.state === 'ready' ? (
              '—'
            ) : (
              '\u00a0'
            )}
          </Cell>
        </dl>
        <div className="tc-main">
          <StatsChart surface="card" t={t} stats={stats} hour={now} minute={minute} />
          <CardRank view={v} range={stats.range} pending={stats.state === 'loading'} />
        </div>
      </div>
    </div>
  );
}

export function StatsCard({ handle }: CardProps) {
  const phase = useLinkPhase();
  const live = useLiveToday();
  const t = live ?? zeroToday();
  const now = useNowClock(t);
  const view = loadViewOf(phase, !!db.today);
  const stats = useStats(t, now);
  const clock = useEntrance(handle, 'card', view === 'data' && stats.state === 'ready');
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
      <div className="dk-note st-note">
        <RangeSeg className="st-below" />
        <HistoryFailed flat />
      </div>
    );
  return (
    <AnimCtx.Provider value={clock}>
      <Readout stats={stats} />
    </AnimCtx.Provider>
  );
}
