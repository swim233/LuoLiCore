import type { ReactNode } from 'react';
import { Stat } from '@luoli/ui/controls';
import { AnimMeter } from './anim/AnimMeter';
import { AnimNum } from './anim/AnimNum';
import { useAnim } from './anim/engine';
import { clampHour } from './chart';
import { abbrCount, cacheRatio, failRatio, fmtDuration, replyTimes } from './format';
import { averageCount, averageDays } from './range';
import type { Stats } from './useStats';
import { StatsChart } from './StatsChart';
import { TokenUse } from './TokenUse';
import { TokenNum, withUnits } from './units';

/* 全屏「数据统计」主栏的内容（栏头和滚动区在 Stats.tsx）：从上到下是
   - 八个数字格子（4 列 × 2 行，每格固定高 100）：回复、失败（不是 0 时出错色，下面「失败率 x%」）、输入 token、输出 token、缓存命中（下面一道细条）、
     平均耗时、最长耗时、首段输出；输入、输出的 token 缩写（同卡片），鼠标停在上面出带千分位的完整数；单位（K、M、%、分、秒）是小号灰字；缓存命中的细条左边写「已缓存 xx」；耗时不到 60 秒写「x.x 秒」，更长写「x 分 y 秒」；范围里没有回复时三项耗时写「—」；
   - 图：「回复趋势」或「token 消耗趋势」，带切换（StatsChart.tsx）；
   - 「token 消耗分布」：六行，数缩写（同上），worker 的并在「回复」那一行（TokenUse.tsx）。
   回复、输入、输出三格在跨天的范围下面写「日均 …」。
   两种宽度：主栏窄了（窗口最窄时）八个格子排成 2 列 × 4 行，免得一格里太挤；样式在 styles/stats-full.css。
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

export function StatsMain({ stats }: { stats: Stats }) {
  const { t, hour, minute } = stats;
  const { tl } = useAnim();
  const cell = tl.cell.count;
  const v = stats.view;
  const hit = cacheRatio(v.cacheReadTokens, v.inputTokens);
  const hasFail = v.failedReplies + v.replies > 0;
  const timing = replyTimes(v.replyTiming);
  const days = averageDays(stats.range, stats.span);
  /* 三格下面的「日均」 */
  const average = (total: number, fmt: (n: number) => string) =>
    days > 0 &&
    stats.state === 'ready' && (
      <span className="tf-sub">
        <AnimNum value={total / days} fmt={(n) => `日均 ${fmt(n)}`} cue={cell} />
      </span>
    );
  /* 没有耗时写「—」；过去的数还在取时什么都不写 */
  const dash = <span>{stats.state === 'ready' ? '—' : ''}</span>;
  return (
    <div className="tf-body">
      <div className="tf-stats">
        <Cell label="回复" value={<AnimNum value={v.replies} cue={cell} />}>
          {average(v.replies, (n) => averageCount(n, 1))}
        </Cell>
        <Cell
          label="失败"
          value={<AnimNum value={v.failedReplies} cue={cell} />}
          bad={v.failedReplies > 0}
        >
          {hasFail && (
            <span className="tf-sub">
              <AnimNum
                value={failRatio(v.failedReplies, v.replies) * 100}
                fmt={(v) => `失败率 ${pct1(v)}`}
                cue={cell}
              />
            </span>
          )}
        </Cell>
        <Cell label="输入 token" value={<TokenNum value={v.inputTokens} cue={cell} side="right" />}>
          {average(v.inputTokens, abbrCount)}
        </Cell>
        <Cell
          label="输出 token"
          value={<TokenNum value={v.outputTokens} cue={cell} side="right" />}
        >
          {average(v.outputTokens, abbrCount)}
        </Cell>
        <Cell
          label="缓存命中"
          value={<AnimNum value={hit * 100} fmt={pct1} cue={cell} render={withUnits} />}
        >
          <div className="tf-cache">
            <span className="tf-sub tf-cached">
              {/* 按最宽的写法占位，换范围时右边的条两头不动 */}
              <span className="tf-cached-room" aria-hidden="true">
                已缓存 999.9M
              </span>
              {stats.state === 'ready' && (
                <span>
                  <AnimNum
                    value={v.cacheReadTokens}
                    fmt={(n) => `已缓存 ${abbrCount(n)}`}
                    cue={cell}
                  />
                </span>
              )}
            </span>
            <AnimMeter value={hit} cue={tl.cell.bar} label="缓存命中" />
          </div>
        </Cell>
        <Cell
          label="平均耗时"
          value={
            timing ? (
              <AnimNum value={timing.averageMs} fmt={fmtDuration} cue={cell} render={withUnits} />
            ) : (
              dash
            )
          }
        />
        <Cell
          label="最长耗时"
          value={
            timing ? (
              <AnimNum value={timing.maxMs} fmt={fmtDuration} cue={cell} render={withUnits} />
            ) : (
              dash
            )
          }
        />
        <Cell
          label="首段输出"
          value={
            timing?.firstOutputAverageMs !== undefined ? (
              <AnimNum
                value={timing.firstOutputAverageMs}
                fmt={fmtDuration}
                cue={cell}
                render={withUnits}
              />
            ) : (
              dash
            )
          }
        />
      </div>
      <StatsChart surface="full" t={t} stats={stats} hour={clampHour(hour)} minute={minute} />
      <TokenUse by={v.tokensByPurpose} />
    </div>
  );
}
