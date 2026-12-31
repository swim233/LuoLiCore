import { describe, expect, it } from 'vitest';
import type { Line } from '../../model/nowModel';
import { roundTail, termItems } from './term-items';

const DAY = 86400e3;
const now = new Date(2026, 11, 9, 15).getTime();
const line = (id: string, kind: Line['kind'], extra: Partial<Line> = {}): Line => ({
  id,
  kind,
  at: now - 3600e3,
  ...extra,
});

describe('终端里排的行', () => {
  it('洛璃说完以后别人的话、任务触发，和用量后面的等待合并，是新的一轮；步骤、同一轮里的话、说到一半中止的状态不是', () => {
    const items = termItems(
      [
        line('u1', 'user'),
        line('t1', 'think'),
        line('l1', 'luoli'),
        line('t2', 'tool'),
        line('l2', 'luoli'),
        line('s', 'stats'),
        line('u2', 'user'),
        line('u3', 'user'),
        line('l3', 'luoli'),
        line('w', 'status'),
        line('l4', 'luoli'),
        line('task', 'status', { task: true }),
        line('l5', 'luoli'),
        line('s2', 'stats'),
        line('wait', 'status'),
      ],
      now,
    );
    expect(items.filter((x) => 'cut' in x).map((x) => x.id)).toEqual(['u2', 'task', 'wait']);
  });

  it('换日的分隔排在那一天第一行的前面，那一行不再另外画线', () => {
    const items = termItems([line('l', 'luoli', { at: now - 2 * DAY }), line('u', 'user')], now);
    expect(items.map((x) => ('day' in x ? 'day' : x.id))).toEqual(['day', 'l', 'day', 'u']);
    expect(items.some((x) => 'cut' in x)).toBe(false);
  });
});

describe('roundTail：停着的卡片从一轮的开头露起，底下垫多高', () => {
  it('离得最近的一轮正好露在最上面；差得太多、内容放得下时不垫', () => {
    /* 内容比视野高 100：贴底时最上面是 100 */
    expect(roundTail([40, 95, 130], 100, 20)).toBe(15);
    expect(roundTail([80], 100, 20)).toBe(0);
    expect(roundTail([20, 200], 100, 20)).toBe(0);
    expect(roundTail([95], 0, 20)).toBe(0);
  });
});
