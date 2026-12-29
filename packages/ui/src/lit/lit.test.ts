import { describe, expect, it } from 'vitest';
import { litFlash } from './flash';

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
  it('问「有没有在放」时连子元素一起问（光在 .ll-lit-glow 上，不在元素自己身上）', () => {
    const el = host();
    litFlash(el as unknown as Element);
    el.fire('animationend', 'll-lit-flash');
    expect(el.subtreeAsked).toBe(true);
  });
});
