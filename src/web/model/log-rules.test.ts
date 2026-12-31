import { describe, expect, it } from 'vitest';
import {
  NO_FILTERS,
  buildRows,
  dayOptions,
  dayTitle,
  parseLine,
  queryOf,
  untilOfDay,
} from './log-rules';
import type { LogEntry, LogRow } from './log-rules';

const at = (h: number, m = 0, s = 0, day = 10) => new Date(2026, 11, day, h, m, s).toISOString();
let pos = 0;
const entry = (fields: object): LogEntry =>
  parseLine({
    at: (pos += 100),
    line: JSON.stringify({ level: 30, time: at(12), pid: 1, host: 'h', ...fields }),
  });
const warn = (fields: object = {}) =>
  entry({ level: 40, msg: 'chat.warn', error: 'boom', ...fields });

describe('合并连着的相同警告和错误', () => {
  const none = new Set<number>();
  const build = (entries: LogEntry[], o: Partial<Parameters<typeof buildRows>[1]> = {}) =>
    buildRows(entries, { complete: false, anchors: none, expanded: none, ...o });
  const kinds = (rows: LogRow[]) =>
    rows.map((r) => (r.kind === 'group' ? `group×${r.entries.length}` : r.kind));

  it('事件名、原因、会话都一样的才并；普通级别的不并', () => {
    const list = [
      warn(),
      warn(),
      warn({ error: 'other' }),
      warn({ conversationId: 'c1' }),
      warn({ conversationId: 'c2' }),
      entry({ msg: 'tool.end' }),
      entry({ msg: 'tool.end' }),
    ];
    expect(kinds(build(list).rows)).toEqual(['group×2', 'line', 'line', 'line', 'line', 'line']);
  });

  it('换日的地方分开并放日期；取完了才在最上面放日期和「已到最早的日志」', () => {
    const list = [warn({ time: at(23, 59, 0, 9) }), warn({ time: at(0, 1, 0, 10) })];
    expect(kinds(build(list).rows)).toEqual(['line', 'day', 'line']);
    expect(kinds(build(list, { complete: true }).rows)).toEqual([
      'end',
      'day',
      'line',
      'day',
      'line',
    ]);
  });
});

describe('筛选换成查询条件', () => {
  it('默认什么都不带；选了某天只要第二天零点以前的', () => {
    expect(queryOf(NO_FILTERS, null)).toEqual({});
    expect(
      queryOf(
        { level: 'warn', conversationId: 'c1', date: '2026-12-31', q: ' 429 ', routine: true },
        null,
      ),
    ).toEqual({
      level: 'warn',
      conversationId: 'c1',
      until: new Date(2027, 0, 1).toISOString(),
      q: '429',
      routine: true,
    });
    expect(untilOfDay('2026-12-10')).toBe(new Date(2026, 11, 11).toISOString());
  });
});

describe('日期的写法', () => {
  const now = new Date(2026, 0, 2, 16).getTime();

  it('一天的标题带周几，跨年的带年份', () => {
    expect(dayTitle(new Date(2026, 0, 2, 9).getTime(), now)).toBe('01-02 周五');
    expect(dayTitle(new Date(2025, 11, 31, 9).getTime(), now)).toBe('2025-12-31 周三');
  });

  it('下拉里最近两天写今天、昨天，再往前写周几', () => {
    const labels = dayOptions(new Date(2025, 11, 31, 9).toISOString(), now).map((o) => o.label);
    expect(labels).toEqual(['01-02 今天', '01-01 昨天', '2025-12-31 周三']);
  });
});
