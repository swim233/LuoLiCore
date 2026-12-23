import type { LocationPlace } from '../types.js';
import type { Move, StoredPoint } from './location-db.js';

/** 地球的平均半径（米） */
const earthRadius = 6_371_008.8;

type Coordinates = { latitude: number; longitude: number };

/** 两个坐标相距多少米（球面距离） */
export function metersBetween(a: Coordinates, b: Coordinates): number {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLon = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * 取得最近一个点时在哪个标记的地点里。points 是全部的点，moves 是各个地点最近一次进出，都是最近的在前。以进出的记录为准：
 * 手机判断进出时还看 Wi-Fi，两处只隔一两百米时坐标分不开、它分得开。坐标只用来补漏：
 * - 漏报了离开：进入以后有一个点扣掉精度还在半径外面，那次进入就作废。之后的点太不准、说明不了什么时，不能把它变回来，
 *   要再次进入，或有准的点在半径以内；
 * - 漏报了进入、刚标记还没有记录：最近的点准、又在半径以内，算在最近的那个里；正是报离开它的点不算
 */
export function placeAt(
  points: Iterable<StoredPoint>,
  places: readonly LocationPlace[],
  moves: readonly Move[],
): LocationPlace | undefined {
  const inside = (point: StoredPoint, place: LocationPlace) =>
    metersBetween(point, place) <= place.radius && point.accuracy <= place.radius;
  const outside = (point: StoredPoint, place: LocationPlace) =>
    metersBetween(point, place) - point.accuracy > place.radius;
  /** 这次进入还算不算数：从最近的点往回看，先碰到说得准的那个算 */
  const stands = (enter: Move, place: LocationPlace) => {
    for (const point of points) {
      if (point.id === enter.id || inside(point, place)) return true;
      if (outside(point, place)) return false;
    }
    return true;
  };
  for (const move of moves) {
    const place = places.find(({ id }) => id === move.placeId);
    if (place && move.reason === 'enter' && stands(move, place)) return place;
  }

  const [latest] = points;
  if (!latest) return undefined;
  return places
    .filter((place) => !(latest.reason === 'leave' && latest.placeId === place.id))
    .filter((place) => inside(latest, place))
    .sort((a, b) => metersBetween(latest, a) - metersBetween(latest, b))[0];
}
