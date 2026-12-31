import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WidgetDef } from '../widgets/types';
import { closeFull, hasLanded, openFull, resetFull } from './actions';
import { registerWidget } from './desk';

/* 整页长开的路上点空处不收回，停稳以后才收：这里只看「停稳了没有」什么时候算、什么时候不算 */

// 形变要浏览器，这里换成假的：rest 是它停稳时叫的
const morph = vi.hoisted(() => ({ busy: false, rest: (() => {}) as (open: boolean) => void }));
vi.mock('../shell/morph', () => {
  const go = () => void (morph.busy = true);
  return {
    morphOpen: go,
    morphReopen: go,
    morphSwap: go,
    morphClose: go,
    morphReset: () => void (morph.busy = false),
    motionBusy: () => morph.busy,
    setOnRest: (fn: typeof morph.rest) => void (morph.rest = fn),
    sourceOf: () => null,
    viewSize: () => ({ width: 0, height: 0 }),
  };
});
const stop = (open: boolean) => {
  morph.busy = false;
  morph.rest(open);
};

beforeEach(() => {
  vi.stubGlobal('document', {
    hidden: true,
    activeElement: null,
    body: { classList: { add() {}, remove() {} } },
    getElementById: () => null,
  });
  for (const id of ['stats', 'tasks']) registerWidget({ id, name: id } as unknown as WidgetDef);
});
afterEach(() => {
  resetFull();
  vi.unstubAllGlobals();
});

it('长开的路上不算，停稳了才算；换页还算', () => {
  openFull('stats');
  expect(hasLanded()).toBe(false);
  stop(true);
  expect(hasLanded()).toBe(true);
  openFull('tasks');
  expect(hasLanded()).toBe(true);
});

it('路上换了一页，等到停稳才算', () => {
  openFull('stats');
  openFull('tasks');
  expect(hasLanded()).toBe(false);
  stop(true);
  expect(hasLanded()).toBe(true);
});

it('一开始收回就不算；半路掉头，重新停稳才算', () => {
  openFull('stats');
  stop(true);
  void closeFull();
  expect(hasLanded()).toBe(false);
  openFull('stats');
  expect(hasLanded()).toBe(false);
  stop(true);
  expect(hasLanded()).toBe(true);
});
