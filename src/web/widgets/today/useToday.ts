import { useEffect, useState } from 'react';
import { bus } from '../../model/bus';
import { db } from '../../model/db';
import { devClock } from '../../lib/dev-slot';
import { useLinkPhase } from '../../model/link';
import type { TodaySummary } from '../../model/types';
import type { WidgetHandle } from '../types';
import { hourInZone } from './clock';

/* 今日概况的数据：数字来自服务算好的汇总（今天按服务器的时区，从当天 0 点算起；回复数只算回复，token 是回复加摘要）。
   打开时取一次（启动时已经在 db 里），之后服务推「今日概况变了」就换新的；服务器的日期变了（过了 0 点）由数据源重新取。 */
const zero = (): TodaySummary => ({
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
  },
  conversations: [],
  hours: Array.from({ length: 24 }, () => 0),
});

/* 现在是几点：按服务器的时区（TodaySummary.timeZone，还没取到时退回浏览器的），过了整点、过了 0 点跟着走：每 15 秒看一次钟面，变了才换；
   汇总换了（rev）也马上看一次。devClock 是开发模式替身（演示面板选了固定的数据档位时有值），正式构建里始终是 null */
const clockHour = (timeZone: string) => devClock.hour ?? hourInZone(Date.now(), timeZone);
function useNowHour(timeZone: string, rev: unknown) {
  const [h, setH] = useState(() => clockHour(timeZone));
  useEffect(() => {
    const tick = () => setH(clockHour(timeZone));
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, [timeZone, rev]);
  return h;
}

/** 汇总、现在几点、连接的状态、数字放进去了没有（landed）。打开 80 ms 后放进数字，数字从 0 滚上来；之后每次服务推来新的汇总就换。
    这个部件自己正在形变（打开全屏）时，形变期间看到的是挂上那一刻的画面，数字要等形变结束再放，用户才看得到从 0 滚完的整段；
    等的时候服务推来新的汇总不用记：放进去的那一刻读的就是最新的（db.today） */
export function useToday(handle: WidgetHandle) {
  const phase = useLinkPhase();
  const [t, setT] = useState<TodaySummary>(zero);
  const [landed, setLanded] = useState(false);
  const nowHour = useNowHour(t.timeZone, t);
  useEffect(() => {
    let arrived = false; // effect 里自己用的；画面用的是上面的 landed
    let offMorph: (() => void) | undefined;
    const take = () => {
      if (db.today) setT(db.today);
    };
    const timer = setTimeout(() => {
      offMorph = handle.afterMorph(() => {
        arrived = true;
        take();
        setLanded(true);
      });
    }, 80);
    const off = bus.on('today:update', () => arrived && take());
    return () => {
      clearTimeout(timer);
      offMorph?.();
      off();
    };
  }, []);
  return { phase, t, nowHour, landed, ready: !!db.today || phase !== 'loading' };
}
