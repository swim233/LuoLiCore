import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* 「立即重连」：断着才能点；这一次没有结果之前钮不能再点；有结果（连上了、又失败了）就结束，但至少留一会儿，失败得太快钮不会一闪而过。
   状态在模块里：每个用例一份新的 */
async function load() {
  vi.resetModules();
  return import('./link');
}
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('立即重连', () => {
  it('连接没断时点不了；断着时点一次，重连中不能再点', async () => {
    const { beginRetry, link, setLink } = await load();
    expect(beginRetry()).toBe(false);
    setLink('down');
    expect(beginRetry()).toBe(true);
    expect(link.get().retrying).toBe(true);
    expect(beginRetry()).toBe(false);
  });

  it('立刻失败（还是断着）：重连中的状态至少留满一小段时间，然后又能点', async () => {
    const { beginRetry, link, RETRY_HOLD_MS, setLink } = await load();
    setLink('down');
    beginRetry();
    setLink('down');
    vi.advanceTimersByTime(RETRY_HOLD_MS - 100);
    expect(link.get().retrying).toBe(true);
    vi.advanceTimersByTime(101);
    expect(link.get().retrying).toBe(false);
    expect(link.get().phase).toBe('down');
    expect(beginRetry()).toBe(true);
  });

  it('等了一阵才连上：状态马上变成 ready，重连中的状态同时结束', async () => {
    const { beginRetry, link, RETRY_HOLD_MS, setLink } = await load();
    setLink('down');
    beginRetry();
    vi.advanceTimersByTime(RETRY_HOLD_MS + 50);
    setLink('ready');
    expect(link.get()).toEqual({ phase: 'ready', retrying: false });
  });

  it('连上得很快：状态马上变，重连中的状态等满一小段再结束', async () => {
    const { beginRetry, link, RETRY_HOLD_MS, setLink } = await load();
    setLink('down');
    beginRetry();
    setLink('ready');
    expect(link.get().phase).toBe('ready');
    expect(link.get().retrying).toBe(true);
    vi.advanceTimersByTime(RETRY_HOLD_MS + 1);
    expect(link.get().retrying).toBe(false);
  });
});

describe('loadViewOf：手上有没有数据决定显示什么', () => {
  it('取到过：连上、没连上、重连中都显示手上的', async () => {
    const { loadViewOf } = await load();
    for (const phase of ['loading', 'ready', 'down'] as const)
      expect(loadViewOf(phase, true)).toBe('data');
  });
  it('没取到过：第一次的数据在路上是加载中，连不上是读取失败', async () => {
    const { loadViewOf } = await load();
    expect(loadViewOf('loading', false)).toBe('loading');
    expect(loadViewOf('ready', false)).toBe('loading');
    expect(loadViewOf('down', false)).toBe('failed');
  });
});
