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
  it('藏起、正常离开时开着的不算；回到前台接着记，藏着时开的也记', () => {
    const { load } = tab();
    const page = load();
    page.enter('a');
    // 关掉标签页时先藏起、再 pagehide，两次都划
    page.leave();
    page.leave();
    expect(load().crashed('a')).toBe(false);
    page.enter('b');
    page.back();
    const next = load();
    expect(next.crashed('a')).toBe(true);
    expect(next.crashed('b')).toBe(true);
  });
  it('藏着时开、收都不把开着的写回去：这时被浏览器丢弃，起来不算崩过', () => {
    const { load } = tab();
    const page = load();
    const closeA = page.enter('a');
    page.enter('b');
    page.leave();
    // 排着的一张轮到开了，又收掉了一张
    page.enter('c');
    closeA();
    const next = load();
    expect(['a', 'b', 'c'].filter(next.crashed)).toEqual([]);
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
