import type { LocationPlace } from '../types.js';
import type { StoredPoint } from './location-db.js';

/** 地球的平均半径（米） */
const earthRadius = 6_371_008.8;

export type Coordinates = { latitude: number; longitude: number };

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

/** 进入了、还没有离开的一个地点。holds 是这次进入还算不算数 */
export type Entered = { readonly placeId: string; readonly holds: boolean };

export type WhereTracker = {
  /** 接着看下一个点，照取得的先后给 */
  add(point: StoredPoint): void;
  /** 取得最后给的那个点时在哪个标记的地点里 */
  place(): LocationPlace | undefined;
  /** 看到这里为止进入了、还没有离开的，最近进入的在前。以后把它给 createWhereTracker，就从这里接着算 */
  entered(): readonly Entered[];
};

/**
 * 在哪个标记的地点里，一个点一个点地算。以进出的记录为准：手机判断进出时还看 Wi-Fi，两处只隔一两百米时坐标分不开、它
 * 分得开。坐标只用来补漏：
 * - 漏报了离开：进入以后有一个点扣掉精度还在半径外面，那次进入就作废。之后的点太不准、说明不了什么时，不能把它变回来，
 *   要再次进入，或有准的点在半径以内；
 * - 漏报了进入、刚标记还没有记录：最后的点准、又在半径以内，算在最近的那个里；正是报离开它的点不算
 */
export function createWhereTracker(
  places: readonly LocationPlace[],
  from: readonly Entered[] = [],
): WhereTracker {
  let entered = from;
  let latest: StoredPoint | undefined;
  const placeOf = (id: string) => places.find((place) => place.id === id);
  const inside = (point: StoredPoint, place: LocationPlace) =>
    metersBetween(point, place) <= place.radius && point.accuracy <= place.radius;
  const outside = (point: StoredPoint, place: LocationPlace) =>
    metersBetween(point, place) - point.accuracy > place.radius;

  return {
    add(point) {
      latest = point;
      const { reason, placeId } = point;
      const moved = placeId !== undefined && (reason === 'enter' || reason === 'leave');
      entered = entered.flatMap((one) => {
        const place = placeOf(one.placeId);
        if (!place || (moved && one.placeId === placeId)) return [];
        if (inside(point, place)) return [{ ...one, holds: true }];
        return [outside(point, place) ? { ...one, holds: false } : one];
      });
      if (moved && reason === 'enter') entered = [{ placeId, holds: true }, ...entered];
    },
    place() {
      const recorded = entered.find(({ holds }) => holds);
      if (recorded) return placeOf(recorded.placeId);
      const point = latest;
      if (!point) return undefined;
      return places
        .filter((place) => !(point.reason === 'leave' && point.placeId === place.id))
        .filter((place) => inside(point, place))
        .sort((a, b) => metersBetween(point, a) - metersBetween(point, b))[0];
    },
    entered: () => entered,
  };
}
