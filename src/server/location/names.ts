import type { Logger } from '../../core/index.js';
import type { AddressResult } from '../../plugin-api.js';
import type { Clock } from '../tasks/service.js';
import { joinNames, logCityFailure, roughOf, tidyName, type CitySource } from './city.js';
import { metersBetween, type Coordinates } from './where.js';

// 她查历史位置时，没有标记的几处现查叫什么（ADR-0041）。先问插件（高德），没有时问和风天气。查到的不缓存、不存：两家的条款都
// 不许

/** 一次最多查几处 */
const maxSpots = 20;
/** 同时查几处 */
const atOnce = 3;
/** 一次合计最多等多久 */
const totalMs = 10_000;
/** 相隔这么多米以内的算一处，只查一次 */
const sameSpotMeters = 100;

/** 误差超过多少米就不要路名：那时给出路名反而误导 */
export const maxRoadAccuracy = 200;

/**
 * 查坐标在什么地方，来自插件（见 plugin-host/extensions.ts 的 address），查不到的项没有。没有插件能查、查不到、出错时是
 * undefined，signal 中止时马上是 undefined。不抛错
 */
export type AddressSource = (
  at: Coordinates,
  signal: AbortSignal,
) => Promise<Readonly<AddressResult> | undefined>;

/** 查过的一处，没有查到时没有 name */
export type Spot = Coordinates & { name?: string };

export type SpotNames = {
  /**
   * 查这几个坐标的地名，返回各自算在哪一处。ms 是在那里待了多久，久的先查。known 是以前查过的，查到了的不再查；这一次的也
   * 加进去。不抛错，signal 中止时马上返回
   */
  look(
    places: ReadonlyArray<Coordinates & { accuracy: number; ms: number }>,
    signal: AbortSignal,
    known: Spot[],
  ): Promise<Spot[]>;
};

export function createSpotNames({
  address,
  city,
  logger,
  clock,
}: {
  address: AddressSource;
  city: CitySource;
  logger: Logger;
  clock: Clock;
}): SpotNames {
  async function ask(spot: Spot, precise: boolean, signal: AbortSignal): Promise<string> {
    // 约 10 米：够查到街道
    const at = {
      latitude: Number(spot.latitude.toFixed(4)),
      longitude: Number(spot.longitude.toFixed(4)),
    };
    const { province, city: town, district, road } = (await address(at, signal)) ?? {};
    const found = tidyName(joinNames([province, town, district, precise ? road : undefined]));
    if (found !== '' || signal.aborted) return found;
    return tidyName((await city(roughOf(spot))) ?? '');
  }

  return {
    async look(places, signal, known) {
      // 各处合计待了多久；坐标都不准时，路名多半是错的
      const wanted = new Map<Spot, { ms: number; precise: boolean }>();
      const spots = places.map((place) => {
        let spot = known.find((one) => metersBetween(one, place) <= sameSpotMeters);
        if (!spot) known.push((spot = { latitude: place.latitude, longitude: place.longitude }));
        const { ms, precise } = wanted.get(spot) ?? { ms: 0, precise: false };
        wanted.set(spot, {
          ms: ms + place.ms,
          precise: precise || place.accuracy <= maxRoadAccuracy,
        });
        return spot;
      });
      const queue = [...wanted]
        .filter(([spot]) => spot.name === undefined)
        .sort(([, a], [, b]) => b.ms - a.ms)
        .slice(0, maxSpots);
      if (queue.length === 0) return spots;

      const late = new AbortController();
      const timer = clock.setTimeout(() => late.abort(), totalMs);
      const stop = AbortSignal.any([signal, late.signal]);
      const { promise: stopped, resolve } = Promise.withResolvers<undefined>();
      stop.addEventListener('abort', () => resolve(undefined), { once: true });
      if (stop.aborted) resolve(undefined);
      await Promise.all(
        Array.from({ length: atOnce }, async () => {
          for (let next; !stop.aborted && (next = queue.shift());) {
            const [spot, { precise }] = next;
            const asking = ask(spot, precise, stop).catch(
              (error: unknown) => void logCityFailure(logger, error),
            );
            const name = await Promise.race([asking, stopped]);
            if (name) spot.name = name;
          }
        }),
      );
      clock.clearTimeout(timer);
      return spots;
    },
  };
}
