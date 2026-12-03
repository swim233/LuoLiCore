import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from './db';
import {
  checkBrief,
  checkLines,
  checkState,
  descriptionText,
  dueSentence,
  endKind,
  failingCount,
  scheduleLine,
  tasksProblem,
  tasksThumb,
} from './tasks';
import type { TaskMonitor, TaskRow, TodaySummary } from './types';

/* 监听任务在面板上的说法：右边那一小格、展开里的句子、胶囊那句话。时间一律按服务器的时区（这里固定成 UTC，结果不随跑测试的机器变） */
const TZ = 'UTC';
const NOW = Date.parse('2026-11-16T22:00:00Z');

function monitor(over: Partial<TaskMonitor> = {}): TaskMonitor {
  return {
    description: { service: 'qweather', endpoint: 'weather_alert', interval_minutes: 10 },
    line: '每 10 分钟查一次 · 和风天气 · 天气预警',
    trigger: 'new',
    facts: [{ label: '盯的是', text: '和风天气 · 天气预警' }],
    ...over,
  };
}
/** 条件成立的任务；match 不写就是还没有状态 */
function matchMonitor(
  state?: Partial<NonNullable<TaskMonitor['match']>>,
  over: Partial<TaskMonitor> = {},
): TaskMonitor {
  return monitor({
    trigger: 'match',
    ...(state
      ? {
          match: {
            matching: true,
            since: '2026-11-16T20:10:00Z',
            armed: false,
            total: 24,
            matched: 3,
            text: '条件当前成立，自 11-16 20:10 起',
            ...state,
          },
        }
      : {}),
    ...over,
  });
}
function row(id: number, over: Partial<TaskRow> = {}): TaskRow {
  return {
    id,
    ref: `#a${String(id).padStart(5, '0')}`,
    action: '有天气预警就提醒大家',
    scheduleText: '每 10 分钟查一次 · 和风天气 · 天气预警',
    conversation: { id: 'c1', platform: 'telegram', kind: 'group', title: '读书会' },
    schedule: { kind: 'monitor', monitor: {} },
    status: 'active',
    dueCount: 0,
    requestedBy: { name: '小明' },
    createdAt: '2026-11-10T01:00:00Z',
    ...over,
  };
}
function timed(id: number, at: string): TaskRow {
  return row(id, {
    scheduleText: '一次性',
    schedule: { kind: 'once', at },
    nextDueAt: at,
  });
}

