import { afterEach, describe, expect, it, vi } from 'vitest';

/* 假的「减少动态效果」媒体查询：set() 改它，改了发 change */
function fakeSystem(reduced: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    matches: reduced,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  return {
    window: { matchMedia: () => mql },
    set(v: boolean) {
      mql.matches = v;
      listeners.forEach((f) => f());
    },
  };
}

/* 每个用例一份新的模块（开关的状态在模块里）；reduced 不给时没有 window，像 node 里 */
async function load(reduced?: boolean) {
  vi.resetModules();
  const sys = reduced === undefined ? null : fakeSystem(reduced);
  if (sys) vi.stubGlobal('window', sys.window);
  const m = await import('./motion');
  return { ...m, sys: sys! };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('动画开关', () => {
  it('默认跟随系统：系统没开「减少动态效果」时开着，开了时关着', async () => {
    const a = await load(false);
    expect(a.getMotionMode()).toBe('system');
    expect(a.motionOn()).toBe(true);
    const b = await load(true);
    expect(b.motionOn()).toBe(false);
  });
});
