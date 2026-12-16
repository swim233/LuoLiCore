import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Empty, Roll, Tag, Title } from '@luoli/ui/controls';
import { nf } from '@luoli/ui/util';
import { ReadFailed } from '../../components/ReadFailed';
import { db } from '../../model/db';
import { loadViewOf } from '../../model/link';
import type { TodaySummary } from '../../model/types';
import type { CardProps } from '../types';
import { CardChart } from './CardChart';
import { CardRank, useFitHide } from './card-parts';
import { clampHour, normalizeHours, nowTag } from './chart';
import { abbrCount, cacheRatio, fmtDuration } from './format';
import { useToday } from './useToday';

/* 「今日概况」在桌面上的卡片：1 列 × 2 行。没有渐变的大数字，和会话卡片一个路子（行、头像、小标签、小节标题）。从上到下是
   - 一排读数格：回复、失败、输入、输出、缓存命中、平均耗时，每格一个小字的名字（11）加一个数（15/600，不超过卡片标题大一档），等宽，格子之间一道细线（不是一格一格的框）；排成两行三格；
   - 每小时的回复（小节标题、右边「现在 N 点 · M」、柱子图，CardChart.tsx；全屏里的图仍是曲线）；
   - 各会话今天的回复（排行，card-parts.tsx）：放不下的整行藏掉，一行都放不下就整块藏掉。
   数据见 useToday.ts，卡片和全屏用同一份；样式在 styles/card-today.css。
   取到过以后连不上：内容留着、不写连接中断（顶栏说过了）；从来没取到过：读取失败加「重试」。 */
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

function Readout({ t, info, nowHour }: { t: TodaySummary; info: TodaySummary; nowHour: number }) {
  const inner = useRef<HTMLDivElement>(null);
  useFitHide(inner);
  const hours = normalizeHours(t.hours ?? []);
  const now = clampHour(nowHour);
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const timing = info.replyTiming;
  const tag = nowTag(hours, now);
  return (
    <div className="tc">
      <div className="tc-in" ref={inner}>
        <dl className="tc-grid">
          <Cell label="回复">
            <Roll value={t.replies} />
          </Cell>
          <Cell label="失败" bad={t.failedReplies > 0}>
            <Roll value={t.failedReplies} />
          </Cell>
          <Cell label="输入" title={nf(t.inputTokens)}>
            <Roll value={t.inputTokens} fmt={abbrCount} />
          </Cell>
          <Cell label="输出" title={nf(t.outputTokens)}>
            <Roll value={t.outputTokens} fmt={abbrCount} />
          </Cell>
          <Cell label="缓存命中">
            <Roll value={hit * 100} fmt={(v) => v.toFixed(1) + '%'} />
          </Cell>
          <Cell label="平均耗时">
            {timing ? <Roll value={t.replyTiming?.averageMs ?? 0} fmt={fmtDuration} /> : '—'}
          </Cell>
        </dl>
        <div className="tc-main">
          <section className="tc-chart-sec" aria-label="每小时的回复">
            <div className="tc-sec">
              <Title level="sec">每小时的回复</Title>
              {tag && <Tag hue="var(--ll-lit-hue)">{tag}</Tag>}
            </div>
            <CardChart hours={hours} now={now} />
          </section>
          <CardRank t={t} />
        </div>
      </div>
    </div>
  );
}

export function TodayCard({ handle }: CardProps) {
  const { phase, t, nowHour } = useToday(handle);
  const view = loadViewOf(phase, !!db.today);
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
  return <Readout t={t} info={db.today ?? t} nowHour={nowHour} />;
}
