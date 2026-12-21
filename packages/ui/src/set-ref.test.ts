import { describe, expect, it } from 'vitest';
import { setRef } from './set-ref';

describe('setRef：把元素交给外面传进来的 ref', () => {
  const el = { tag: 'div' };
  it('函数 ref：元素挂上时收到元素，卸下时收到 null', () => {
    const got: unknown[] = [];
    const ref = (x: typeof el | null) => {
      got.push(x);
    };
    setRef(ref, el);
    setRef(ref, null);
    expect(got).toEqual([el, null]);
  });
  it('{ current } ref：current 跟着换', () => {
    const ref: { current: typeof el | null } = { current: null };
    setRef(ref, el);
    expect(ref.current).toBe(el);
    setRef(ref, null);
    expect(ref.current).toBeNull();
  });
  it('没传（undefined、null）：什么也不做，不报错', () => {
    expect(() => {
      setRef(undefined, el);
      setRef(null, el);
    }).not.toThrow();
  });
});
