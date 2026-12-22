import { useEffect, useState } from 'react';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { devClock } from '../../lib/dev-slot';
import type { TodaySummary } from '../../model/types';
import { clockInZone } from './clock';
import type { WallTime } from './clock';

/* 今日概况的数据：数字来自服务算好的汇总（今天按核心服务的时区，从当天 0 点算起；回复数只算回复，token 是全部模型调用之和）。
   打开时取一次（启动时已经在 db 里），之后服务推「今日概况变了」就换新的；核心服务的时区的日期变了（过了 0 点）由数据源重新取。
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
  },
  conversations: [],
  hours: Array.from({ length: 24 }, () => 0),
  slots: Array.from({ length: 288 }, () => 0),
  tokenHours: Array.from({ length: 24 }, () => ({
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
  })),
});

/** 服务给的今日概况：取到了就有，之后服务推来新的就换（没取到过是 null） */
export function useLiveToday(): TodaySummary | null {
  const [t, setT] = useState<TodaySummary | null>(() => db.today);
  useEffect(() => {
    setT(db.today);
    return bus.on('today:update', () => setT(db.today));
  }, []);
  return t;
}

/* 现在是几点几分：按核心服务的时区（TodaySummary.timeZone，还没取到时退回浏览器的），过了整点、过了 0 点跟着走：每 15 秒看一次钟面，变了才换；
   汇总换了（rev）也马上看一次。时和分放在同一个状态里，整点交接时不会出现「已经 20 点、分钟还是 59」的半拍。
   devClock 是开发模式替身（演示面板选了固定的数据档位时有值），正式构建里始终是 null */
const clockNow = (timeZone: string): WallTime => devClock.now ?? clockInZone(Date.now(), timeZone);
export function useNowClock(timeZone: string, rev: unknown): WallTime {
  const [c, setC] = useState(() => clockNow(timeZone));
  useEffect(() => {
    const tick = () => {
      const n = clockNow(timeZone);
      setC((p) => (p.hour === n.hour && p.minute === n.minute ? p : n));
    };
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [timeZone, rev]);
  return c;
}
