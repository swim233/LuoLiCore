import { describe, expect, it } from 'vitest';
import { luCss, offsetCss, positionerInContainer, wideStart } from './grow-math';

describe('「长开」里头补的位置差', () => {
  it('钮和头的位置各取整成 1/64 个设备像素的整数倍再取差（125% 缩放时一个单位是 1/80 css 像素）', () => {
    const dpr = 1.25;
    // 42.5 css 像素是 3400 个单位，41.3 是 3304 个单位：差 96 个单位，再加四分之一个单位
    expect(offsetCss(42.5, 41.3, dpr)).toBeCloseTo((96 + 0.25) / 80, 12);
    expect(offsetCss(120.4, 99.9, dpr)).toBeCloseTo((1640 + 0.25) / 80, 12);
    expect(luCss(0, dpr)).toBeCloseTo(0.25 / (64 * dpr), 12);
    expect(luCss(-1, dpr)).toBeCloseTo(-1.25 / (64 * dpr), 12);
  });
});

describe('整宽的头长开的起点', () => {
  const head = { left: 100, right: 420, top: 50, bottom: 110 };
  const trig = { width: 80, height: 28 };
  it('横向照对齐方式贴头的左边、右边或正中', () => {
    expect(wideStart(head, trig, 'start', 'bottom')).toEqual({ left: 100, top: 50 });
    expect(wideStart(head, trig, 'end', 'bottom')).toEqual({ left: 340, top: 50 });
    expect(wideStart(head, trig, 'center', 'bottom')).toEqual({ left: 220, top: 50 });
  });
  it('往上开时贴头的下边', () => {
    expect(wideStart(head, trig, 'end', 'top')).toEqual({ left: 340, top: 82 });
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
