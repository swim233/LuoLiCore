import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoll, ROLL_MS, runRoll } from './roll-anim';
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
});

describe('createRoll', () => {
  it('值又变了：从此刻显示着的数接着滚，不从头来', () => {
    const node = fakeNode();
    const roll = createRoll(node);
    roll.setFormat(fmt);
    roll.show(500);
    roll.to(1000, true);
    vi.advanceTimersByTime(16);
    expect(Number(node.textContent)).toBeGreaterThanOrEqual(500);
    vi.advanceTimersByTime(ROLL_MS);
    // 滚完以后再变，从 1000 起
    roll.to(1010, true);
    vi.advanceTimersByTime(16);
    expect(Number(node.textContent)).toBeGreaterThanOrEqual(1000);
    vi.advanceTimersByTime(ROLL_MS);
    expect(node.textContent).toBe('1010');
  });
});
