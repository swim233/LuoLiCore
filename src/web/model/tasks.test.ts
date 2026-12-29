import { describe, expect, it } from 'vitest';
import { checkBrief, checkLines, checkState, endKind } from './tasks';
import type { TaskMonitor, TaskRow } from './types';

/* 监听任务在面板上的说法：右边那一小格、展开里的句子。时间一律按核心服务的时区（这里固定成 UTC，结果不随跑测试的机器变） */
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

  it('右边的小格（条件成立的任务）：当前成立是「条件成立」，悬停写服务给的状态', () => {
    const on = matchMonitor({}, { lastCheckedAt: '2026-11-16T21:38:00Z' });
    expect(checkBrief(on, TZ, NOW)).toEqual({
      kind: 'matching',
      text: '条件成立',
      hint: '条件当前成立，自 11-16 20:10 起',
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

  it('时间按核心服务的时区算，不是浏览器的', () => {
    const m = monitor({ lastCheckedAt: '2026-11-16T21:38:00Z' });
    expect(checkBrief(m, 'Asia/Shanghai', Date.parse('2026-11-17T01:00:00Z')).text).toBe(
      '上次执行 05:38',
    );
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
});

describe('任务怎么结束的', () => {
  it('一次性任务：没触发过就结束的是超时，触发过的是已完成', () => {
    const at = '2026-11-10T01:00:00Z';
    expect(endKind({ ...timed(1, at), status: 'done', dueCount: 0 })).toBe('missed');
    expect(endKind({ ...timed(2, at), status: 'done', dueCount: 1, lastDueAt: at })).toBe('done');
  });
});
