import { describe, expect, it } from 'vitest';
import { luCss, offsetCss, positionerInContainer, toLocalPx, zoomFactor } from './grow-math';

describe('「长开」里祖先有 CSS zoom 时的换算', () => {
  it('没有 zoom（1）时数一点不变，写进样式的字符串也和以前一样', () => {
    for (const n of [0, 28, 32, 131.5625, 70.921875, 259.99609375, 0.00390625, -0.403125]) {
      expect(toLocalPx(n, 1)).toBe(n);
      expect(`${toLocalPx(n, 1)}px`).toBe(`${n}px`);
    }
    const dpr = 1.25;
    const raw = offsetCss(42.5, 41.3, dpr);
    expect(toLocalPx(raw, 1)).toBe(raw);
  });
  it('有 zoom 时，视口像素除以缩放才是浮层里的 css 像素', () => {
    expect(toLocalPx(260 * 1.25, 1.25)).toBe(260);
    expect(toLocalPx(32 * 1.1, 1.1)).toBeCloseTo(32, 10);
    expect(toLocalPx(0, 1.25)).toBe(0);
    expect(toLocalPx(-12.5, 1.25)).toBe(-10);
  });
  it('1/64 个设备像素的取整不随 zoom 变：先取整再除', () => {
    const dpr = 1.25;
    const base = offsetCss(120.4, 99.9, dpr);
    // 取整以后的数是 1/(64*dpr) 的整数倍（加四分之一个单位）；除以缩放只在最后做
    expect(toLocalPx(base, 1.25)).toBeCloseTo(base / 1.25, 12);
    expect(luCss(0, dpr)).toBeCloseTo(0.25 / (64 * dpr), 12);
    expect(luCss(-1, dpr)).toBeCloseTo(-1.25 / (64 * dpr), 12);
  });
  it('zoomFactor：没有、不是正数、不是有限数时当成 1', () => {
    expect(zoomFactor(undefined)).toBe(1);
    expect(zoomFactor(0)).toBe(1);
    expect(zoomFactor(-2)).toBe(1);
    expect(zoomFactor(Number.NaN)).toBe(1);
    expect(zoomFactor(Number.POSITIVE_INFINITY)).toBe(1);
    expect(zoomFactor(1)).toBe(1);
    expect(zoomFactor(1.25)).toBe(1.25);
    expect(zoomFactor(0.9)).toBe(0.9);
  });
});

describe('浮层放在别的元素里时 Positioner 的行内样式', () => {
  const el = {};
  it('给了 container（元素）就一开始写成 absolute', () => {
    expect(positionerInContainer(el)).toEqual({ position: 'absolute' });
    expect(positionerInContainer(el, 'absolute')).toEqual({ position: 'absolute' });
  });
  it('没给 container（放在 <body> 下）、或者 container 此刻还没有元素（null）时不加，照 Base UI 的做法', () => {
    expect(positionerInContainer(undefined)).toBeUndefined();
    expect(positionerInContainer(null)).toBeUndefined();
  });
  it('container 是 ref 时看里面此刻有没有元素', () => {
    expect(positionerInContainer({ current: el })).toEqual({ position: 'absolute' });
    expect(positionerInContainer({ current: null })).toBeUndefined();
  });
  it('自己要求 fixed 时不改', () => {
    expect(positionerInContainer(el, 'fixed')).toBeUndefined();
  });
});
