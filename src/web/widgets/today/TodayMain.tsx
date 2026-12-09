import type { CSSProperties, ReactNode } from 'react';
import { Meter, Roll, Stack, Stat, Title } from '@luoli/ui/controls';
import type { TodaySummary } from '../../model/types';
import { DayChart } from './DayChart';
import { clampHour, normalizeHours } from './chart';
import { cacheRatio, failRatio, fmtDuration, pctText, purposeRows } from './format';

/* 全屏「今日概况」主栏的内容（栏头和滚动区在 Today.tsx）：从上到下是
   - 八个数字格子（4 列 × 2 行，每格固定高 100）：回复、失败（不是 0 时出错色，下面「失败率 x%」）、输入 token、输出 token、缓存命中（下面一道细条）、
     平均耗时、最长耗时、首段输出；token 写全数、带千分位（卡片里才缩写）；耗时不到 60 秒写「x.x 秒」，更长写「x 分 y 秒」；今天还没有回复时三项耗时写「—」；
   - 「每小时的回复」：嵌进去的一块面，里面是曲线（DayChart.tsx）；
   - 「token 按用途」：一条拼起来的横条（回复、摘要、整理记忆三段，按各自输入加输出占的比例），下面三行：名字、输入和输出各多少、占比。
   数据（t）是数字滚上来的那一份（形变结束前是 0），info 是服务给的真数据：有没有耗时这类「有没有」的事看 info，免得形变期间先写「—」再换成数。
   两种宽度：主栏窄了（窗口最窄时）八个格子排成 2 列 × 4 行，免得大数字放不下；样式在 styles/today-full.css。 */
const num = (v: number) => <Roll value={v} />;
const dur = (v: number) => <Roll value={v} fmt={fmtDuration} />;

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
  info,
  nowHour,
}: {
  t: TodaySummary;
  info: TodaySummary;
  nowHour: number;
}) {
  const hit = cacheRatio(t.cacheReadTokens, t.inputTokens);
  const failed = failRatio(t.failedReplies, t.replies);
  const timing = info.replyTiming;
  const first = timing?.firstOutputAverageMs;
  const rows = purposeRows(t.tokensByPurpose);
  const swatch = ['var(--ll-lit-hue)', ...[58, 30].map((p) => depth(p))];
  return (
    <div className="tf-body">
      <div className="tf-stats">
        <Cell label="回复" value={num(t.replies)} />
        <Cell label="失败" value={num(t.failedReplies)} bad={t.failedReplies > 0}>
          <span className="tf-sub">{`失败率 ${pctText(failed)}`}</span>
        </Cell>
        <Cell label="输入 token" value={num(t.inputTokens)} />
        <Cell label="输出 token" value={num(t.outputTokens)} />
        <Cell label="缓存命中" value={<Roll value={hit * 100} fmt={(v) => v.toFixed(1) + '%'} />}>
          <Meter value={hit} label="缓存命中" />
        </Cell>
        <Cell
          label="平均耗时"
          value={timing ? dur(t.replyTiming?.averageMs ?? 0) : <span>—</span>}
        />
        <Cell label="最长耗时" value={timing ? dur(t.replyTiming?.maxMs ?? 0) : <span>—</span>} />
        <Cell
          label="首段输出"
          value={
            first !== undefined ? dur(t.replyTiming?.firstOutputAverageMs ?? 0) : <span>—</span>
          }
        />
      </div>
      <section className="tf-block" aria-label="每小时的回复">
        <Title level="sec">每小时的回复</Title>
        <DayChart hours={normalizeHours(t.hours ?? [])} now={clampHour(nowHour)} />
      </section>
      <section className="tf-block" aria-label="token 按用途">
        <Title level="sec">token 按用途</Title>
        <div className="ll-inset">
          <Stack
            className="tf-stack"
            label="token 按用途"
            segments={rows.map((r) => ({ value: r.input + r.output, label: r.label }))}
          />
          <div className="tf-use">
            {rows.map((r, i) => (
              <div
                className="tf-use-row"
                key={r.key}
                style={{ '--sw': swatch[i] } as CSSProperties}
              >
                <span className="tf-use-name">{r.label}</span>
                <span className="tf-use-nums">
                  <span>输入</span> {r.input.toLocaleString('en-US')} <span>输出</span>{' '}
                  {r.output.toLocaleString('en-US')}
                </span>
                <span className="tf-use-pct">{r.share.toFixed(1)}%</span>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}

/** 横条里第 n 段那种深浅（部件色掺透明，库的 Stack 默认就是 100、58、30） */
const depth = (pct: number) => `color-mix(in srgb, var(--ll-lit-hue) ${pct}%, transparent)`;
