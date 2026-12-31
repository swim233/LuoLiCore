import { expect, it } from 'vitest';
import { spanEase } from './gone-rules';

const pointsOf = (css: string) => css.slice('linear('.length, -1).split(',').map(Number);

it('整组一起露出来时，每一条只在露到它的那一段里变高，收起时倒着来', () => {
  const points = [0, 0.25, 0.5, 0.75, 1];
  expect(pointsOf(spanEase(points, 0, 0.5, true))).toEqual([0, 0.5, 1, 1, 1]);
  expect(pointsOf(spanEase(points, 0.5, 1, true))).toEqual([0, 0, 0, 0.5, 1]);
  expect(pointsOf(spanEase(points, 0.5, 1, false))).toEqual([0, 0.5, 1, 1, 1]);
  expect(pointsOf(spanEase(points, 0, 0.5, false))).toEqual([0, 0, 0, 0.5, 1]);
});
