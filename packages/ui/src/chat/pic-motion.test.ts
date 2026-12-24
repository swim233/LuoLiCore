import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCrashGuard } from './lottie-crash';
import { motionState } from './pic-motion';

const playing = { on: true, inView: true, pageVisible: true, held: false };

describe('motionState', () => {
  it('条件都满足才播', () => {
    expect(motionState(playing)).toBe('play');
  });
  it.each([{ inView: false }, { pageVisible: false }, { held: true }])('停住 %j', (patch) => {
    expect(motionState({ ...playing, ...patch })).toBe('pause');
  });
  it('动画关掉只显示缩略图', () => {
    expect(motionState({ ...playing, on: false })).toBe('off');
    expect(motionState({ ...playing, on: false, inView: false })).toBe('off');
  });
});

const SRC = '/api/files/a.tgs';
const detached: (() => void)[] = [];

/** 够开动态贴纸用的假页面，模块重新载入 */
async function fakePage() {
  vi.resetModules();
  const workers: FakeWorker[] = [];
  class FakeWorker {
    sent: unknown[] = [];
    terminated = false;
    onmessage: ((e: { data: { type: string } }) => void) | null = null;
    constructor() {
      workers.push(this);
    }
    postMessage(m: unknown) {
      this.sent.push(m);
    }
    terminate() {
      this.terminated = true;
    }
    say(type: string) {
      this.onmessage?.({ data: { type } });
    }
  }
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: () => ({ transferControlToOffscreen: () => ({}) }),
  });
  const win = new EventTarget();
  const store = new Map<string, string>();
  let intersect: (entries: { target: unknown; isIntersecting: boolean }[]) => void = () => {};
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', win);
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  });
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('location', { href: 'http://x.test/' });
  vi.stubGlobal('devicePixelRatio', 1);
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: typeof intersect) {
        intersect = cb;
      }
      observe() {}
      unobserve() {}
    },
  );
  const { attachPicMotion } = await import('./pic-motion');
  const { setMotionMode } = await import('../motion');
  return {
    workers,
    setMotionMode,
    /** 挂一份 SRC，返回它的 box */
    attach() {
      const box = { dataset: {} as Record<string, string> };
      const host = { clientWidth: 160, clientHeight: 160, textContent: '', append() {} };
      detached.push(attachPicMotion(box as never, host as never, { src: SRC, kind: 'lottie' }));
      return box;
    },
    see: (box: unknown, isIntersecting: boolean) => intersect([{ target: box, isIntersecting }]),
    /** 第 i 个 worker 画出第一帧；排在后面的这之后才开 */
    async drawn(i: number) {
      await Promise.resolve();
      workers[i].say('alive');
      workers[i].say('ready');
    },
    hide(hidden: boolean) {
      doc.hidden = hidden;
      doc.dispatchEvent(new Event('visibilitychange'));
    },
    fire: (type: 'pagehide' | 'pageshow') => win.dispatchEvent(new Event(type)),
    /** 现在被丢弃、重新加载的话，SRC 是不是算带崩过 */
    crashedIfGone() {
      const copy = new Map(store);
      return createCrashGuard(() => ({
        getItem: (k) => copy.get(k) ?? null,
        setItem: (k, v) => void copy.set(k, v),
      })).crashed(SRC);
    },
  };
}

describe('attachPicMotion', () => {
  afterEach(() => {
    detached.splice(0).forEach((f) => f());
    vi.unstubAllGlobals();
  });

  it('标签页藏着时不记正在开的，从往返缓存回来还藏着也不记', async () => {
    const page = await fakePage();
    page.see(page.attach(), true);
    await page.drawn(0);
    expect(page.crashedIfGone()).toBe(true);
    page.hide(true);
    expect(page.crashedIfGone()).toBe(false);
    page.fire('pagehide');
    page.fire('pageshow');
    expect(page.crashedIfGone()).toBe(false);
    page.hide(false);
    expect(page.crashedIfGone()).toBe(true);
  });

  it('原文件不再开以后，开着的另一份照常停、收，收掉了不再开', async () => {
    const page = await fakePage();
    const one = page.attach();
    const other = page.attach();
    page.see(one, true);
    page.see(other, true);
    await page.drawn(0);
    await page.drawn(1);
    page.workers[0].say('slow');
    page.see(other, false);
    expect(page.workers[1].sent).toContainEqual({ type: 'play', on: false });
    page.see(other, true);
    page.setMotionMode('off');
    expect(page.workers[1].terminated).toBe(true);
    expect(other.dataset).toEqual({});
    page.setMotionMode('on');
    await Promise.resolve();
    expect(page.workers).toHaveLength(2);
  });
});
