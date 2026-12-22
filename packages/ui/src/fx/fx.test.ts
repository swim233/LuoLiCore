import { describe, expect, it } from 'vitest';
import { seededRandom } from './random';

describe('@luoli/ui/fx 在没有 DOM 的环境里', () => {
  it('fx.onResize：size 时调用登记的函数，取消以后不再调', async () => {
    const { fx } = await import('./index');
    let n = 0;
    const off = fx.onResize(() => n++);
    fx.size();
    fx.size();
    off();
    fx.size();
    expect(n).toBe(2);
  });
});

describe('固定种子的随机数', () => {
  it('同一个种子永远是同一个序列，值在 [0, 1) 里', () => {
    const a = seededRandom(1),
      b = seededRandom(1);
    for (let i = 0; i < 2000; i++) {
      const x = a();
      expect(x).toBe(b());
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});
