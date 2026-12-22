import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api } from './api';
import { db } from './db';
import { applyReset, applyToday, bindApi, loadHistory } from './sync';
import type { StatsHistory, TodaySummary } from './types';

/* 过去各天的汇总什么时候取 */
const today = (callsBeforeToday: number, date = '2026-12-22') =>
  ({ date, timeZone: 'UTC', callsBeforeToday }) as TodaySummary;
const history = (t: TodaySummary) =>
  ({
    date: t.date,
    timeZone: t.timeZone,
    callsBeforeToday: t.callsBeforeToday,
    conversations: [],
    days: [],
  }) as StatsHistory;

const statsHistory = vi.fn<Api['statsHistory']>();
/** 让请求的回调跑完 */
const flush = () => new Promise((r) => setTimeout(r, 0));
const serve = () => statsHistory.mockImplementation(async () => history(db.today!));

describe('历史的读取', () => {
  beforeEach(() => {
    statsHistory.mockReset();
    serve();
    bindApi({ statsHistory } as unknown as Api);
  });

  it('连上以后取一次；今天那份对得上时不再取', async () => {
    applyReset([], today(1));
    await flush();
    applyToday(today(1));
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(1);
    expect(db.history?.callsBeforeToday).toBe(1);
  });

  it('日期、0 点以前的调用次数变了就重新取，新的到之前旧的还在', async () => {
    applyReset([], today(1));
    await flush();
    applyToday(today(2));
    expect(db.history?.callsBeforeToday).toBe(1);
    await flush();
    applyToday(today(2, '2026-12-23'));
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(3);
    expect(db.history?.date).toBe('2026-12-23');
  });

  it('取不到时记下来，同一组值不反复试；重试成功后恢复', async () => {
    statsHistory.mockRejectedValue(new Error('500'));
    applyReset([], today(1));
    await flush();
    expect(db.historyFailed).toBe(true);
    applyToday(today(1));
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(1);
    serve();
    await loadHistory();
    expect(db.historyFailed).toBe(false);
    expect(db.history?.callsBeforeToday).toBe(1);
  });

  it('取的途中整批换了数据：旧的结果不要，重新取', async () => {
    let finish!: (h: StatsHistory) => void;
    statsHistory.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    applyReset([], today(1));
    applyReset([], today(7));
    finish(history(today(1)));
    await flush();
    await flush();
    expect(db.history?.callsBeforeToday).toBe(7);
  });
});
