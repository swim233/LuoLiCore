import { z } from 'zod';
import type { Logger } from '../../core/index.js';
import { clip } from '../clip.js';
import { ServiceError, type ServiceLayer } from '../services/layer.js';
import type { Clock } from '../tasks/service.js';
import type { StoredPoint } from './location-db.js';
import type { Coordinates } from './where.js';

// 坐标换成城市名（ADR-0041）。来源现在只有和风天气；换来源时只改 qweatherCity

/**
 * 城市名的来源：给两位小数的坐标（约一公里），问出那里叫什么，那里没有名字时为 null，出错时抛出。此刻用不了时返回
 * undefined，不问
 */
export type CitySource = (at: {
  latitude: string;
  longitude: string;
}) => Promise<string | null> | undefined;

/** 只记错误的种类：原文里可能有坐标 */
export const logCityFailure = (logger: Logger, error: unknown) =>
  logger.warn(
    { error: error instanceof ServiceError ? error.kind : (error as Error).name },
    'location.city_failed',
  );

/** 发给来源的坐标：两位小数 */
export const roughOf = ({ latitude, longitude }: Coordinates) => ({
  latitude: latitude.toFixed(2),
  longitude: longitude.toFixed(2),
});

type Point = Pick<StoredPoint, 'id' | 'latitude' | 'longitude'>;

/** 外来的地名最多多少个字：来源给了一大段时不能整段进请求。最长的省、市、区不到三十个字 */
const maxNameChars = 60;
/** 外来的地名压成一行、截短 */
export const tidyName = (name: string) => clip(name.replace(/\s+/g, ' ').trim(), maxNameChars);

/** 用户的手机最近一个点的城市名。只在内存里留这一个，不攒、不进库：和风天气的条款不许存 */
export type CityNames = {
  /** 最近一个点是它：没问过那里时在后台问。出错的不重试，等下一个点 */
  look(point: Point): void;
  /** 问到了的才有，不去问 */
  known(point: Point): string | undefined;
  /** 同 look，另外等它问完，最多 ms 毫秒 */
  wait(point: Point, ms: number): Promise<void>;
  forget(): void;
};

/** 问过的一处。name 为 null 是那里没有名字；没有 name 又不在问，是出错了；pointId 是为哪个点问的 */
type Asked = { key: string; pointId: string; name?: string | null; asking?: Promise<void> };

export function createCityNames(source: CitySource, logger: Logger, clock: Clock): CityNames {
  let last: Asked | undefined;
  const keyOf = (rough: ReturnType<typeof roughOf>) => `${rough.latitude},${rough.longitude}`;

  function look(point: Point): void {
    const rough = roughOf(point);
    const key = keyOf(rough);
    if (last?.key === key) {
      if (last.asking || last.name !== undefined || last.pointId === point.id) return;
    }
    last = undefined;
    const asked = source(rough);
    if (!asked) return;
    const mine: Asked = { key, pointId: point.id };
    last = mine;
    mine.asking = asked
      .then(
        // 全是空白的当作那里没有名字
        (name) => void (mine.name = tidyName(name ?? '') || null),
        (error: unknown) => logCityFailure(logger, error),
      )
      .finally(() => delete mine.asking);
  }

  const known = (point: Point) =>
    last?.key === keyOf(roughOf(point)) ? (last.name ?? undefined) : undefined;

  return {
    look,
    known,
    async wait(point, ms) {
      look(point);
      if (!last?.asking) return;
      const { promise: late, resolve } = Promise.withResolvers<void>();
      const timer = clock.setTimeout(resolve, ms);
      await Promise.race([last.asking, late]);
      clock.clearTimeout(timer);
    },
    forget() {
      last = undefined;
    },
  };
}

const found = z.object({
  location: z
    .array(z.object({ country: z.string(), adm1: z.string(), adm2: z.string(), name: z.string() }))
    .min(1),
});

/** 「北京市」和「北京」算同一个名字 */
const bare = (name: string) => name.replace(/(市|特别行政区)$/, '');
/** 从大到小的几级地名连成一个，中间留空格：没有的不写，同名的只写第一个 */
export const joinNames = (parts: ReadonlyArray<string | undefined>) =>
  parts
    .filter((part) => part !== undefined && part !== '')
    .filter((part, at, all) => !all.slice(0, at).some((one) => bare(one!) === bare(part!)))
    .join(' ');

/** 和风天气的城市查询。国内写「省 市 区」，国外写「国家 一级行政区 地点」，照和风给的写法，同名的只写第一个 */
export function qweatherCity(layer: Pick<ServiceLayer, 'services' | 'call'>): CitySource {
  return ({ latitude, longitude }) => {
    if (!layer.services.some(({ name }) => name === 'qweather')) return undefined;
    return (async () => {
      let body: string;
      try {
        // 经度在前。不写 lang 时，港澳台给繁体，国外有的给当地的文字
        const params = { location: `${longitude},${latitude}`, lang: 'zh' };
        ({ body } = await layer.call('qweather', 'city_lookup', params));
      } catch (error) {
        // 那里没有地点（如海上）时回 400
        if (error instanceof ServiceError && error.status === 400) return null;
        throw error;
      }
      const { country, adm1, adm2, name } = found.parse(JSON.parse(body)).location[0]!;
      const parts = country === '中国' ? [adm1, adm2, name] : [country, adm1, name];
      return joinNames(parts);
    })();
  };
}
