import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPace } from './pace.js';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('一秒里最多放行两次，照先后；中止的不占位置，后面的不多等', async () => {
  const pace = createPace(2, 1000);
  const started = performance.now();
  const passed: Array<[string, number]> = [];
  const controller = new AbortController();
  const live = new AbortController().signal;
  const enter = (id: string, signal = live) =>
    pace('甲', signal).then(
      () => passed.push([id, performance.now() - started]),
      () => passed.push([`${id} 中止`, performance.now() - started]),
    );
  void enter('1');
  await vi.advanceTimersByTimeAsync(300);
  void enter('2');
  void enter('3', controller.signal);
  void enter('4');
  void enter('5');
  void enter('6');
  await vi.advanceTimersByTimeAsync(100);
  controller.abort();
  await vi.advanceTimersByTimeAsync(5000);
  void enter('7', controller.signal);
  void enter('8');
  await vi.advanceTimersByTimeAsync(0);

  expect(passed).toEqual([
    ['1', 0],
    ['2', 300],
    ['3 中止', 400],
    ['4', 1000],
    ['5', 1300],
    ['6', 2000],
    ['7 中止', 5400],
    ['8', 5400],
  ]);
});
