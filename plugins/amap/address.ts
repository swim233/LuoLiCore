import { locationParam, objectOf, textOf, type AmapClient } from './client.js';
import type { Point } from './coords.js';

/** 坐标所在的地方。没有的项不给：直辖市、省直辖的县没有 city，没有门牌的地方没有 street、number */
export type Address = {
  /** 国内写「中国」。国外的坐标也查得到，这时各项是当地的文字或英文 */
  country?: string;
  province?: string;
  city?: string;
  district?: string;
  /** 乡镇、街道（社区那一级，不是路名） */
  township?: string;
  /** 路名和门牌号 */
  street?: string;
  number?: string;
  /** 城市编码，如 010；查公交路线要用 */
  cityCode?: string;
};

/** 查坐标（WGS-84）所在的地方（逆地理编码）。查不成抛 AmapError。结果不许存，见 docs/behavior/plugins.md */
export async function addressAt(
  client: AmapClient,
  point: Point,
  options: { key: string; signal: AbortSignal },
): Promise<Address> {
  const body = await client.get(
    '/v3/geocode/regeo',
    { location: locationParam(point), extensions: 'base' },
    options,
  );
  const parts = objectOf(objectOf(body.regeocode).addressComponent);
  const door = objectOf(parts.streetNumber);
  const found = {
    country: textOf(parts.country),
    province: textOf(parts.province),
    city: textOf(parts.city),
    district: textOf(parts.district),
    township: textOf(parts.township),
    street: textOf(door.street),
    number: textOf(door.number),
    cityCode: textOf(parts.citycode),
  };
  return Object.fromEntries(
    Object.entries(found).filter(([, value]) => value !== undefined),
  ) as Address;
}

export const isAbroad = ({ country }: Address) => country !== undefined && country !== '中国';
