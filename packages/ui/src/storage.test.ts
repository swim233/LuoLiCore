import { afterEach, describe, expect, it, vi } from 'vitest';
import { storage } from './storage';

/* 存储：读写都不抛错；没有 window 的环境（测试、node）里不去读 Node 自带的 localStorage（读它会打一行 ExperimentalWarning）。
   node 里直接跑一遍有没有那一行警告，由全量测试的输出看 */
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('storage', () => {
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
