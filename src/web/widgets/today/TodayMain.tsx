import type { CSSProperties, ReactNode } from 'react';
import { Stat, Title } from '@luoli/ui/controls';
import type { TodaySummary } from '../../model/types';
import { AnimMeter, AnimStack } from './anim/AnimMeter';
import { AnimNum } from './anim/AnimNum';
import { useAnim } from './anim/engine';
import { DayChart } from './DayChart';
import { clampHour, normalizeHours } from './chart';
import { cacheRatio, failRatio, fmtDuration, purposeRows } from './format';

/* 全屏「今日概况」主栏的内容（栏头和滚动区在 Today.tsx）：从上到下是
   - 八个数字格子（4 列 × 2 行，每格固定高 100）：回复、失败（不是 0 时出错色，下面「失败率 x%」）、输入 token、输出 token、缓存命中（下面一道细条）、
     平均耗时、最长耗时、首段输出；token 写全数、带千分位（卡片里才缩写）；耗时不到 60 秒写「x.x 秒」，更长写「x 分 y 秒」；今天还没有回复时三项耗时写「—」；
   - 「每小时的回复」：嵌进去的一块面，里面是曲线（DayChart.tsx）；
   - 「token 消耗分布」：一条拼起来的横条（回复、摘要、整理记忆、描述图片、合并记忆五段，按各自输入加输出占的比例），下面五行：名字、输入和输出各多少、占比。
   两种宽度：主栏窄了（窗口最窄时）八个格子排成 2 列 × 4 行，免得大数字放不下；样式在 styles/today-full.css。
   数字、横条、图是逐帧走的（入场、更新的动画，见 anim/）：t 是服务给的真数据，入场以前数字的地方空着（占的地方不变），
   「有没有耗时」这类「有没有」的事照真数据，形变期间不会先写「—」再换成数。
   读数格的次序：回复、失败、输入、输出、缓存命中、平均耗时、最长耗时、首段输出。 */
const tokens = (n: number) => Math.round(n).toLocaleString('en-US');
const pct1 = (v: number) => v.toFixed(1) + '%';
const depth = (p: number) =>
  `color-mix(in srgb, var(--ll-meter-c, var(--ll-lit-hue)) ${p}%, transparent)`;
// 前三段取部件色的三档深浅；第四段（描述图片）用中性的灰（字色里最淡的一档）：再淡一档的部件色（18%）和 30% 的那一段分不开；
// 第五段（合并记忆）是同一种灰再淡一档
const GREY = 'var(--ll-fg-dim)';
const GREY_LIGHT = 'color-mix(in srgb, var(--ll-fg-dim) 50%, transparent)';
const SEG_COLORS = [depth(100), depth(58), depth(30), GREY, GREY_LIGHT];
const SWATCH = ['var(--ll-lit-hue)', depth(58), depth(30), GREY, GREY_LIGHT];

function Cell({
  label,
  value,
  bad,
  children,
}: {
  label: string;
  value: ReactNode;
  bad?: boolean;
  children?: ReactNode;
}) {
  return (
    <Stat className="tf-stat" size="md" label={label} value={value} data-bad={bad ? '' : undefined}>
      {children}
    </Stat>
  );
}

export function TodayMain({ t, nowHour }: { t: TodaySummary; nowHour: number }) {
  const { tl } = useAnim();
  const cell = tl.cell.count;
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const hasFail = t.failedReplies + t.replies > 0;
  const timing = t.replyTiming;
  const rows = purposeRows(t.tokensByPurpose);
  return (
    <div className="tf-body">
      <div className="tf-stats">
        <Cell label="回复" value={<AnimNum value={t.replies} cue={cell} />} />
        <Cell
          label="失败"
          value={<AnimNum value={t.failedReplies} cue={cell} />}
          bad={t.failedReplies > 0}
        >
          {hasFail && (
            <span className="tf-sub">
              <AnimNum
                value={failRatio(t.failedReplies, t.replies) * 100}
                fmt={(v) => `失败率 ${pct1(v)}`}
                cue={cell}
              />
            </span>
          )}
        </Cell>
        <Cell label="输入 token" value={<AnimNum value={t.inputTokens} cue={cell} />} />
        <Cell label="输出 token" value={<AnimNum value={t.outputTokens} cue={cell} />} />
        <Cell label="缓存命中" value={<AnimNum value={hit * 100} fmt={pct1} cue={cell} />}>
          <AnimMeter value={hit} cue={tl.cell.bar} label="缓存命中" />
        </Cell>
        <Cell
          label="平均耗时"
          value={
            timing ? (
              <AnimNum value={timing.averageMs} fmt={fmtDuration} cue={cell} />
            ) : (
              <span>—</span>
            )
          }
        />
        <Cell
          label="最长耗时"
          value={
            timing ? <AnimNum value={timing.maxMs} fmt={fmtDuration} cue={cell} /> : <span>—</span>
          }
        />
        <Cell
          label="首段输出"
          value={
            timing?.firstOutputAverageMs !== undefined ? (
              <AnimNum value={timing.firstOutputAverageMs} fmt={fmtDuration} cue={cell} />
            ) : (
              <span>—</span>
            )
          }
        />
      </div>
      <section className="tf-block" aria-label="每小时的回复">
        <Title level="sec">每小时的回复</Title>
        <DayChart hours={normalizeHours(t.hours ?? [])} now={clampHour(nowHour)} />
      </section>
      <section className="tf-block" aria-label="token 消耗分布">
        <Title level="sec">token 消耗分布</Title>
        <div className="ll-inset">
          <AnimStack
            label="token 消耗分布"
            segments={rows.map((r, j) => ({
              value: r.input + r.output,
              label: r.label,
              color: SEG_COLORS[j],
              seg: tl.use.seg,
            }))}
          />
          <div className="tf-use">
            {rows.map((r, j) => (
              <div
                className="tf-use-row"
                key={r.key}
                style={{ '--sw': SWATCH[j] } as CSSProperties}
              >
                <span className="tf-use-name">{r.label}</span>
                <span className="tf-use-nums">
                  <span>输入</span>{' '}
                  <AnimNum value={r.input} fmt={tokens} cue={tl.use.count} align="end" />{' '}
                  <span>输出</span>{' '}
                  <AnimNum value={r.output} fmt={tokens} cue={tl.use.count} align="end" />
                </span>
                <span className="tf-use-pct">
                  <AnimNum value={r.share} fmt={pct1} cue={tl.use.count} align="end" />
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
