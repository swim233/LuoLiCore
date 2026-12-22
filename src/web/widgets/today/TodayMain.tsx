import type { ReactNode } from 'react';
import { Stat } from '@luoli/ui/controls';
import type { TodaySummary } from '../../model/types';
import { AnimMeter } from './anim/AnimMeter';
import { AnimNum } from './anim/AnimNum';
import { useAnim } from './anim/engine';
import { clampHour } from './chart';
import { cacheRatio, failRatio, fmtDuration } from './format';
import { TodayChart } from './TodayChart';
import { TokenUse } from './TokenUse';

/* 全屏「今日概况」主栏的内容（栏头和滚动区在 Today.tsx）：从上到下是
   - 八个数字格子（4 列 × 2 行，每格固定高 100）：回复、失败（不是 0 时出错色，下面「失败率 x%」）、输入 token、输出 token、缓存命中（下面一道细条）、
     平均耗时、最长耗时、首段输出；token 写全数、带千分位（卡片里才缩写）；耗时不到 60 秒写「x.x 秒」，更长写「x 分 y 秒」；今天还没有回复时三项耗时写「—」；
   - 图：「各时段的回复」或「每小时的 token」，带切换（TodayChart.tsx）；
   - 「token 消耗分布」：五行，worker 的并在「回复」那一行（TokenUse.tsx）。
   两种宽度：主栏窄了（窗口最窄时）八个格子排成 2 列 × 4 行，免得大数字放不下；样式在 styles/today-full.css。
   数字、横条、图是逐帧走的（入场、更新的动画，见 anim/）：t 是服务给的真数据，入场以前数字的地方空着（占的地方不变），
   「有没有耗时」这类「有没有」的事照真数据，形变期间不会先写「—」再换成数。
   读数格的次序：回复、失败、输入、输出、缓存命中、平均耗时、最长耗时、首段输出。 */
const pct1 = (v: number) => v.toFixed(1) + '%';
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

export function TodayMain({
  t,
  hour,
  minute,
}: {
  t: TodaySummary;
  /** 现在的钟面时间（按核心服务的时区） */
  hour: number;
  minute: number;
}) {
  const { tl } = useAnim();
  const cell = tl.cell.count;
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const hasFail = t.failedReplies + t.replies > 0;
  const timing = t.replyTiming;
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
      <TodayChart surface="full" t={t} hour={clampHour(hour)} minute={minute} />
      <TokenUse by={t.tokensByPurpose} />
    </div>
  );
}
