import { describe, expect, it } from 'vitest';
import { buildRows, parseLine } from '../../model/log-rules';
import { NEST_MAX, slotsOf } from './log-rows';

const T0 = new Date(2026, 11, 28, 12).getTime();
const DAY = 86_400_000;

const line = (at: number, time: number | null, over: object = {}) =>
  parseLine({
    at,
    line:
      time === null
        ? '不是 JSON 的一行'
        : JSON.stringify({ level: 30, time: new Date(time).toISOString(), msg: 'm', ...over }),
  });
const fail = (at: number, time: number) => line(at, time, { level: 50, error: '出错了' });

const look = (entries: ReturnType<typeof line>[], o: { complete?: boolean; open?: number } = {}) =>
  slotsOf(
    buildRows(entries, {
      complete: o.complete ?? true,
      anchors: new Set(),
      expanded: new Set(o.open === undefined ? [] : [o.open]),
    }).rows,
  ).map((s) =>
    s.kind === 'day' ? 'day' : `${s.kind}${s.top ? ' top' : ''}${s.bottom ? ' bottom' : ''}`,
  );

describe('日志的各条摆进卡片', () => {
  it('一天一张：每天的头一条、最后一条是卡片的两头，只有一条时两头都是它', () => {
    expect(look([line(1, T0), line(2, T0 + 1), line(3, T0 + 2), line(4, T0 + DAY)])).toEqual([
      'day',
      'line top',
      'line',
      'line bottom',
      'day',
      'line top bottom',
    ]);
  });

  it('更早的还没取完：最上面一天没有日期，照样是一张卡片', () => {
    expect(look([line(1, T0), line(2, T0 + 1)], { complete: false })).toEqual([
      'line top',
      'line bottom',
    ]);
  });

  it('展开的合并行：条数少的并在一条里，多的各占一条', () => {
    const some = [fail(1, T0), fail(2, T0 + 1)];
    expect(look(some, { open: 1 })).toEqual(['day', 'group top bottom']);
    const many = Array.from({ length: NEST_MAX + 1 }, (_, i) => fail(i, T0 + i));
    const shown = look(many, { open: 0 });
    expect(shown).toHaveLength(1 + 1 + many.length);
    expect(shown.slice(0, 3)).toEqual(['day', 'group top', 'line']);
    expect(shown.at(-1)).toBe('line bottom');
  });

  it('没有时间的行算在前一条那一天', () => {
    const slots = slotsOf(
      buildRows([line(1, T0), line(2, null)], {
        complete: true,
        anchors: new Set(),
        expanded: new Set(),
      }).rows,
    );
    expect(slots.at(-1)).toMatchObject({ kind: 'line', day: T0 });
  });
});
