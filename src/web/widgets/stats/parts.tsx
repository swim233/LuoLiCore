import { useLayoutEffect, useRef } from 'react';
import { Button, Empty, Seg } from '@luoli/ui/controls';
import { setPrefs, usePrefs } from '../../lib/prefs';
import type { StatsChartKind } from '../../lib/prefs';
import { loadHistory } from '../../model/sync';
import { abbrCount } from './format';
import type { TokenParts } from './format';
import { RANGE_KEYS, RANGE_LABELS } from './range';
import type { RangeKey } from './range';

/* 卡片和整页都有的几样：两个切换（选的记在浏览器里，两边共用）、图例、token 的三项、过去的数读不到时的一块。
   写着 data-fly 的字在展开、收起时从一处飞到另一处，两边同名（shell/morph.ts）。 */

/** 选中的底也飞：它是组件库画的，名字挂在它身上 */
const flyMark = (name: string) => (seg: HTMLDivElement | null) =>
  seg?.querySelector('.ll-slide-mark')?.setAttribute('data-fly', name);
const flyRange = flyMark('range-mark');
const flyChart = flyMark('chart-mark');

const RANGES = RANGE_KEYS.map(
  (k) => [k, <span data-fly={`range-${k}`}>{RANGE_LABELS[k]}</span>] as const,
);
export function RangeSeg({ className }: { className?: string }) {
  const range = usePrefs((p) => p.statsRange);
  return (
    <Seg<RangeKey>
      className={className ? `stats-range ${className}` : 'stats-range'}
      label="时间范围"
      ref={flyRange}
      value={range}
      items={RANGES}
      onPick={(v) => setPrefs({ statsRange: v })}
    />
  );
}

const CHARTS = (
  [
    ['reply', '回复'],
    ['token', 'token'],
  ] as const
).map(([k, name]) => [k, <span data-fly={`chart-${k}`}>{name}</span>] as const);
export function ChartSeg() {
  const kind = usePrefs((p) => p.statsChart);
  return (
    <Seg<StatsChartKind>
      className="stats-chart-seg"
      label="图表"
      ref={flyChart}
      size="sm"
      value={kind}
      items={CHARTS}
      onPick={(v) => setPrefs({ statsChart: v })}
    />
  );
}

const TOKENS: readonly (readonly [keyof TokenParts, string])[] = [
  ['hit', '命中缓存'],
  ['miss', '未命中'],
  ['out', '输出'],
];
/** fly：跟着形变飞的那一份（一页里只有一份） */
export function Legend({ fly, off }: { fly?: boolean; off?: boolean }) {
  return (
    <span className="stats-legend" data-off={off ? '' : undefined} aria-hidden={off || undefined}>
      {TOKENS.map(([k, name]) => (
        <span key={k}>
          <i className="stats-dot" data-k={k} data-fly={fly ? `dot-${k}` : undefined} />
          <span data-fly={fly ? `key-${k}` : undefined}>{name}</span>
        </span>
      ))}
    </span>
  );
}
/** 悬停提示里的三项：颜色、名字、数，各一行；bare 是不写名字、排在同一行（卡片里，图例就在图的上面） */
export const TokenLines = ({ parts, bare }: { parts: TokenParts; bare: boolean }) =>
  TOKENS.map(([k, name]) => (
    <span className="stats-line" key={k}>
      <i className="stats-dot" data-k={k} />
      {!bare && name}
      <em>{abbrCount(parts[k])}</em>
    </span>
  ));
/** 三项写成一句：会话统计的提示气泡和读屏 */
export const tokenWords = ({ hit, miss, out }: TokenParts) =>
  `命中 ${abbrCount(hit)} · 未命中 ${abbrCount(miss)} · 输出 ${abbrCount(out)}`;

export function HistoryFailed({ flat }: { flat?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  /* 点了以后这个钮就没了：焦点交给所在的卡片或整页 */
  useLayoutEffect(() => {
    const btn = ref.current!;
    const near =
      btn.closest('.card')?.querySelector<HTMLElement>('.card-open') ??
      btn.closest<HTMLElement>('[tabindex="-1"]');
    return () => {
      if (document.activeElement !== btn) return;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) near?.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <Empty
      flat={flat}
      title="历史数据读取失败"
      action={
        <Button ref={ref} onClick={() => void loadHistory()}>
          重试
        </Button>
      }
    />
  );
}
