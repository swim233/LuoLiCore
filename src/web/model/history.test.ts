import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import { applyReset, applyResync, applyToday, bindApi, loadHistory } from './sync';
import type { StatsHistory, TodaySummary } from './types';

/* 过去各天的汇总什么时候取 */
const today = (callsBeforeToday: number, date = '2026-12-22', timeZone = 'UTC') =>
  ({ date, timeZone, callsBeforeToday }) as TodaySummary;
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
/** 下一次请求挂着不回，返回让它失败的函数 */
function hang() {
  let fail!: () => void;
  statsHistory.mockImplementationOnce(
    () => new Promise((_, reject) => (fail = () => reject(new Error('断了')))),
  );
  return () => fail();
}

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

  it('请求在路上时重连过：它失败不算数，马上重新取，中间不写读取失败', async () => {
    const fail = hang();
    applyReset([], today(1));
    applyResync([], today(1));
    applyResync([], today(1));
    const failedSeen: boolean[] = [];
    const off = bus.on('history:update', () => failedSeen.push(db.historyFailed));
    fail();
    await flush();
    off();
    expect(statsHistory).toHaveBeenCalledTimes(2);
    expect(failedSeen).not.toContain(true);
    expect(db.historyFailed).toBe(false);
    expect(db.history?.callsBeforeToday).toBe(1);
  });

  it('重新取的这一次又失败、期间没有再重连：写读取失败，不再自己取', async () => {
    const fail = hang();
    statsHistory.mockRejectedValue(new Error('500'));
    applyReset([], today(1));
    applyResync([], today(1));
    fail();
    await flush();
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(2);
    expect(db.historyFailed).toBe(true);
    applyToday(today(1));
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(2);
  });

  it('重连过的那次失败时，手上的历史已经对得上：不多取', async () => {
    applyReset([], today(1));
    await flush();
    const fail = hang();
    /* 时区改了又改回来，改过去时发的请求还在路上 */
    applyToday(today(1, '2026-12-22', 'Asia/Tokyo'));
    applyToday(today(1));
    applyResync([], today(1));
    fail();
    await flush();
    expect(statsHistory).toHaveBeenCalledTimes(2);
    expect(db.historyFailed).toBe(false);
    expect(db.history?.timeZone).toBe('UTC');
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
