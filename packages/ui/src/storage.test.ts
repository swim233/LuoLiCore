import { afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from './storage';

/* 存储：读写都不抛错；没有 window 的环境（测试、node）里不去读 Node 自带的 localStorage（读它会打一行 ExperimentalWarning）。
   node 里直接跑一遍有没有那一行警告，由全量测试的输出看 */
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('storage', () => {
  it('没有 window、全局的 localStorage 是取值函数（Node 自带的就是这样）：不去读它，读给默认值，写和删不抛错', () => {
    const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let reads = 0;
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        reads += 1;
        return undefined;
      },
      configurable: true,
    });
    try {
      expect(storage.get('ll-test-key', 7)).toBe(7);
      storage.set('ll-test-key', { a: 1 });
      storage.del('ll-test-key');
      expect(reads).toBe(0);
    } finally {
      if (had) Object.defineProperty(globalThis, 'localStorage', had);
      else Reflect.deleteProperty(globalThis, 'localStorage');
    }
  });

  it('有 localStorage（浏览器里、或测试放上去的假的）：读写删照常，存的是 JSON；坏掉的 JSON 当没存', () => {
    const map = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, String(v)),
      removeItem: (k: string) => void map.delete(k),
    });
    storage.set('k', { a: 1 });
    expect(map.get('k')).toBe('{"a":1}');
    expect(storage.get('k', null)).toEqual({ a: 1 });
    map.set('bad', '{');
    expect(storage.get('bad', 'fallback')).toBe('fallback');
    storage.del('k');
    expect(storage.get('k', 'gone')).toBe('gone');
  });

  it('localStorage 一读就抛错（禁用存储）：读给默认值，写和删不抛错', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    });
    expect(storage.get('k', 3)).toBe(3);
    expect(() => storage.set('k', 1)).not.toThrow();
    expect(() => storage.del('k')).not.toThrow();
  });
});