describe('监听任务：检查的情况', () => {
  it('查得通：上次检查的时刻；还没查过：什么都没有', () => {
    expect(checkState(monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' }))).toEqual({
      kind: 'ok',
      at: Date.parse('2026-11-16T21:38:00Z'),
    });
    expect(checkState(monitor())).toEqual({ kind: 'never' });
  });

  it('查不到时以 failing 为准，哪怕最近还检查过（那次检查是失败的）', () => {
    const m = monitor({
      lastCheckedAt: '2026-11-16T21:50:00Z',
      lastSuccessAt: '2026-11-16T15:00:00Z',
      failing: { since: '2026-11-16T15:02:00Z', reason: '额度用完了' },
    });
    expect(checkState(m)).toEqual({
      kind: 'failing',
      since: Date.parse('2026-11-16T15:02:00Z'),
      reason: '额度用完了',
    });
  });

  it('右边的小格：今天只写时刻，昨天以前带日期，没执行过写「尚未执行」，执行失败写「执行失败」并在悬停里写从何时起、原因', () => {
    const today = checkBrief(monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' }), TZ, NOW);
    expect(today).toEqual({ kind: 'ok', text: '上次执行 21:38', hint: '上次执行的时间' });
    const yesterday = checkBrief(monitor({ lastCheckedAt: '2026-11-15T21:38:00Z' }), TZ, NOW);
    expect(yesterday.text).toBe('上次执行 昨天 21:38');
    const older = checkBrief(monitor({ lastCheckedAt: '2026-11-12T08:05:00Z' }), TZ, NOW);
    expect(older.text).toBe('上次执行 11-12 08:05');
    expect(checkBrief(monitor(), TZ, NOW)).toMatchObject({
      kind: 'never',
      text: '尚未执行',
      hint: '此任务尚未执行',
    });
    const bad = checkBrief(
      monitor({ failing: { since: '2026-11-16T15:02:00Z', reason: 'HTTP 403：额度用完' } }),
      TZ,
      NOW,
    );
    expect(bad).toEqual({
      kind: 'failing',
      text: '执行失败',
      hint: '自 11-16 15:02 起执行失败：HTTP 403：额度用完',
    });
  });

  it('右边的小格（条件成立的任务）：当前成立是「条件成立」，悬停写服务给的状态', () => {
    const on = matchMonitor({}, { lastCheckedAt: '2026-11-16T21:38:00Z' });
    expect(checkBrief(on, TZ, NOW)).toEqual({
      kind: 'matching',
      text: '条件成立',
      hint: '条件当前成立，自 11-16 20:10 起',
    });
  });

  it('右边的小格（条件成立的任务）：当前不成立照旧写上次执行，悬停换成服务给的状态；还没有状态时照旧', () => {
    const text = '条件当前不成立，自 11-16 21:00 起，连续不成立满 60 分钟后重新待命';
    const off = matchMonitor({ matching: false, text }, { lastCheckedAt: '2026-11-16T21:38:00Z' });
    expect(checkBrief(off, TZ, NOW)).toEqual({ kind: 'ok', text: '上次执行 21:38', hint: text });
    expect(checkBrief(matchMonitor(), TZ, NOW)).toMatchObject({
      kind: 'never',
      text: '尚未执行',
      hint: '此任务尚未执行',
    });
  });

  it('右边的小格（条件成立的任务）：执行失败优先于成立，悬停里加失败前的状态', () => {
    const failing = { since: '2026-11-16T15:02:00Z', reason: 'HTTP 403：额度用完' };
    const tail = '自 11-16 15:02 起执行失败：HTTP 403：额度用完';
    expect(checkBrief(matchMonitor({ matching: true }, { failing }), TZ, NOW)).toEqual({
      kind: 'failing',
      text: '执行失败',
      hint: `执行失败前条件成立 · ${tail}`,
    });
    expect(checkBrief(matchMonitor({ matching: false }, { failing }), TZ, NOW).hint).toBe(
      `执行失败前条件不成立 · ${tail}`,
    );
    expect(checkBrief(matchMonitor(undefined, { failing }), TZ, NOW).hint).toBe(
      `条件状态待下次执行后确定 · ${tail}`,
    );
  });

  it('时间按服务器的时区算，不是浏览器的', () => {
    const m = monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' });
    expect(checkBrief(m, 'Asia/Shanghai', Date.parse('2026-11-17T01:00:00Z')).text).toBe(
      '上次执行 05:38',
    );
  });

  it('展开里「上次执行」那一段（新条目的任务）：正常、尚未执行、执行失败各一行', () => {
    expect(checkLines(monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' }), TZ, NOW)).toEqual([
      { text: '上次执行 11-16 21:38，正常' },
    ]);
    expect(checkLines(monitor(), TZ, NOW)).toEqual([{ text: '尚未执行' }]);
    expect(
      checkLines(
        monitor({ failing: { since: '2026-11-16T15:02:00Z', reason: '连不上' } }),
        TZ,
        NOW,
      ),
    ).toEqual([{ text: '自 11-16 15:02 起执行失败：连不上', failing: true }]);
  });

  it('展开里「上次执行」那一段：最近一次查通时 items 的路径不存在，不写「正常」；正在执行失败时以失败为准', () => {
    const missing = monitor({ lastCheckedAt: '2026-11-16T12:10:00Z', itemsMissing: true });
    expect(checkLines(missing, TZ, NOW)).toEqual([
      { text: '上次执行 11-16 12:10，items 的路径在返回数据中不存在，按 0 条处理' },
    ]);
    const failing = monitor({
      itemsMissing: true,
      failing: { since: '2026-11-16T15:02:00Z', reason: '连不上' },
    });
    expect(checkLines(failing, TZ, NOW)).toEqual([
      { text: '自 11-16 15:02 起执行失败：连不上', failing: true },
    ]);
  });

  it('展开里（条件成立的任务）：有状态时写服务给的那句话，加上次执行取到几条、几条符合', () => {
    const m = matchMonitor({}, { lastCheckedAt: '2026-11-16T21:40:00Z' });
    expect(checkLines(m, TZ, NOW)).toEqual([
      { text: '条件当前成立，自 11-16 20:10 起' },
      { text: '上次执行 11-16 21:40，24 条中 3 条符合' },
    ]);
    const missing = matchMonitor(
      { matching: false, total: 0, matched: 0, text: '条件当前不成立，自 11-16 21:00 起' },
      { lastCheckedAt: '2026-11-16T21:40:00Z', itemsMissing: true },
    );
    expect(checkLines(missing, TZ, NOW)).toEqual([
      { text: '条件当前不成立，自 11-16 21:00 起' },
      { text: '上次执行 11-16 21:40，items 的路径在返回数据中不存在，按 0 条处理' },
    ]);
  });

  it('展开里（条件成立的任务）：执行失败时先写失败前的状态，再写失败的情况；没有状态时写待确定', () => {
    const failing = { since: '2026-11-16T15:02:00Z', reason: '连不上' };
    const fail = { text: '自 11-16 15:02 起执行失败：连不上', failing: true };
    expect(checkLines(matchMonitor({ matching: true }, { failing }), TZ, NOW)).toEqual([
      { text: '执行失败前条件成立' },
      fail,
    ]);
    expect(checkLines(matchMonitor({ matching: false }, { failing }), TZ, NOW)).toEqual([
      { text: '执行失败前条件不成立' },
      fail,
    ]);
    expect(checkLines(matchMonitor(undefined, { failing }), TZ, NOW)).toEqual([
      { text: '条件状态待下次执行后确定' },
      fail,
    ]);
  });

  it('展开里（条件成立的任务）：没有状态、没在执行失败时只有一行待确定', () => {
    expect(checkLines(matchMonitor(), TZ, NOW)).toEqual([{ text: '条件状态待下次执行后确定' }]);
  });

  it('到点的次数：没到过点时没有这一句，到过的写次数和上次', () => {
    expect(dueSentence(row(1), TZ, NOW)).toBeNull();
    expect(dueSentence(row(1, { dueCount: 3, lastDueAt: '2026-11-16T20:10:00Z' }), TZ, NOW)).toBe(
      '触发 3 次，上次触发 11-16 20:10',
    );
    expect(dueSentence(row(1, { dueCount: 2 }), TZ, NOW)).toBe('触发 2 次');
  });

  it('描述原文：排好版的 JSON', () => {
    expect(descriptionText(monitor({ description: { a: 1, b: ['x'] } }))).toBe(
      '{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}',
    );
  });
});

describe('任务部件的胶囊', () => {
  const put = (...rows: TaskRow[]) => {
    db.today = { timeZone: TZ } as TodaySummary;
    db.tasks = new Map(rows.map((r) => [r.id, r]));
    db.taskLoad = { state: 'ready' };
  };
  beforeEach(() => db.reset());
  afterEach(() => db.reset());

  it('没有监听任务出问题时，句子后面没有那一段', () => {
    put(timed(1, '2026-11-17T01:00:00Z'), timed(2, '2026-11-18T01:00:00Z'));
    expect(tasksThumb(NOW)).toBe('当前有 2 个任务 · 下一个 11-17 01:00');
  });

  it('有执行失败的监听任务时，后面加「 · 1 个执行失败」', () => {
    put(
      timed(1, '2026-11-16T23:00:00Z'),
      row(2, { monitor: monitor({ failing: { since: '2026-11-16T15:02:00Z', reason: 'x' } }) }),
      row(3, { monitor: monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' }) }),
    );
    expect(tasksThumb(NOW)).toMatch(/^当前有 3 个任务 · 下一个 \d\d:\d\d · 1 个执行失败$/);
  });

  it('只有监听任务（没有下次触发的时间）时，也能带上执行失败的个数', () => {
    put(
      row(1, { monitor: monitor({ failing: { since: '2026-11-16T15:02:00Z', reason: 'x' } }) }),
      row(2, { monitor: monitor({ failing: { since: '2026-11-16T16:00:00Z', reason: 'y' } }) }),
    );
    expect(tasksThumb(NOW)).toBe('当前有 2 个任务 · 2 个执行失败');
  });

  it('没有任务时写「当前没有任务」；只有监听任务、都执行正常时，句子里没有下一个时刻也没有失败那一段', () => {
    put();
    expect(tasksThumb(NOW)).toBe('当前没有任务');
    put(row(1, { monitor: monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' }) }));
    expect(tasksThumb(NOW)).toBe('当前有 1 个任务');
  });

  it('已经结束的监听任务不算执行失败', () => {
    const ended = row(1, {
      status: 'cancelled',
      endedAt: '2026-11-16T10:00:00Z',
      monitor: monitor({ failing: { since: '2026-11-16T09:00:00Z', reason: 'x' } }),
    });
    expect(failingCount([ended])).toBe(0);
    put(ended, timed(2, '2026-11-17T01:00:00Z'));
    expect(tasksThumb(NOW)).toBe('当前有 1 个任务 · 下一个 11-17 01:00');
  });
});

describe('任务怎么结束的', () => {
  it('监听任务 done 一律是已完成（过了截止日期），一次都没触发过也不算超时', () => {
    expect(endKind(row(1, { status: 'done', dueCount: 0 }))).toBe('done');
    expect(
      endKind(row(2, { status: 'done', dueCount: 3, lastDueAt: '2026-11-16T20:10:00Z' })),
    ).toBe('done');
  });

  it('一次性任务：没触发过就结束的是超时，触发过的是已完成', () => {
    const at = '2026-11-10T01:00:00Z';
    expect(endKind({ ...timed(1, at), status: 'done', dueCount: 0 })).toBe('missed');
    expect(endKind({ ...timed(2, at), status: 'done', dueCount: 1, lastDueAt: at })).toBe('done');
  });

  it('取消的就是已取消，进行中的没有结束的说法', () => {
    expect(endKind(row(1, { status: 'cancelled' }))).toBe('cancelled');
    expect(endKind(row(2))).toBeNull();
  });
});

describe('任务行的周期和取任务出错的说法', () => {
  beforeEach(() => db.reset());
  afterEach(() => db.reset());

  it('一次性任务写成「一次性 · 时刻」，周期的用服务给的那句话', () => {
    expect(scheduleLine(timed(1, '2026-11-10T01:00:00Z'), TZ)).toBe('一次性 · 11-10 01:00');
    expect(
      scheduleLine(row(2, { scheduleText: '每 10 分钟执行一次 · 和风天气 · 天气预警' }), TZ),
    ).toBe('每 10 分钟执行一次 · 和风天气 · 天气预警');
  });

  it('取任务失败：404 说服务版本旧，别的错误说获取时出错并带原因', () => {
    db.taskLoad = { state: 'error', status: 404, message: '没有这个接口' };
    expect(tasksProblem()).toEqual({ title: '核心服务版本过旧，请重启服务' });
    db.taskLoad = { state: 'error', status: 500, message: '请求失败（HTTP 500）' };
    expect(tasksProblem()).toEqual({ title: '获取任务时出错', detail: '请求失败（HTTP 500）' });
  });
});
