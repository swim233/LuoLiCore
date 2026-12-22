import { afterEach, describe, expect, it, vi } from 'vitest';

/* 偏好存在 localStorage 里的格式：改之前存下的照样读得出来；动画开关只有用户拨过才存，没拨过就跟随系统 */
const KEY = 'luoli-webui-demo-prefs-v2';

/* 每个用例一份新的模块（偏好和动画开关的状态都在模块里），localStorage 换成假的；
   没有 window，跟随系统时动画是开着的 */
async function load(stored?: object) {
  vi.resetModules();
  const map = new Map<string, string>();
  if (stored) map.set(KEY, JSON.stringify(stored));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
  });
  const prefs = await import('./prefs');
  const motion = await import('@luoli/ui/motion');
  return { ...prefs, ...motion, saved: () => JSON.parse(map.get(KEY) ?? 'null') };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('偏好的读写', () => {
  it('读得出改之前存下的偏好，拨过的动画开关交给组件库', async () => {
    const p = await load({ fps: true, motion: false });
    expect(p.prefs.get()).toEqual({ fps: true, statsChart: 'reply', statsRange: 'today' });
    expect(p.getMotionMode()).toBe('off');
    expect(p.motionOn()).toBe(false);
    const q = await load({ fps: false, motion: true });
    expect(q.getMotionMode()).toBe('on');
  });

  it('没存过动画开关时跟随系统', async () => {
    const p = await load({ fps: false });
    expect(p.getMotionMode()).toBe('system');
    expect(p.motionOn()).toBe(true);
    const q = await load();
    expect(q.getMotionMode()).toBe('system');
    expect(q.prefs.get()).toEqual({ fps: false, statsChart: 'reply', statsRange: 'today' });
  });

  it('以前存过的悬停效果（hover）、「此刻」自动展开和缩回（autoNow、collapse）不报错，读的时候忽略，下次存时去掉', async () => {
    const p = await load({ hover: 'D', collapse: 5, autoNow: false, fps: false });
    expect(p.prefs.get()).toEqual({ fps: false, statsChart: 'reply', statsRange: 'today' });
    p.setPrefs({ fps: true });
    expect(p.saved()).toEqual({ fps: true });
    const bad = await load({ hover: { x: 1 }, collapse: 'x', autoNow: 1, fps: 'y' });
    expect(bad.prefs.get()).toEqual({ fps: false, statsChart: 'reply', statsRange: 'today' });
  });

  it('改别的偏好时照原来的格式存，没拨过动画开关就不存这一项', async () => {
    const p = await load();
    p.setPrefs({ fps: true });
    expect(p.saved()).toEqual({ fps: true });
  });

  it('数据统计看哪张图：默认「回复」，选了 token 下次打开还是它，认不出的值当「回复」', async () => {
    const p = await load();
    expect(p.prefs.get().statsChart).toBe('reply');
    p.setPrefs({ statsChart: 'token' });
    /* 存储里的键名是 todayChart */
    expect(p.saved()).toEqual({ fps: false, todayChart: 'token' });
    const again = await load(p.saved());
    expect(again.prefs.get().statsChart).toBe('token');
    again.setPrefs({ statsChart: 'reply' });
    expect((await load(again.saved())).prefs.get().statsChart).toBe('reply');
    expect((await load({ todayChart: 'x' })).prefs.get().statsChart).toBe('reply');
  });

  it('数据统计的时间范围：默认今天，选了别的下次打开还是它，认不出的值回到今天', async () => {
    const p = await load();
    p.setPrefs({ statsRange: 'd90' });
    const again = await load(p.saved());
    expect(again.prefs.get().statsRange).toBe('d90');
    again.setPrefs({ statsRange: 'today' });
    expect(again.saved()).toEqual({ fps: false });
    expect((await load({ statsRange: 'year' })).prefs.get().statsRange).toBe('today');
  });

  it('拨动画开关时改组件库的开关并存下来，下次打开还记得', async () => {
    const p = await load({ fps: false });
    const fn = vi.fn();
    p.subscribeMotion(fn);
    p.chooseMotion(false);
    expect(p.motionOn()).toBe(false);
    expect(fn).toHaveBeenCalled();
    expect(p.saved()).toEqual({ fps: false, motion: false });
    p.setPrefs({ fps: true });
    expect(p.saved().motion).toBe(false);
    const again = await load(p.saved());
    expect(again.motionOn()).toBe(false);
    expect(again.getMotionMode()).toBe('off');
  });
});
