import { afterEach, describe, expect, it, vi } from 'vitest';
import { litFlash } from './flash';
import { setMotionMode } from '../motion';

afterEach(() => vi.unstubAllGlobals());

/* 假的 document、window、canvas：看 startLitGrain 写了什么 */
function fakeBrowser(dpr: number) {
  const canvases: { width: number; height: number; put: number }[] = [];
  const styles: { id: string; textContent: string }[] = [];
  const listeners: (() => void)[] = [];
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        const c = {
          width: 0,
          height: 0,
          put: 0,
          getContext: () => ({
            createImageData: (w: number, hh: number) => ({
              data: new Uint8ClampedArray(w * hh * 4),
            }),
            putImageData: () => void c.put++,
          }),
          toDataURL: () => 'data:image/png;base64,AAAA',
        };
        canvases.push(c);
        return c;
      }
      const s = { id: '', textContent: '' };
      styles.push(s);
      return s;
    },
    head: { append() {} },
  });
  const win = {
    devicePixelRatio: dpr,
    matchMedia: () => ({ addEventListener: (_: string, fn: () => void) => listeners.push(fn) }),
  };
  vi.stubGlobal('window', win);
  return { canvases, styles, listeners, win };
}
async function load() {
  vi.resetModules();
  return (await import('./grain')).startLitGrain;
}

describe('startLitGrain', () => {
  it('DPR 没变不重写；DPR 变了（缩放、换屏幕）收到通知后只重算大小，不重画', async () => {
    const b = fakeBrowser(1);
    const start = await load();
    start();
    start();
    expect(b.canvases).toHaveLength(1);
    expect(b.styles[0].textContent).toContain('--ll-lit-grain-size:256.000px');
    b.win.devicePixelRatio = 2;
    b.listeners[0]();
    await Promise.resolve();
    expect(b.canvases).toHaveLength(1);
    expect(b.styles).toHaveLength(1);
    expect(b.styles[0].textContent).toContain('--ll-lit-grain-size:128.000px');
  });
});

describe('litFlash', () => {
  /* 假的元素：属性、监听都记着；getAnimations 返回「此刻在放的动画」（光在子元素上，所以要带 subtree），
     playing 里放什么，就是浏览器此刻有什么动画在放 */
  function host() {
    const attrs = new Set<string>();
    const handlers: [string, (e: Event) => void][] = [];
    const ops: string[] = [];
    const playing: { animationName: string }[] = [];
    let subtree: boolean | undefined;
    return {
      attrs,
      handlers,
      ops,
      playing,
      offsetWidth: 0,
      get subtreeAsked() {
        return subtree;
      },
      getAnimations: (o?: { subtree?: boolean }) => {
        subtree = o?.subtree;
        return [...playing];
      },
      removeAttribute: (n: string) => {
        ops.push(`remove:${n}`);
        attrs.delete(n);
      },
      setAttribute: (n: string) => {
        ops.push(`set:${n}`);
        attrs.add(n);
      },
      addEventListener: (t: string, fn: (e: Event) => void) => handlers.push([t, fn]),
      removeEventListener: (t: string, fn: (e: Event) => void) => {
        const i = handlers.findIndex((h) => h[0] === t && h[1] === fn);
        if (i >= 0) handlers.splice(i, 1);
      },
      fire(t: string, name: string) {
        for (const [ht, fn] of [...handlers])
          if (ht === t) fn({ animationName: name } as unknown as Event);
      },
    };
  }
  const flash = { animationName: 'll-lit-flash' };
  it('加上 data-lit-flash，放完（ll-lit-flash 的 animationend）自己去掉；别的动画结束不算', () => {
    const el = host();
    litFlash(el as unknown as Element);
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    el.fire('animationend', 'll-lit-drift-a');
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    el.fire('animationend', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
    expect(el.handlers).toHaveLength(0);
  });
  it('放到一半被取消（animationcancel，关掉动画开关时）也去掉属性、摘掉监听，之后没有东西再补放', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.fire('animationcancel', 'll-lit-drift-b');
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    el.fire('animationcancel', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
    expect(el.handlers).toHaveLength(0);
  });
  it('动画关着时调它什么也不做，不留属性、不挂监听', () => {
    setMotionMode('off');
    try {
      const el = host();
      litFlash(el as unknown as Element);
      expect(el.attrs.has('data-lit-flash')).toBe(false);
      expect(el.handlers).toHaveLength(0);
      expect(el.ops).toEqual([]);
    } finally {
      setMotionMode('system');
    }
  });
  it('上一次没放完又调：属性去掉再加上（从头再放一次）；上一次的 animationcancel 晚到，不能把新的一次去掉', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.playing.push(flash); // 第一次在放
    litFlash(el as unknown as Element); // 放到一半又调
    expect(el.ops).toEqual([
      'remove:data-lit-flash',
      'set:data-lit-flash',
      'remove:data-lit-flash',
      'set:data-lit-flash',
    ]);
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    el.fire('animationcancel', 'll-lit-flash'); // 第一次被取消的事件，一帧以后才到；这时新的一次已经在放
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    expect(el.handlers).toHaveLength(2);
    el.playing.length = 0; // 新的一次放完
    el.fire('animationend', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
    expect(el.handlers).toHaveLength(0);
  });
  it('上一次放完的 animationend 还没到就又调：那个晚到的 animationend 同样不去掉新的一次', () => {
    const el = host();
    litFlash(el as unknown as Element);
    litFlash(el as unknown as Element); // 浏览器里已经没有在放的动画（上一次刚放完），事件还在路上
    el.playing.push(flash); // 新的一次开始放
    el.fire('animationend', 'll-lit-flash'); // 上一次的 animationend 到了
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    el.playing.length = 0;
    el.fire('animationend', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
  });
  it('连调很多次，元素上挂着的监听始终只有 animationend、animationcancel 各一个', () => {
    const el = host();
    el.playing.push(flash);
    for (let i = 0; i < 10; i++) litFlash(el as unknown as Element);
    expect(el.handlers.map((h) => h[0]).sort()).toEqual(['animationcancel', 'animationend']);
    el.playing.length = 0;
    el.fire('animationend', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
    expect(el.handlers).toHaveLength(0);
  });
  it('放完以后再调还能放，监听照样只有一对', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.fire('animationend', 'll-lit-flash');
    expect(el.handlers).toHaveLength(0);
    litFlash(el as unknown as Element);
    expect(el.attrs.has('data-lit-flash')).toBe(true);
    expect(el.handlers).toHaveLength(2);
    el.fire('animationend', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
  });
  it('放到一半再调、之后动画被取消（关掉动画开关）：属性去掉，不补放', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.playing.push(flash);
    litFlash(el as unknown as Element);
    el.playing.length = 0; // 开关关掉，animation 变成 none，什么都不在放了
    el.fire('animationcancel', 'll-lit-flash');
    expect(el.attrs.has('data-lit-flash')).toBe(false);
    expect(el.handlers).toHaveLength(0);
    expect(el.ops.filter((o) => o === 'set:data-lit-flash')).toHaveLength(2);
  });
  it('问「有没有在放」时连子元素一起问（光在 .ll-lit-glow 上，不在元素自己身上）', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.fire('animationend', 'll-lit-flash');
    expect(el.subtreeAsked).toBe(true);
  });
});
