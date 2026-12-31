import { useRef } from 'react';
import { nf } from '@luoli/ui/util';
import { useMedia } from '../../lib/media';
import { Num, Whole } from './Num';
import type { Fmt, Value } from './Num';
import {
  abbrCount,
  cacheRatio,
  failRatio,
  fmtDuration,
  replyTimes,
  splitTokens,
  unitParts,
} from './format';
import { averageCount, averageDays } from './range';
import type { StatsView } from './range';
import type { Stats } from './useStats';

/* 一排数：回复、失败、输入、输出、缓存命中、平均耗时，整页再加最长耗时、TTFT。数在上、名称在下（标记里名称在前）；
   整页的名称写全（「输入 token」），下面还有一行小字（日均、失败率、已缓存），没有的也留着位置，换范围时下面不动。 */

const split =
  (fmt: (v: number) => string): Fmt =>
  (v) =>
    unitParts(fmt(v)).map((p) => p.text);
const COUNT: Fmt = (v) => [nf(v)];
const TOKENS = split(abbrCount);
const PERCENT = split((v) => `${v.toFixed(1)}%`);
const TIME = split(fmtDuration);

interface Fig {
  id: string;
  name: string;
  /** 整页里接在名称后面的 */
  tail?: string;
  slots: number;
  fmt: Fmt;
  value(v: StatsView): Value;
  /** 缩写的数悬停时写完整的 */
  whole?: boolean;
  /** 整页里下面的一行小字；这个范围里没有的给 null */
  sub?(v: StatsView, days: number): number | null;
  subFmt?: Fmt;
}
const daily = (get: (v: StatsView) => number) => (v: StatsView, days: number) =>
  days > 0 ? get(v) / days : null;
const DAILY: Fmt = (n) => [`日均 ${abbrCount(n)}`];

const FIGS: readonly Fig[] = [
  {
    id: 'replies',
    name: '回复',
    slots: 1,
    fmt: COUNT,
    value: (v) => v.replies,
    sub: daily((v) => v.replies),
    subFmt: (n) => [`日均 ${averageCount(n, 1)}`],
  },
  {
    id: 'failed',
    name: '失败',
    slots: 1,
    fmt: COUNT,
    value: (v) => v.failedReplies,
    sub: (v) =>
      v.failedReplies + v.replies > 0 ? failRatio(v.failedReplies, v.replies) * 100 : null,
    subFmt: (n) => [`失败率 ${n.toFixed(1)}%`],
  },
  {
    id: 'input',
    name: '输入',
    tail: ' token',
    slots: 2,
    fmt: TOKENS,
    value: (v) => v.inputTokens,
    whole: true,
    sub: daily((v) => v.inputTokens),
    subFmt: DAILY,
  },
  {
    id: 'output',
    name: '输出',
    tail: ' token',
    slots: 2,
    fmt: TOKENS,
    value: (v) => v.outputTokens,
    whole: true,
    sub: daily((v) => v.outputTokens),
    subFmt: DAILY,
  },
  {
    id: 'cache',
    name: '缓存命中',
    slots: 2,
    fmt: PERCENT,
    value: (v) => cacheRatio(v.cacheReadTokens, v.inputTokens) * 100,
    /* 和上面的比例一样，最多算到输入 */
    sub: (v) => splitTokens(v).hit,
    subFmt: (n) => [`已缓存 ${abbrCount(n)}`],
  },
  {
    id: 'average',
    name: '平均耗时',
    slots: 4,
    fmt: TIME,
    value: (v) => replyTimes(v.replyTiming)?.averageMs ?? null,
  },
  {
    id: 'longest',
    name: '最长耗时',
    slots: 4,
    fmt: TIME,
    value: (v) => replyTimes(v.replyTiming)?.maxMs ?? null,
  },
  {
    id: 'ttft',
    name: 'TTFT',
    slots: 4,
    fmt: TIME,
    value: (v) => replyTimes(v.replyTiming)?.firstOutputAverageMs ?? null,
  },
];

/* 窗口窄时卡片里排成两行三个、名称在数的右边（styles/card-stats.css 里同一条界线）：第二行要斜着穿过第一行，不飞；
   第一行的名称要从右边换到下面，飞过去会压在数上：卡片里的先淡掉，整页里的跟着数走、随整页淡进来（follow.ts） */
const NARROW = '(max-width: 1619px)';

export function Figures({ stats, full, enter }: { stats: Stats; full: boolean; enter: boolean }) {
  const two = useMedia(NARROW);
  const { view: v, state } = stats;
  const ready = state === 'ready';
  const days = averageDays(stats.range, stats.span);
  return (
    <dl className="stats-figs" data-full={full ? '' : undefined}>
      {FIGS.slice(0, full ? 8 : 6).map((f, i) => {
        const value = ready ? f.value(v) : undefined;
        const flies = i < (two ? 3 : 6);
        const num = (
          <Num
            value={value}
            fmt={f.fmt}
            slots={f.slots}
            from={enter ? 0 : undefined}
            fly={flies ? f.id : undefined}
          />
        );
        return (
          <div
            className={full && !flies ? 'stats-fig stats-late' : 'stats-fig'}
            key={f.id}
            data-id={f.id}
            /* 卡片里不飞的字先淡掉，飞的数要从上面过；整页里的由 follow.ts 管 */
            data-late={full ? undefined : ''}
            data-bad={f.id === 'failed' && v.failedReplies > 0 ? '' : undefined}
          >
            {/* 卡片里名称紧挨着飞的数，要淡得更快：和外面那个叠着算 */}
            <dt data-late={two && !full ? '' : undefined}>
              <span data-fly={flies && !two ? `${f.id}-name` : undefined}>{f.name}</span>
              {full && f.tail && <span className="stats-late">{f.tail}</span>}
            </dt>
            <dd>
              {f.whole ? (
                <Whole value={value ?? undefined} side={full ? 'right' : 'top'}>
                  {num}
                </Whole>
              ) : (
                num
              )}
            </dd>
            {full && f.sub && (
              <Sub value={ready ? f.sub(v, days) : null} fmt={f.subFmt!} enter={enter} />
            )}
          </div>
        );
      })}
    </dl>
  );
}

/** 没有时淡掉，字留着上一次的：淡的途中不变成别的 */
function Sub({ value, fmt, enter }: { value: number | null; fmt: Fmt; enter: boolean }) {
  const last = useRef(value);
  if (value !== null) last.current = value;
  const off = value === null;
  return (
    <dd
      className="stats-fig-sub stats-late"
      data-off={off ? '' : undefined}
      aria-hidden={off || undefined}
    >
      {/* 头一次有数时直接写上：正淡进来的字不用再数 */}
      {last.current !== null && <Num value={last.current} fmt={fmt} from={enter ? 0 : undefined} />}
    </dd>
  );
}
