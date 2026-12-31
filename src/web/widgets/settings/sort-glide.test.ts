import { expect, it } from 'vitest';
import { slideFrom } from './sort-glide';

/* 有「使用中」的一行高 68，文字块两行高 44；别的高 56，文字块一行高 24。都在行里上下居中 */
const using = (top: number) => ({ mid: top + 34, text: -22 });
const plain = (top: number) => ({ mid: top + 28, text: -12 });

it('第一名拖到第二，两行的高对调：把手和文字都从眼前的地方起步', () => {
  /* 第一名拖到离顶 60 松手，换好以后排在 68、变矮；第二名已经让到顶上，换好以后变高 */
  expect(slideFrom(using(60), plain(68), 1)).toEqual({ row: -2, text: -10 });
  expect(slideFrom(plain(0), using(0), 1)).toEqual({ row: -6, text: 10 });
});

it('高没有变的只挪整行', () => {
  expect(slideFrom(plain(80), plain(68), 1)).toEqual({ row: 12, text: 0 });
});

it('起步的位置落在整数个设备像素上', () => {
  const { row, text } = slideFrom(using(60.3), plain(68), 1.25);
  expect(row * 1.25).toBeCloseTo(Math.round(row * 1.25), 6);
  expect((row + text) * 1.25).toBeCloseTo(Math.round((row + text) * 1.25), 6);
});
