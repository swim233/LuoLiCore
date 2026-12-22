import { describe, expect, it } from 'vitest';
import { createCrashGuard } from './lottie-crash';

/** 同一个标签页的存储：每次 createCrashGuard 当作页面重新起来 */
function tab() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  return { data, load: () => createCrashGuard(() => storage) };
}

describe('createCrashGuard', () => {
  it('开着时页面没了，下次起来不再开它，再刷新也记着', () => {
    const { load } = tab();
    load().enter('a');
    const next = load();
    expect(next.crashed('a')).toBe(true);
    expect(next.crashed('b')).toBe(false);
    next.leave();
    expect(load().crashed('a')).toBe(true);
  });
  it('收掉了的不算', () => {
    const { load } = tab();
    const done = load().enter('a');
    done();
    expect(load().crashed('a')).toBe(false);
  });
  it('正常离开时开着的不算；从往返缓存回来接着记', () => {
    const { load } = tab();
    const page = load();
    page.enter('a');
    page.leave();
    expect(load().crashed('a')).toBe(false);
    page.back();
    expect(load().crashed('a')).toBe(true);
  });
  it('同一个原文件开了几份，都收掉才算没事', () => {
    const { load } = tab();
    const page = load();
    const one = page.enter('a');
    page.enter('a');
    one();
    one();
    expect(load().crashed('a')).toBe(true);
  });
  it('存储用不了时照常', () => {
    const guard = createCrashGuard(() => {
      throw new Error('disabled');
    });
    guard.enter('a')();
    guard.leave();
    expect(guard.crashed('a')).toBe(false);
  });
  it('存的东西不对时当没有', () => {
    const { data, load } = tab();
    data.set('ll-sticker-opening', '{');
    data.set('ll-sticker-crashed', '{"a":1}');
    expect(load().crashed('a')).toBe(false);
  });
});
