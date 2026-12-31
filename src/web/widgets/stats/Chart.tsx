import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { nf } from '@luoli/ui/util';
import type { StatsChartKind } from '../../lib/prefs';
import { morphStore, motionBusy, registerPlot } from '../../shell/morph';
import { CHART_TITLES, binEvery, binUnit, perHour, rangeBins, sinceText, todayBins } from './bins';
import { GUTTER } from './chart-paint';
import { ChartView, cardInner } from './chart-view';
import { abbrCount, splitTokens } from './format';
import { TokenLines } from './parts';
import { RANGE_HEADS } from './range';
import { seriesOf } from './series';
import type { Series } from './series';
import type { Stats } from './useStats';

/* 回复趋势、token 消耗趋势：一块盒子加一张画布，怎么画在 chart-paint.ts，画布自己在 chart-view.ts。
   盒子写着 data-plot，展开、收起时整页的那张画布搬进外壳里一路画过去。
   一根代表多久看放柱子的地方有多宽（bins.ts 的 binUnit），整页的图也照卡片的宽算一份，长开时从那种分法开始。
   悬停提示放在盒子里面、柱子的旁边：左半边的柱子放右边，右半边的放左边。 */

/** 提示离柱子的中间多远 */
const TIP_GAP = 16;

function useSeries(
  stats: Stats,
  kind: StatsChartKind,
  full: boolean,
  width: number,
): Series | null {
  const { range, span, history, state, t, hour, minute } = stats;
  const unit = binUnit(range, span, width);
  const per = perHour(kind, full, width);
  return useMemo(() => {
    if (state !== 'ready') return null;
    if (unit === 'clock') return seriesOf(todayBins(t, kind, per, hour, minute), kind);
    return history && seriesOf(rangeBins(history, t, span, unit, kind, hour), kind);
  }, [state, unit, per, t, kind, hour, minute, history, span]);
}

export function Chart({
  full,
  stats,
  kind,
  enter,
  onStep,
}: {
  full: boolean;
  stats: Stats;
  kind: StatsChartKind;
  /** 数是挂上以后才到的：第一次出现也长上来 */
  enter: boolean;
  /** 形变的每一帧，k 是走到哪了。引用要稳定 */
  onStep?: (k: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<ChartView>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = host.current!;
    const v = new ChartView(el, full);
    view.current = v;
    const off = registerPlot(el, {
      canvas: v.canvas,
      draw: (w, h, k) => {
        v.draw(w, h, k);
        onStep?.(k);
      },
    });
    const fit = () => setWidth(v.fit());
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      ro.disconnect();
      off();
      v.dispose();
      view.current = null;
    };
  }, [full, onStep]);

  const card = useSeries(stats, kind, false, full ? cardInner() : width || cardInner());
  const page = useSeries(stats, kind, true, full && width > GUTTER ? width : cardInner());
  const { range, span } = stats;
  const key = `${kind}:${range}:${span.from}`;
  const since = sinceText(span);
  const first = useRef(true);
  useLayoutEffect(() => {
    const animate = first.current ? enter : true;
    if (card && page) first.current = false;
    view.current!.show(card && page && { key, card, page, since }, animate);
  }, [key, card, page, since, enter, full]);

  const [hot, setHot] = useState(-1);
  const mine = full ? page : card;
  const at = mine && hot >= mine.first && hot <= mine.now ? hot : -1;
  useLayoutEffect(() => view.current!.point(at), [at]);
  useLayoutEffect(() => setHot(-1), [key]);
  useEffect(() => morphStore.subscribe(() => motionBusy() && setHot(-1)), []);
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (motionBusy()) return;
    setHot(view.current!.at(e.clientX - e.currentTarget.getBoundingClientRect().left));
  };

  const title = CHART_TITLES[kind];
  const label = mine
    ? `${title}，${RANGE_HEADS[range]}，${binEvery(mine.unit, kind, mine.n)}，${totalOf(mine)}`
    : title;
  const clock = mine?.unit === 'clock' ? `，现在 ${stats.hour} 点` : '';
  return (
    <div
      ref={host}
      className="stats-plot"
      data-plot="trend"
      role="img"
      aria-label={label + clock}
      onPointerMove={onMove}
      onPointerLeave={() => setHot(-1)}
      onPointerDown={full ? undefined : () => setHot(-1)}
    >
      <Tip s={mine} at={at} full={full} view={view} />
    </div>
  );
}

function totalOf({ kind, bins }: Series): string {
  const sum = (get: (b: (typeof bins.list)[number]) => number) =>
    bins.list.reduce((a, b) => a + get(b), 0);
  return kind === 'reply'
    ? `共 ${sum((b) => b.replies)} 次`
    : `共输入 ${abbrCount(sum((b) => b.tokens.inputTokens))}、输出 ${abbrCount(sum((b) => b.tokens.outputTokens))}`;
}

/** 悬停提示。没指着时留着上一次的字，淡掉的途中不空 */
function Tip({
  s,
  at,
  full,
  view,
}: {
  s: Series | null;
  at: number;
  full: boolean;
  view: { current: ChartView | null };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<{ s: Series; at: number }>(null);
  if (s && at >= 0) last.current = { s, at };
  const now = last.current;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !now || at < 0) return;
    const box = el.parentElement!;
    const mid = view.current!.middle(at);
    const left = mid > box.clientWidth / 2 ? mid - TIP_GAP - el.offsetWidth : mid + TIP_GAP;
    const dpr = window.devicePixelRatio || 1;
    const px = (v: number) => `${Math.round(v * dpr) / dpr}px`;
    el.style.left = px(Math.max(0, Math.min(box.clientWidth - el.offsetWidth, left)));
    el.style.top = px(Math.max(0, Math.min(8, (box.clientHeight - el.offsetHeight) / 2)));
  });
  if (!now) return null;
  const bin = now.s.bins.list[now.at];
  const when = now.s.bins.texts[now.at];
  const parts = splitTokens(bin.tokens);
  const total = abbrCount(parts.hit + parts.miss + parts.out);
  return (
    <div
      ref={ref}
      className="stats-tip ll-face"
      data-on={at >= 0 ? '' : undefined}
      data-row={now.s.kind === 'token' && !full ? '' : undefined}
      aria-hidden="true"
    >
      <span className="stats-tip-when">{when}</span>
      {now.s.kind === 'reply' ? (
        <b>{nf(bin.replies)} 次回复</b>
      ) : (
        <>
          <b>{total} token</b>
          <TokenLines parts={parts} bare={!full} />
        </>
      )}
    </div>
  );
}
