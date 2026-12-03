import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as lit from './index';
import { GRAIN_ALPHA_MAX, GRAIN_SIZE, grainCssSize, grainPixels, startLitGrain } from './grain';
import { litFlash } from './flash';
import { setMotionMode } from '../motion';

/* 这个文件在没有 window 的环境里 import 入口，能 import 进来就说明入口加载时不碰 DOM。 */
afterEach(() => vi.unstubAllGlobals());

describe('@luoli/ui/lit 在没有 DOM 的环境里', () => {
  it('能加载，导出的东西都在', () => {
    expect(typeof window).toBe('undefined');
    expect(Object.keys(lit).sort()).toEqual(
      [
        'GRAIN_ALPHA_MAX',
        'GRAIN_SIZE',
        'LitLayers',
        'grainCssSize',
        'grainPixels',
        'litFlash',
        'startLitGrain',
      ].sort(),
    );
  });
  it('LitLayers 渲染光（两团）和抖动，都是装饰：aria-hidden', () => {
    const out = renderToStaticMarkup(h(lit.LitLayers));
    expect(out).toBe(
      '<span class="ll-lit-glow" aria-hidden="true"><i class="ll-lit-o1"></i><i class="ll-lit-o2"></i></span><i class="ll-lit-grain" aria-hidden="true"></i>',
    );
  });
  it('没有 host 时 litFlash 什么也不做', () => {
    expect(() => litFlash(null)).not.toThrow();
    expect(() => litFlash(undefined)).not.toThrow();
  });
});

describe('抖动的点', () => {
  it('256 × 256 个像素，颜色都是白，透明度只有 0～3 四档，四档都有，两头比中间少', () => {
    const px = grainPixels();
    expect(px).toHaveLength(GRAIN_SIZE * GRAIN_SIZE * 4);
    const count = [0, 0, 0, 0];
    for (let i = 0; i < px.length; i += 4) {
      expect([px[i], px[i + 1], px[i + 2]]).toEqual([255, 255, 255]);
      expect(px[i + 3]).toBeLessThanOrEqual(GRAIN_ALPHA_MAX);
      count[px[i + 3]]++;
    }
    expect(count.every((n) => n > 0)).toBe(true);
    expect(count[0]).toBeLessThan(count[1]);
    expect(count[3]).toBeLessThan(count[2]);
    expect(count[0] + count[1] + count[2] + count[3]).toBe(GRAIN_SIZE * GRAIN_SIZE);
  });
  it('固定的种子：每次一样；换种子不一样', () => {
    expect(grainPixels(11)).toEqual(grainPixels(11));
    expect(grainPixels(11)).not.toEqual(grainPixels(12));
  });
  it('种子是 0 或负数也能用', () => {
    expect(grainPixels(0)).toHaveLength(GRAIN_SIZE * GRAIN_SIZE * 4);
    expect(grainPixels(-5)).toHaveLength(GRAIN_SIZE * GRAIN_SIZE * 4);
  });
});

describe('贴图显示的大小', () => {
  it('= 256 ÷ devicePixelRatio，让一个贴图像素正好落在一个屏幕像素上', () => {
    expect(grainCssSize(1)).toBe(256);
    expect(grainCssSize(1.25)).toBeCloseTo(204.8, 6);
    expect(grainCssSize(2)).toBe(128);
    expect(grainCssSize(0.8)).toBeCloseTo(320, 6);
    for (const dpr of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      expect(grainCssSize(dpr) * dpr).toBeCloseTo(GRAIN_SIZE, 6);
    }
  });
  it('DPR 不是正的有限数时当作 1', () => {
    for (const bad of [0, -1, NaN, Infinity]) expect(grainCssSize(bad)).toBe(256);
  });
});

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
  it('画一张 256 见方的贴图，写进 :root 的两个变量（data: 地址和按 DPR 算的大小）', async () => {
    const b = fakeBrowser(1.25);
    const start = await load();
    start();
    expect(b.canvases.map((c) => [c.width, c.height, c.put])).toEqual([[256, 256, 1]]);
    expect(b.styles).toHaveLength(1);
    expect(b.styles[0].id).toBe('ll-lit-grain');
    expect(b.styles[0].textContent).toBe(
      ':root{--ll-lit-grain:url(data:image/png;base64,AAAA);--ll-lit-grain-size:204.800px}',
    );
  });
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
  it('导出的 startLitGrain 就是这一个', () => {
    expect(lit.startLitGrain).toBe(startLitGrain);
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
