import { describe, expect, it } from 'vitest';
import { createPark, PARK_SETTLE_MS } from './park';

/** 点开 a，这一条变高、撑出去 40px：停着 */
function parked() {
  const park = createPark();
  park.tap('a', true, 0);
  expect(park.change(['a'], 16)).toBe(true);
  expect(park.place(40, 16)).toBe('stay');
  expect(park.on).toBe(true);
  return park;
}

describe('长列表里点开折叠', () => {
  it('停着：新内容来了、往下滚了但没到底都不跟；滚回最底下当场接着跟', () => {
    const park = parked();
    expect(park.change(['b'], 5000)).toBe(false);
    expect(park.place(120, 5000)).toBe('stay');
    expect(park.place(30, 5100)).toBe('stay');
    expect(park.on).toBe(true);
    expect(park.place(1, 5200)).toBe('follow');
    expect(park.on).toBe(false);
  });

  it('别的条目变高、点开很久以后才变高（逐字、新来的一条）：不算点开的，照旧贴底', () => {
    const park = createPark();
    expect(park.change(['a'], 0)).toBe(false);
    park.tap('a', true, 0);
    expect(park.change(['b'], 16)).toBe(false);
    expect(park.change(['a'], 5000)).toBe(false);
    expect(park.place(40, 5000)).toBe('stay');
    expect(park.on).toBe(false);
  });

  it('点开了但没有撑出去：等高度停稳，接着贴底', () => {
    const park = createPark();
    park.tap('a', true, 0);
    park.change(['a'], 16);
    expect(park.place(1, 16)).toBe('later');
    expect(park.on).toBe(false);
    expect(park.settle()).toBe(true);
    expect(park.settle()).toBe(false);
  });

  it('停着时又收起、回到了最底下：还在变矮的几帧里不贴底，停稳了再接着跟，这时候来了新内容也算', () => {
    const park = parked();
    park.tap('a', false, 2000);
    expect(park.change(['a'], 2016)).toBe(false);
    expect(park.place(20, 2016)).toBe('stay');
    park.change(['a'], 2032);
    expect(park.place(2, 2032)).toBe('later');
    // 浏览器把滚动位置夹回来的那次滚动事件
    expect(park.place(0, 2040)).toBe('later');
    park.change(['b'], 2060);
    expect(park.place(80, 2060)).toBe('stay');
    expect(park.settle()).toBe(true);
    expect(park.on).toBe(false);
  });

  it('收起一处，别的还开着、离底还远：仍然停着', () => {
    const park = parked();
    park.tap('a', false, 2000);
    park.change(['a'], 2016);
    expect(park.place(20, 2016 + PARK_SETTLE_MS)).toBe('stay');
    expect(park.settle()).toBe(false);
    expect(park.on).toBe(true);
  });

  it('点开后插进来的是别的条目：也停着；没有点过、或者点的是收起，不算', () => {
    const park = createPark();
    park.spread(0);
    expect(park.on).toBe(false);
    park.tap('a', false, 0);
    park.spread(16);
    expect(park.on).toBe(false);
    park.tap('a', true, 100);
    park.spread(116);
    expect(park.place(60, 132)).toBe('stay');
    expect(park.on).toBe(true);
  });

  it('换了会话、点了「回到最新」：不再停着，之前点开的也不算了', () => {
    const park = parked();
    park.clear();
    expect(park.on).toBe(false);
    expect(park.change(['a'], 32)).toBe(false);
  });
});
