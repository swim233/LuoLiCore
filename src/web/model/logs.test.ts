import { beforeEach, describe, expect, it } from 'vitest';
import type { LogsQuery, LogsResponse } from '../../server/types';
import {
  clearReplyLogs,
  loadOlderLogs,
  logs,
  pollLogs,
  reloadLogs,
  resetLogs,
  setLogFilters,
  showReplyLogs,
  toggleLogGroup,
} from './logs';
import { parseLine } from './log-rules';
import { bindApi } from './sync';
import { fakeApi, tick } from './test-kit';

interface Call {
  q: LogsQuery;
  ok(r: Partial<LogsResponse>): void;
  fail(): void;
}
let calls: Call[] = [];

const line = (at: number) => ({ at, line: `line ${at}` });
const ats = () => logs.get().lines.map((l) => l.at);
const last = () => calls.at(-1)!;

beforeEach(() => {
  calls = [];
  resetLogs();
  bindApi(
    fakeApi({
      logs: (q) =>
        new Promise((res, rej) => {
          calls.push({
            q,
            ok: (r) => res({ lines: [], before: null, end: 0, ...r }),
            fail: () => rej(new Error('x')),
          });
        }),
    }).api,
  );
});

async function load(r: Partial<LogsResponse>) {
  void reloadLogs();
  last().ok(r);
  await tick();
}

describe('取日志', () => {
  it('换了筛选重新取，晚到的旧响应不盖新的', async () => {
    void reloadLogs();
    const old = last();
    setLogFilters({ level: 'error' });
    expect(last().q).toEqual({ level: 'error' });
    last().ok({ lines: [line(2)] });
    old.ok({ lines: [line(1)] });
    await tick();
    expect(ats()).toEqual([2]);
  });

  it('找过的范围里没有、还有更早的：接着取', async () => {
    void reloadLogs();
    last().ok({ lines: [], before: 500, end: 900 });
    await tick();
    expect(last().q).toEqual({ before: 500 });
    last().ok({ lines: [line(100)], before: null, end: 500 });
    await tick();
    expect(ats()).toEqual([100]);
    // 取新的从最新那一次看到的地方起
    expect(logs.get().end).toBe(900);
  });

  it('往上翻接在前面；出错以后只有点「重试」才再取', async () => {
    await load({ lines: [line(3)], before: 3, end: 4 });
    void loadOlderLogs();
    last().fail();
    await tick();
    expect(logs.get().older).toBe('error');
    const n = calls.length;
    void loadOlderLogs();
    expect(calls).toHaveLength(n);
    void loadOlderLogs(true);
    last().ok({ lines: [line(1)], before: null });
    await tick();
    expect(ats()).toEqual([1, 3]);
  });

  it('取新的接在后面；取不到时手上的留着；日志被截断过就重新取', async () => {
    await load({ lines: [line(1)], end: 2 });
    void pollLogs();
    expect(last().q).toEqual({ after: 2 });
    last().ok({ lines: [line(2)], end: 3 });
    await tick();
    expect(ats()).toEqual([1, 2]);
    void pollLogs();
    last().fail();
    await tick();
    expect(ats()).toEqual([1, 2]);
    void pollLogs();
    last().ok({ reset: true, end: 1 });
    await tick();
    expect(last().q).toEqual({});
    last().ok({ lines: [line(0)], end: 1 });
    await tick();
    expect(ats()).toEqual([0]);
  });

  it('选了某一天、新的条件还没回来时不取新的', async () => {
    await load({ lines: [line(1)], end: 2 });
    setLogFilters({ date: '2026-12-01' });
    let n = calls.length;
    void pollLogs();
    expect(calls).toHaveLength(n);
    last().ok({ lines: [line(1)], end: 2 });
    await tick();
    n = calls.length;
    void pollLogs();
    expect(calls).toHaveLength(n);
  });

  it('同样的条件再取失败时手上的留着，换了条件失败写读取失败', async () => {
    await load({ lines: [line(1)], end: 2 });
    void reloadLogs();
    last().fail();
    await tick();
    expect([logs.get().load, ats()]).toEqual(['ready', [1]]);
    setLogFilters({ q: 'a' });
    last().fail();
    await tick();
    expect([logs.get().load, ats()]).toEqual(['error', []]);
  });
});

it('只看这次回复：别的筛选清掉，去掉以后恢复', () => {
  setLogFilters({ level: 'warn', routine: true });
  showReplyLogs('r1');
  expect(last().q).toEqual({ replyId: 'r1', routine: true });
  showReplyLogs('r2');
  clearReplyLogs();
  expect(logs.get().replyId).toBeNull();
  expect(last().q).toEqual({ level: 'warn', routine: true });
});

it('合并行点一下展开、再点收起', () => {
  const entries = [1, 2].map((at) => parseLine(line(at)));
  toggleLogGroup(entries, false);
  expect([...logs.get().expanded]).toEqual([1, 2]);
  toggleLogGroup(entries, true);
  expect([...logs.get().expanded]).toEqual([]);
});
