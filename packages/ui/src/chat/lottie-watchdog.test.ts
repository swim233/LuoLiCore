import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWatchdog,
  MAX_MISSES,
  PING_EVERY,
  RECENT_FRAMES,
  SLOW_FRAME,
  SLOW_FRAMES,
  slowFrames,
} from './lottie-watchdog';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** answers 为真时每一问当场应答 */
function setup() {
  const state = { answers: true, pings: [] as number[], stuck: 0 };
  const dog = createWatchdog(
    (id) => {
      state.pings.push(id);
      if (state.answers) queueMicrotask(() => dog.pong(id));
    },
    () => state.stuck++,
  );
  const wait = (ticks: number) => vi.advanceTimersByTimeAsync(ticks * PING_EVERY);
  return { dog, state, wait };
}

describe('createWatchdog', () => {
  it('一直应答就不算卡死', async () => {
    const { dog, state, wait } = setup();
    dog.set('watch');
    await wait(60);
    expect(state.stuck).toBe(0);
    expect(state.pings.length).toBe(60);
  });
  it('连着几次不应答算卡死，只报一次，不再问', async () => {
    const { dog, state, wait } = setup();
    state.answers = false;
    dog.set('watch');
    await wait(MAX_MISSES);
    expect(state.stuck).toBe(0);
    await wait(30);
    expect(state.stuck).toBe(1);
    expect(state.pings).toHaveLength(1);
  });
  it('晚到的应答让账清零', async () => {
    const { dog, state, wait } = setup();
    state.answers = false;
    dog.set('watch');
    for (let i = 0; i < 5; i++) {
      await wait(MAX_MISSES - 1);
      dog.pong(state.pings.at(-1)!);
    }
    expect(state.stuck).toBe(0);
  });
  it('停下以后应答一次就不再问', async () => {
    const { dog, state, wait } = setup();
    dog.set('watch');
    await wait(3);
    dog.set('idle');
    await wait(30);
    dog.set('idle');
    await wait(30);
    expect(state.pings).toHaveLength(4);
  });
  it('停下的消息没被处理（卡着）照样算卡死，停下之前那一问的应答不算', async () => {
    const { dog, state, wait } = setup();
    state.answers = false;
    dog.set('watch');
    await wait(1);
    dog.set('idle');
    dog.pong(state.pings[0]!);
    await wait(MAX_MISSES);
    expect(state.stuck).toBe(1);
  });
  it('后台不问，回来以后重新计', async () => {
    const { dog, state, wait } = setup();
    state.answers = false;
    dog.set('watch');
    await wait(MAX_MISSES - 1);
    dog.set('stop');
    await wait(100);
    expect(state.pings).toHaveLength(1);
    dog.set('watch');
    await wait(MAX_MISSES);
    expect(state.stuck).toBe(0);
    await wait(1);
    expect(state.stuck).toBe(1);
  });
});

describe('slowFrames', () => {
  const feed = (times: number[]) => {
    const slow = slowFrames();
    return times.map(slow).some(Boolean);
  };
  const many = (n: number, ms: number) => Array.from({ length: n }, () => ms);
  const slow = (n: number) => many(n, SLOW_FRAME + 1);
  it('够数才算', () => {
    expect(feed(slow(SLOW_FRAMES - 1))).toBe(false);
    expect(feed(slow(SLOW_FRAMES))).toBe(true);
  });
  it('夹着几帧快的也算', () => {
    expect(feed([...slow(3), 1, ...slow(2), 1, 1, ...slow(2)])).toBe(true);
  });
  it('只看最近几帧，偶尔慢的不算', () => {
    const calm = [...slow(SLOW_FRAMES - 1), ...many(RECENT_FRAMES - SLOW_FRAMES + 1, 30)];
    expect(feed([...calm, ...calm, ...calm])).toBe(false);
  });
  it('没超过线的不算', () => {
    expect(feed(many(100, SLOW_FRAME))).toBe(false);
  });
});
