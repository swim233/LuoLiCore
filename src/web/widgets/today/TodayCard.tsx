import type { CSSProperties } from 'react';
import { Empty, Meter, Roll, Tag } from '@luoli/ui/controls';
import { nf } from '@luoli/ui/util';
import { Pane } from '@luoli/ui/scroll';
import { db } from '../../model/db';
import type { TodaySummary } from '../../model/types';
import { bars, clampHour, normalizeHours } from './chart';
import { abbrCount, heroScale } from './format';
import { HourChart } from './HourChart';

/* 今日概况在桌面上的卡片（普通视图），分小、大两种形态（ViewProps.form，样式按卡片上的 data-form 分，大形态里再按卡片的宽高排，见 styles/today.css）。
   两种形态的内容都渲染着，样式把不属于这个形态的藏起来（.td-sm 只在小形态里、.td-lg 只在大形态里）：
   这样回复数的大字、各个滚动的数字不会因为改尺寸（1×1 ↔ 2×1 等）重新挂载，形变的副本里也都是现成的数；
   小形态：回复数的大字，右边缓存命中率和失败数，下面今天每小时的柱子（入场时长高一点，下面出钟点的刻度）；
   大形态：回复数的大字、四项数字、每小时的曲线（入场时出刻度和两个读数），又高的时候下面是「各会话今天的回复」（自己一个窗格，滚动）。 */
export function TodayCard({ t, now }: { t: TodaySummary; now: number }) {
  const hours = normalizeHours(t.hours ?? []);
  const nowHour = clampHour(now);
  const hit = t.inputTokens ? t.cacheReadTokens / t.inputTokens : 0;
  const pct = (v: number) => v.toFixed(1) + '%';
  const rows = [...t.conversations].sort((a, b) => b.replies - a.replies).slice(0, 12);
  const max = rows.length ? rows[0].replies : 1;
  const failCls = t.failedReplies > 0 ? 'td-bad' : undefined;
  return (
    <div className="td">
      <div className="td-main">
        <div
          className="td-hero"
          style={
            {
              '--td-k': heroScale(t.replies, 'large'),
              '--td-ks': heroScale(t.replies, 'small'),
            } as CSSProperties
          }
        >
          <Roll className="td-big w-big" value={t.replies} />
          <span className="td-unit">次回复</span>
        </div>

        <div className="td-sum td-sm w-q w-up">
          <Tag className="td-pill" hue="var(--ll-lit-hue)" size="md">
            缓存
            <Roll value={hit * 100} fmt={pct} />
          </Tag>
          <p className={failCls}>
            失败
            <Roll value={t.failedReplies} />
          </p>
        </div>
        <div className="td-bars-box td-sm">
          <div className="td-bars" aria-hidden="true">
            {bars(hours, nowHour).map((b) => (
              <i key={b.hour} data-kind={b.kind} style={{ height: b.pct + '%' }} />
            ))}
          </div>
          <div className="td-hrs w-x" aria-hidden="true">
            <span>0 点</span>
            <span>6</span>
            <span>12</span>
            <span>18</span>
            <span>24</span>
          </div>
        </div>

        <dl className="td-stats td-lg w-q w-up">
          <div title={nf(t.inputTokens)}>
            <dt>输入</dt>
            <dd>
              <Roll value={t.inputTokens} fmt={abbrCount} />
            </dd>
          </div>
          <div title={nf(t.outputTokens)}>
            <dt>输出</dt>
            <dd>
              <Roll value={t.outputTokens} fmt={abbrCount} />
            </dd>
          </div>
          <div>
            <dt>缓存命中</dt>
            <dd>
              <Roll value={hit * 100} fmt={pct} />
            </dd>
          </div>
          <div>
            <dt>失败</dt>
            <dd className={failCls}>
              <Roll value={t.failedReplies} />
            </dd>
          </div>
        </dl>
        <HourChart hours={hours} now={nowHour} />
      </div>

      <Pane className="td-list td-lg">
        <div className="td-list-sc ll-pane-sc">
          <div className="stat">
            <div className="ll-stat-line">
              <b>各会话今天的回复</b>
            </div>
            <div className="per-conv">
              {!rows.length && <Empty flat>今天还没有回复</Empty>}
              {rows.map((c) => {
                const title = c.title || db.conv(c.id)?.title || '会话';
                return (
                  <div className="per-row" key={c.id}>
                    <span>{title}</span>
                    <Meter value={c.replies / max} label={title} />
                    <span>
                      <Roll value={c.replies} />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </Pane>
    </div>
  );
}
