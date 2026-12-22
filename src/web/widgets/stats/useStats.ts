import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { refreshToday } from '../../model/sync';
import { devClock } from '../../lib/dev-slot';
import type { StatsHistory, TodaySummary } from '../../model/types';
import { usePrefs } from '../../lib/prefs';
import { matchedBasis, mergeRange, rangeSpan } from './range';
import type { RangeKey, Span, StatsView } from './range';
import { wallNow } from './clock';
import type { WallTime } from './clock';

/* 数据统计的数据：数字来自服务算好的汇总（今天按核心服务的时区，从当天 0 点算起；回复数只算回复，token 是全部模型调用之和）。
   打开时取一次（启动时已经在 db 里），之后服务推「数据统计变了」就换新的；核心服务的时区的日期变了（过了 0 点）由数据源重新取。
   数字怎么走（入场、更新）不在这里，见 anim/。 */
export const zero = (): TodaySummary => ({
  date: '',
  timeZone: '',
  since: '',
  replies: 0,
  failedReplies: 0,
  inputTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 0,
  tokensByPurpose: {
    reply: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    summary: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    curate: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    caption: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    merge: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    worker: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    title: { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
  },
  conversations: [],
  slots: Array.from({ length: 288 }, () => 0),
  tokenHours: Array.from({ length: 24 }, () => ({
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
  })),
  callsBeforeToday: 0,
});

/** 服务给的数据统计：取到了就有，之后服务推来新的就换（没取到过是 null） */
export function useLiveToday(): TodaySummary | null {
  const [t, setT] = useState<TodaySummary | null>(() => db.today);
  useEffect(() => {
    setT(db.today);
    return bus.on('today:update', () => setT(db.today));
  }, []);
  return t;
}

/* 现在是几点几分：按核心服务的时区（TodaySummary.timeZone，还没取到时退回浏览器的），过了整点、过了 0 点跟着走：每 15 秒看一次钟面，变了才换；
   汇总换了也马上看一次（每次渲染都照当下算）。时和分拼在同一个值里，整点交接时不会出现「已经 20 点、分钟还是 59」的半拍。
   钟面先过了 0 点、汇总还是昨天的那一小段按昨天的 23:59 算（clock.ts 的 wallNow），同时马上去取新的今天，不等数据源 30 秒一次的检查。
   devClock 是开发模式替身（演示面板选了固定的数据档位时有值），正式构建里始终是 null */
const everyQuarter = (tick: () => void) => {
  const timer = setInterval(tick, 15_000);
  return () => clearInterval(timer);
};
/** 已经为哪一份取过新的今天：卡片和全屏只取一次，取不到的靠数据源的检查和重连 */
let askedDay = '';
export function useNowClock({ date, timeZone }: TodaySummary): WallTime {
  const value = useSyncExternalStore(everyQuarter, () => {
    const now = devClock.now
      ? { ...devClock.now, nextDay: false }
      : wallNow(Date.now(), timeZone, date);
    return `${now.hour} ${now.minute} ${now.nextDay ? 1 : 0}`;
  });
  const [hour, minute, nextDay] = value.split(' ').map(Number);
  useEffect(() => {
    const key = `${date}|${timeZone}`;
    if (!nextDay || askedDay === key) return;
    askedDay = key;
    void refreshToday();
  }, [nextDay, date, timeZone]);
  return useMemo(() => ({ hour, minute }), [hour, minute]);
}

/** 过去各天的汇总和取它的结果 */
function useHistory() {
  const read = () => ({ history: db.history, failed: db.historyFailed });
  const [h, setH] = useState(read);
  useEffect(() => {
    const update = () => setH(read());
    update();
    const offs = [bus.on('history:update', update), bus.on('data:reset', update)];
    return () => offs.forEach((off) => off());
  }, []);
  return h;
}

export interface Stats {
  range: RangeKey;
  span: Span;
  /** 范围里的数（今天这一档就是今天那份；还没有时全是 0） */
  view: StatsView;
  /** 今天以外的范围要过去各天的数：有了、正在取、取不到。今天这一档总是 ready */
  state: 'ready' | 'loading' | 'failed';
  /** 拼跨天的图用；今天这一档、还没取到时没有 */
  history: StatsHistory | null;
  /** 图、栏头、现在的位置照这几样画：一般就是传进来的；跨天的范围在等新一天（新时区）的历史时停在上一次对得上的（见 range.ts 的 matchedBasis） */
  t: TodaySummary;
  hour: number;
  minute: number;
}

/** 按选的范围算好的数。卡片和全屏用同一个 */
export function useStats(t: TodaySummary, { hour, minute }: WallTime): Stats {
  const range = usePrefs((p) => p.statsRange);
  const { history, failed } = useHistory();
  return useMemo(() => {
    const now = { history, t, hour, minute };
    /* 每次都调：看着「今天」时也记下对得上的那一份，换范围时用得上 */
    const basis = matchedBasis(now);
    const shown = range === 'today' || failed || !basis ? now : basis;
    const span = rangeSpan(range, shown.t.date, shown.history?.firstDate);
    const at = { t: shown.t, hour: shown.hour, minute: shown.minute };
    if (range === 'today')
      return { ...at, range, span, view: shown.t, state: 'ready', history: null };
    if (failed || !basis?.history || !shown.t.date)
      return {
        ...at,
        range,
        span,
        view: zero(),
        state: failed ? 'failed' : 'loading',
        history: null,
      };
    const view = mergeRange(basis.history, basis.t, span);
    return { ...at, range, span, view, state: 'ready', history: basis.history };
  }, [range, t, hour, minute, history, failed]);
}
