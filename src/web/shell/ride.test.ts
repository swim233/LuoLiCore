import { describe, expect, it } from 'vitest';
import { belowOf, canMove, followOf, leaveAt } from './ride';

/* 只有整页才有的行跟着哪条飞着的走。途中真的怎么挪在浏览器里验 */
const lead = (name: string, top: number, left = 100, width = 80) => ({
  name,
  b: { left, top, width, height: 20 },
});
const at = (top: number, left = 0, width = 300) => ({ left, top, width, height: 20 });
const who = (...a: Parameters<typeof followOf<ReturnType<typeof lead>>>) => {
  const f = followOf(...a);
  return f && [f.a.name, f.b.name, +f.k.toFixed(2)];
};

describe('跟着哪条飞着的走', () => {
  it('没有飞着的：不跟', () => {
    expect(followOf(at(0), [])).toBeNull();
  });

  it('同一行里有：只跟它，左右离得最近的；都在这一行里面时跟最宽的', () => {
    const row = [lead('头像', 0, 40, 30), lead('名字', 0, 90, 120), lead('下一行', 40)];
    expect(who(at(0, 0, 20), row)).toEqual(['头像', '头像', 0]);
    expect(who(at(0), row)).toEqual(['名字', '名字', 0]);
  });

  it('夹在两条中间：离谁近就多跟谁一些', () => {
    const two = [lead('下', 100), lead('上', 0), lead('更上', -60)];
    expect(who(at(50), two)).toEqual(['上', '下', 0.5]);
    expect(who(at(75), two)).toEqual(['上', '下', 0.75]);
  });

  it('只有一边有：跟那一边最近的', () => {
    const two = [lead('远', 0), lead('近', 40)];
    expect(who(at(200), two)).toEqual(['近', '近', 0]);
    expect(who(at(-200), two)).toEqual(['远', '远', 0]);
  });
});

describe('最后一次碰着是走到几成', () => {
  const still = { a: at(0, 100, 50), b: at(0, 100, 50) };

  it('从上面过去：离开的那一刻', () => {
    /* 宽 50 的一块从右边 300 走到左边 0，停着的在 100 到 150：右边缘到 100 时让开 */
    expect(leaveAt({ a: at(0, 300, 50), b: at(0, 0, 50) }, still)).toBeCloseTo(250 / 300);
  });

  it('自己也在走：看两块之间的', () => {
    const both = { a: at(0, 300, 50), b: at(0, 0, 50) };
    const along = { a: at(0, 400, 50), b: at(0, 100, 50) };
    expect(leaveAt(both, along)).toBe(0);
  });

  it('错开的、一路没碰着的，停下来还碰着的：不等', () => {
    expect(leaveAt({ a: at(40, 300, 50), b: at(40, 0, 50) }, still)).toBe(0);
    /* 左右过去的时候上下还没到，上下到了左右已经过去了 */
    expect(leaveAt({ a: at(200, 200, 20), b: at(0, 0, 20) }, still)).toBe(0);
    expect(leaveAt({ a: at(0, 300, 50), b: at(0, 120, 50) }, still)).toBe(0);
  });
});

it('动画会不会让东西挪地方：只改深浅、颜色的不会', () => {
  const frame = ['offset', 'computedOffset', 'easing', 'composite'];
  expect(canMove([...frame, 'opacity', 'backgroundColor', 'boxShadow'])).toBe(false);
  expect(canMove(['background-color'])).toBe(false);
  expect(canMove([...frame, 'opacity', 'transform'])).toBe(true);
  expect(canMove(['grid-template-rows'])).toBe(true);
});

it('紧挨在下面的一行：同一行的都算，更下面的、左右错开的、收着没有高度的不算', () => {
  const rows = [
    lead('同一行', 0),
    { ...lead('收着的', 20), b: { left: 0, top: 20, width: 300, height: 0 } },
    lead('左右错开', 30, 400),
    lead('时间', 40, 0, 50),
    lead('字', 42),
    lead('更下面', 80),
  ];
  expect(belowOf(at(0), rows).map((r) => r.name)).toEqual(['时间', '字']);
  expect(belowOf(at(90), rows)).toEqual([]);
});
