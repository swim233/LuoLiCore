import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setMotionMode } from '@luoli/ui/motion';
import { createListSlide } from './list-slide';

/* 假的元素：只有摆位置、放动画用得到的几样。动画不会自己走，finish() 让正在放的都走完 */
const ROW = 64;
const PITCH = 66;
const VIEW = 660; // 看得见十行
const playing = new Set<{ onfinish: (() => void) | null }>();
class FakeEl {
  style: Record<string, string> = {};
  attrs = new Map<string, string>();
  isConnected = true;
  inert = false;
  getAttribute = (k: string) => this.attrs.get(k) ?? null;
  setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
  removeAttribute = (k: string) => void this.attrs.delete(k);
  hasAttribute = (k: string) => this.attrs.has(k);
  toggleAttribute = (k: string, on: boolean) =>
    on ? this.setAttribute(k, '') : this.removeAttribute(k);
  animate() {
    const run = {
      onfinish: null as (() => void) | null,
      cancel: () => void playing.delete(run),
      effect: { getComputedTiming: () => ({ progress: 0 }) },
    };
    playing.add(run);
    return run;
  }
}
const finish = () => {
  for (const run of [...playing]) {
    playing.delete(run);
    run.onfinish?.();
  }
};

function setup() {
  const mark = new FakeEl();
  const rows = new Map<string, FakeEl>();
  const all = Array.from({ length: 21 }, (_, i) => `c${i}`);
  for (const id of all) rows.set(id, new FakeEl());
  let shown: readonly string[] = [];
  const topOf = (el: FakeEl) => parseFloat(el.style.top || '0');
  const scroller = {
    scrollTop: 0,
    clientHeight: VIEW,
    addEventListener: (_: string, fn: () => void) => void (onScroll = fn),
    removeEventListener: () => {},
  };
  let onScroll = () => {};
  const slide = createListSlide(
    { querySelector: () => mark, append: () => {} } as unknown as HTMLElement,
    scroller as unknown as HTMLElement,
  );
  let filter = '';
  return {
    all,
    show(ids: readonly string[], selected: string | null, word = filter) {
      shown = ids;
      slide.update(
        { ids, selected, refiltered: word !== filter },
        (id) => rows.get(id) as unknown as HTMLElement,
        () => false,
      );
      filter = word;
    },
    scrollTo(y: number) {
      scroller.scrollTop = y;
      onScroll();
    },
    /** 底在眼前的哪里 */
    markY: () => topOf(mark) - scroller.scrollTop,
    markTop: () => topOf(mark),
    /** 内容伸到哪：行、正在淡出的行、底，最靠下的那一个 */
    bottom: () =>
      Math.max(
        shown.length ? (shown.length - 1) * PITCH + ROW : 0,
        ...[...rows.values()].filter((r) => r.hasAttribute('data-out')).map((r) => topOf(r) + ROW),
        topOf(mark) + ROW,
      ),
  };
}
const endOf = (n: number) => (n - 1) * PITCH + ROW;

beforeEach(() => {
  vi.stubGlobal('getComputedStyle', () => ({ opacity: '1' }));
  vi.stubGlobal('window', { devicePixelRatio: 1.25 });
});
afterEach(() => {
  setMotionMode('system');
  playing.clear();
  vi.unstubAllGlobals();
});

describe('左列能滚的高度就到最后一行', () => {
  it.each(['on', 'off'] as const)('换到不含选中会话的筛选（动画 %s）', (mode) => {
    setMotionMode(mode);
    const l = setup();
    l.show(l.all, 'c20');
    l.show(l.all.slice(0, 7), 'c20', 'web');
    finish();
    expect(l.bottom()).toBe(endOf(7));
  });

  it('没换筛选，选中的会话被删', () => {
    setMotionMode('on');
    const l = setup();
    l.show(l.all, 'c20');
    l.show(l.all.slice(0, 20), 'c20');
    finish();
    expect(l.bottom()).toBe(endOf(20));
  });

  it('筛掉以后换回来，底又在选中的那一行', () => {
    setMotionMode('on');
    const l = setup();
    l.show(l.all, 'c20');
    l.show(l.all.slice(0, 7), 'c20', 'web');
    finish();
    l.show(l.all, 'c20', '');
    finish();
    expect(l.markTop()).toBe(20 * PITCH);
    expect(l.bottom()).toBe(endOf(21));
  });

  it('选中的挪到最上面，底跟着走', () => {
    setMotionMode('on');
    const l = setup();
    l.show(l.all, 'c20');
    l.show(['c20', ...l.all.slice(0, 20)], 'c20');
    finish();
    expect(l.markTop()).toBe(0);
    expect(l.bottom()).toBe(endOf(21));
  });
});

it('往下翻着时换筛选：列表回到顶上，底留在眼前原来的位置淡出', () => {
  setMotionMode('on');
  const l = setup();
  l.show(l.all, 'c20');
  finish();
  l.scrollTo(endOf(21) - VIEW);
  const y = l.markY();
  l.show(l.all.slice(0, 7), 'c20', 'web');
  expect(l.markY()).toBe(y);
});
