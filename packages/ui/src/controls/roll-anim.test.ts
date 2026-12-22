import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoll, ROLL_MS, rollTo, rollValue, runRoll } from './roll-anim';
import type { RollNode } from './roll-anim';

/* 数字滚动的动画：用假的计时器和假的节点（不需要 DOM）走一遍 */
function fakeNode(): RollNode {
  return { textContent: '' };
}
const fmt = (n: number) => String(Math.round(n));

beforeEach(() => {
  /* node 里没有 requestAnimationFrame：用 16 毫秒的计时器顶（时间戳取假的 performance.now），和浏览器里一帧一帧的样子一样 */
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) =>
    setTimeout(() => fn(performance.now()), 16),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('rollValue', () => {
  it('起点是 from，终点是 to，中间走的是 EASE_OUT（起步快）', () => {
    expect(rollValue(0, 100, 0)).toBe(0);
    expect(rollValue(0, 100, ROLL_MS)).toBe(100);
    expect(rollValue(0, 100, ROLL_MS / 2)).toBeGreaterThan(90);
    expect(rollValue(100, 0, ROLL_MS / 2)).toBeLessThan(10);
  });
});

describe('runRoll', () => {
  it('一路走到终点，每帧都有 onValue', () => {
    const node = fakeNode();
    const seen: number[] = [];
    runRoll(node, 0, 1000, fmt, (n) => seen.push(n));
    vi.advanceTimersByTime(ROLL_MS / 2);
    const mid = Number(node.textContent);
    expect(mid).toBeGreaterThan(500);
    expect(mid).toBeLessThan(1000);
    vi.advanceTimersByTime(ROLL_MS);
    expect(node.textContent).toBe('1000');
    expect(seen.at(-1)).toBe(1000);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
  });
  it('往小滚也行：从大数一路降到小数', () => {
    const node = fakeNode();
    runRoll(node, 500, 0, fmt, () => {});
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(node.textContent).toBe('0');
  });
  it('停掉：不再写字', () => {
    const node = fakeNode();
    const stop = runRoll(node, 0, 1000, fmt, () => {});
    vi.advanceTimersByTime(300);
    const frozen = node.textContent;
    stop();
    vi.advanceTimersByTime(ROLL_MS * 2);
    expect(node.textContent).toBe(frozen);
  });
  it('中途换值：从停下的那个数接着滚（调用方用 onValue 记着当前数）', () => {
    const node = fakeNode();
    let cur = 0;
    const stop = runRoll(node, 0, 1000, fmt, (n) => (cur = n));
    vi.advanceTimersByTime(200);
    stop();
    const from = cur;
    expect(from).toBeGreaterThan(0);
    expect(from).toBeLessThan(1000);
    runRoll(node, from, 0, fmt, (n) => (cur = n));
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(cur).toBe(0);
    expect(node.textContent).toBe('0');
  });
});

describe('rollTo', () => {
  it('动画开着、值变了：滚过去（和 runRoll 一样），返回停掉的函数', () => {
    const node = fakeNode();
    const stop = rollTo(node, 0, 1000, fmt, true, () => {});
    expect(stop).toBeTypeOf('function');
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(node.textContent).toBe('1000');
  });
  it('动画关着：直接到新值，没有计时器', () => {
    const node = fakeNode();
    let cur = 0;
    const stop = rollTo(node, 0, 1000, fmt, false, (n) => (cur = n));
    expect(stop).toBeUndefined();
    expect(node.textContent).toBe('1000');
    expect(cur).toBe(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('赶在第一帧之前又变回显示着的数（0→100→0）：前一次停掉，这一次不滚', () => {
    const node = fakeNode();
    node.textContent = '0';
    let cur = 0;
    const stopFirst = runRoll(node, 0, 100, fmt, (n) => (cur = n)); // 0→100 开始，一帧还没走
    stopFirst(); // effect 的清理
    const stop = rollTo(node, cur, 0, fmt, true, (n) => (cur = n)); // 值变回 0
    expect(stop).toBeUndefined();
    expect(node.textContent).toBe('0');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(ROLL_MS * 2);
    expect(node.textContent).toBe('0');
  });
});

/* 数字滚动的现场（Roll 组件每次渲染把 value、fmt 交给它）：换格式的几种情形 */
function countingNode() {
  let text = '';
  let writes = 0;
  const node: RollNode & { readonly writes: number } = {
    get textContent() {
      return text;
    },
    set textContent(v: string | null) {
      text = v ?? '';
      writes += 1;
    },
    get writes() {
      return writes;
    },
  };
  return node;
}
const thousands = (n: number) => Math.round(n).toLocaleString('zh-CN');
const percent = (n: number) => `${n.toFixed(1)}%`;

describe('createRoll', () => {
  it('show：直接显示，不滚；to：滚过去', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(1280);
    expect(node.textContent).toBe('1,280');
    expect(vi.getTimerCount()).toBe(0);
    const stop = roll.to(5000, true);
    expect(stop).toBeTypeOf('function');
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(node.textContent).toBe('5,000');
  });

  it('先挂上 0、之后再给真值：从 0 滚上来（面板里数据统计的用法）', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(0);
    expect(node.textContent).toBe('0');
    roll.to(1280, true);
    vi.advanceTimersByTime(ROLL_MS / 3);
    const mid = Number(node.textContent!.replace(/,/g, ''));
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1280);
    vi.advanceTimersByTime(ROLL_MS);
    expect(node.textContent).toBe('1,280');
  });

  it('关动画、或值没变：直接到位，不滚', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(10);
    expect(roll.to(2000, false)).toBeUndefined();
    expect(node.textContent).toBe('2,000');
    expect(roll.to(2000, true)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('只换格式、数值不变：reformat 马上按新格式重写显示着的数，不滚', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(1280);
    roll.setFormat(percent);
    roll.reformat();
    expect(node.textContent).toBe('1280.0%');
    expect(vi.getTimerCount()).toBe(0);
    roll.setFormat(thousands);
    roll.reformat();
    expect(node.textContent).toBe('1,280');
  });

  it('每次渲染都传一个新函数、写出来的字一样：什么都不写、不起滚动（空闲时和滚动中都一样）', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat((n) => thousands(n));
    roll.show(1280);
    const writes = node.writes;
    for (let i = 0; i < 20; i++) {
      roll.setFormat((n) => thousands(n));
      roll.reformat();
    }
    expect(node.writes).toBe(writes);
    expect(vi.getTimerCount()).toBe(0);
    /* 滚动中：同样，没有新起的滚动（计时器还是那一个下一帧） */
    roll.to(9000, true);
    vi.advanceTimersByTime(200);
    const timers = vi.getTimerCount();
    const writesMid = node.writes;
    for (let i = 0; i < 20; i++) {
      roll.setFormat((n) => thousands(n));
      roll.reformat();
    }
    expect(node.writes).toBe(writesMid);
    expect(vi.getTimerCount()).toBe(timers);
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(node.textContent).toBe('9,000');
  });

  it('滚到一半换格式：显示的数马上改成新格式，接着往前滚，之后每一帧用新的格式，终点按新格式写', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(0);
    roll.to(1000, true);
    vi.advanceTimersByTime(300);
    expect(node.textContent).not.toContain('%');
    const before = parseFloat(node.textContent!.replace(/,/g, ''));
    roll.setFormat(percent);
    roll.reformat();
    expect(node.textContent).toMatch(/^\d+\.\d%$/);
    expect(parseFloat(node.textContent!)).toBeCloseTo(before, -1);
    vi.advanceTimersByTime(48);
    expect(node.textContent).toMatch(/^\d+\.\d%$/);
    expect(parseFloat(node.textContent!)).toBeGreaterThan(before);
    vi.advanceTimersByTime(ROLL_MS);
    expect(node.textContent).toBe('1000.0%');
  });

  it('滚完以后换格式：按终点的数马上重写', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(0);
    roll.to(1000, true);
    vi.advanceTimersByTime(ROLL_MS + 50);
    roll.setFormat(percent);
    roll.reformat();
    expect(node.textContent).toBe('1000.0%');
  });

  it('中途值又变了：停掉前一次，从当前数接着滚，接着滚的也用最新的格式', () => {
    const node = countingNode();
    const roll = createRoll(node);
    roll.setFormat(thousands);
    roll.show(0);
    const stop = roll.to(1000, true)!;
    vi.advanceTimersByTime(200);
    stop();
    roll.setFormat(percent);
    roll.to(0, true);
    vi.advanceTimersByTime(ROLL_MS + 50);
    expect(node.textContent).toBe('0.0%');
  });
});
