import type { LocationPlace } from '../types.js';
import type { StoredPoint } from './location-db.js';
import { createWhereTracker, metersBetween, type Coordinates, type Entered } from './where.js';

// 从手机上报的点算出停留（ADR-0041）：从几点到几点，在哪。纯函数，不读库、不看现在几点

const hour = 3_600_000;

// 这几个是照真机试验（2026-12-26）估的，用一阵以后可能要改
/** 前后两个点在同一处，相隔不超过这么久时，算一直在那里：夜里手机会少报 */
export const sameStayMs = 6 * hour;
/** 同一个标记的地点里可以隔更久：离开会另外报，没有报就多半还在 */
const samePlaceMs = 12 * hour;
/** 前后两条停留之间空了这么久以上时，中间算无记录；短的算在路上 */
export const noRecordMs = 3 * hour;

/** 不在标记的地点里时，离这一条的第一个点多少米以内算同一处；精度比它差的点说明不了在不在 */
const nearMeters = 200;

/** 在一处停留的一段。时间是 ISO（UTC）。exact 是照进出的记录来的，不是照定时上报的点推算的 */
export type Stay = Coordinates & {
  readonly start: string;
  readonly startExact: boolean;
  readonly end: string;
  /** 为真时也说明这时离开了：之后再有同一处的点，另算一条 */
  readonly endExact: boolean;
  /** 在哪个标记的地点里；不在时、地点已经删掉时没有 */
  readonly placeId?: string;
  /** 这一条里精度最好的那个点的坐标、精度（米） */
  readonly accuracy: number;
};

/** 算到了哪里，之后从这里接着算 */
export type StaysState = {
  /** 进入了、还没有离开的地点 */
  readonly entered: readonly Entered[];
  /** 最后一条停留的第一个点在哪里，还没有停留时没有 */
  readonly anchor?: Coordinates;
};

/**
 * 一个点一个点地算。from 是以前算到了哪里，last 是那时的最后一条停留。这样分几次算和一次算完，结果一样：点到期以后，
 * 同一天查出来的不变
 */
export function createStays(
  places: readonly LocationPlace[],
  from: StaysState & { readonly last?: Stay } = { entered: [] },
) {
  const tracker = createWhereTracker(places, from.entered);
  const stays: Stay[] = from.last ? [from.last] : [];
  let { anchor } = from;

  /** 最后一条，后面的点接得上时才有 */
  const open = () => (stays.at(-1)?.endExact === false ? stays.at(-1) : undefined);
  const near = (point: StoredPoint, spare = 0) =>
    anchor !== undefined && metersBetween(anchor, point) - spare <= nearMeters;

  function begin(point: StoredPoint, more: Partial<Stay> = {}): void {
    const { at, latitude, longitude, accuracy } = point;
    anchor = { latitude, longitude };
    const exact = { startExact: point.reason === 'enter', endExact: false };
    stays.push({ start: at, end: at, ...exact, latitude, longitude, accuracy, ...more });
  }

  /** 最后一条延长到这个点 */
  function extend(point: StoredPoint, endExact = false): void {
    const last = stays.at(-1)!;
    // 报离开的那个点已经在外面了，不拿它当这一处的坐标
    const { latitude, longitude, accuracy } =
      point.accuracy < last.accuracy && point.reason !== 'leave' ? point : last;
    stays[stays.length - 1] = { ...last, end: point.at, endExact, latitude, longitude, accuracy };
  }

  return {
    /** 接着算下一个点，照取得的先后给 */
    add(point: StoredPoint): void {
      tracker.add(point);
      const here = tracker.place();
      const last = open();
      const longest = last?.placeId === undefined ? sameStayMs : samePlaceMs;
      const within = last && Date.parse(point.at) - Date.parse(last.end) <= longest;
      const same = within && last.placeId === here?.id;
      if (point.reason === 'leave') {
        const { placeId } = point;
        if (within && last.placeId === placeId && (placeId !== undefined || near(point))) {
          extend(point, true);
        } else if (here && same) {
          extend(point);
        } else if (placeId !== undefined) {
          // 之前没有在那里的记录，只知道这时离开了。这个点可能已经在外面很远，坐标用那个地点的
          const place = places.find(({ id }) => id === placeId);
          const at = place && { latitude: place.latitude, longitude: place.longitude };
          begin(point, {
            placeId,
            endExact: true,
            ...at,
            ...(place && { accuracy: place.radius }),
          });
        }
      } else if (here) {
        if (same) extend(point);
        else begin(point, { placeId: here.id });
      } else if (point.accuracy > nearMeters) {
        // 说明不了在不在：不开新的一条，也不算离开；对得上时算还在那里
        if (same && near(point, point.accuracy)) extend(point);
      } else if (same && near(point)) extend(point);
      else begin(point);
    },
    stays: stays as readonly Stay[],
    /**
     * 照最后给的那个点看，还在最后一条停留的那个标记的地点里。漏报了离开、只有一个不准的点说明已经出去了时，停留不因此断开，
     * 但不算还在。不在标记的地点里时离开了不会报，也不算
     */
    stillThere(): boolean {
      const place = tracker.place();
      return place !== undefined && open()?.placeId === place.id;
    },
    state: (): StaysState => ({ entered: tracker.entered(), ...(anchor && { anchor }) }),
  };
}
