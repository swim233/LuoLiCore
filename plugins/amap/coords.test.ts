import { expect, it } from 'vitest';
import { fromAmap, toAmap, type Point } from './coords.js';

/** 两点相距多少米（几百公里以内够准） */
function metersBetween(a: Point, b: Point): number {
  const perDegree = 111_320;
  const north = (a.latitude - b.latitude) * perDegree;
  const east = (a.longitude - b.longitude) * perDegree * Math.cos((a.latitude * Math.PI) / 180);
  return Math.hypot(north, east);
}

it('换成高德的坐标：和公开的换算库给出的数相同', () => {
  const amap = toAmap({ latitude: 39.915, longitude: 116.404 });
  expect(amap.latitude).toBeCloseTo(39.91640428150164, 9);
  expect(amap.longitude).toBeCloseTo(116.41024449916938, 9);
});

it('国内各处换过去再换回来，误差不超过 1 米', () => {
  let farthest = 0;
  for (let latitude = 18; latitude <= 53; latitude += 0.7) {
    for (let longitude = 74; longitude <= 135; longitude += 0.9) {
      const point = { latitude, longitude };
      const amap = toAmap(point);
      // 照真的发出去的样子只留五位小数
      const sent = {
        latitude: Number(amap.latitude.toFixed(5)),
        longitude: Number(amap.longitude.toFixed(5)),
      };
      farthest = Math.max(farthest, metersBetween(point, fromAmap(sent)));
    }
  }
  expect(farthest).toBeLessThan(1);
});

it('国外的坐标两个方向都不换', () => {
  for (const point of [
    { latitude: 48.85, longitude: 2.35 },
    { latitude: -33.87, longitude: 151.21 },
    { latitude: 40.71, longitude: -74.01 },
  ]) {
    expect(toAmap(point)).toEqual(point);
    expect(fromAmap(point)).toEqual(point);
  }
});
