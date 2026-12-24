import { ToolError } from '@luoli/plugin-api';
import { z } from 'zod';
import { listOf, locationParam, numberOf, objectOf, textOf, type Json } from './client.js';
import { fromAmap, inChina, type Point } from './coords.js';
import * as texts from './texts.js';
import { distanceText } from './units.js';

// 找地方：检查参数、拼请求、把返回写成给她看的字

const maxPlaces = 10;
const defaultRadius = 2000;
/**
 * 范围在这么多米以内时要最近的几个，更大时要最相关的几个：范围小时问的多半是附近有什么、最近的是哪个；范围大时找的多半是
 * 一个有名字的地方，照距离它常常排不进前几个
 */
const nearestWithin = 5000;
/** 高德的上限 */
const maxKeywordChars = 80;

export const placesInput = z.object({
  keywords: z.string().describe(texts.placesInput.keywords),
  latitude: z.number().min(-90).max(90).optional().describe(texts.placesInput.latitude),
  longitude: z.number().min(-180).max(180).optional().describe(texts.placesInput.longitude),
  radius: z.int().min(100).max(50_000).optional().describe(texts.placesInput.radius),
  city: z.string().optional().describe(texts.placesInput.city),
});

export type PlacesRequest = {
  path: string;
  params: Record<string, string>;
  /** 结果的第一行，count 是找到几个 */
  heading: (count: number) => string;
  /** 找这一点附近的；没有时是在城市里找 */
  near?: Point;
  /** 高德给的这个地方算不算 */
  accepts: (place: Json) => boolean;
};

/** 照她填的拼请求；填得不对、坐标明显在国外时抛 ToolError。坐标和城市都填了时用坐标 */
export function placesRequest(input: z.output<typeof placesInput>): PlacesRequest {
  const keywords = input.keywords.trim();
  if (!keywords) throw new ToolError(texts.keywordsEmpty);
  if ([...keywords].length > maxKeywordChars) {
    throw new ToolError(texts.keywordsTooLong(maxKeywordChars));
  }
  const common = { keywords, page_size: String(maxPlaces), show_fields: 'business' };
  const { latitude, longitude, radius = defaultRadius } = input;
  if (latitude !== undefined && longitude !== undefined) {
    const near = { latitude, longitude };
    if (!inChina(near)) throw new ToolError(texts.abroad);
    return {
      path: '/v5/place/around',
      params: {
        ...common,
        location: locationParam(near),
        radius: String(radius),
        sortrule: radius <= nearestWithin ? 'distance' : 'weight',
      },
      heading: (count) => texts.foundNearby(radius, count),
      near,
      accepts: () => true,
    };
  }
  if (latitude !== undefined || longitude !== undefined) throw new ToolError(texts.halfPoint);
  const city = input.city?.trim();
  if (!city) throw new ToolError(texts.nowhere);
  return {
    path: '/v5/place/text',
    params: { ...common, region: city, city_limit: 'true' },
    heading: (count) => texts.foundInCity(city, count),
    accepts: (place) => isInCity(place, city),
  };
}

/**
 * 高德认不出城市名时不报错，从全国各地找了给，所以自己核对一遍。名称的写法不一定相同（「杭州」「浙江省杭州市」、
 * 「延边州」），去掉末尾的「市」「州」这类字再比；填的是区、县、省的也算。填的是「……市」时，省和区县里只比也叫「市」的
 * （直辖市、县级市）：不然填「吉林市」时，吉林省别的市的也算进来
 */
function isInCity(place: Json, city: string): boolean {
  const areas = [place.pname, place.adname]
    .map(textOf)
    .filter((area) => !city.endsWith('市') || area?.endsWith('市'));
  return [textOf(place.cityname), ...areas].some(
    (area) => area !== undefined && (area.includes(stem(city)) || city.includes(stem(area))),
  );
}

/** 去掉后只剩一个字的不去，如「杭州」 */
const stem = (area: string) =>
  area.replace(/(?<=..)(特别行政区|自治[区州县旗]|地区|[省市区县州盟旗])$/, '');

/** 返回写成给她看的字，连同找到几个 */
export function placesResult(
  body: Json,
  { heading, near, accepts }: Pick<PlacesRequest, 'heading' | 'near' | 'accepts'>,
): { count: number; text: string } {
  const places = listOf(body.pois).filter(
    (place) => textOf(place.name) !== undefined && accepts(place),
  );
  if (near) {
    const distance = (place: Json) => numberOf(place.distance) ?? Infinity;
    places.sort((a, b) => (distance(a) < distance(b) ? -1 : distance(a) > distance(b) ? 1 : 0));
  }
  const listed = places.slice(0, maxPlaces);
  if (listed.length === 0) return { count: 0, text: texts.noPlaces };
  return {
    count: listed.length,
    text: [heading(listed.length), ...listed.flatMap(placeLines)].join('\n'),
  };
}

function placeLines(place: Json, index: number): string[] {
  const business = objectOf(place.business);
  const distance = numberOf(place.distance);
  const address = addressOf(place);
  // 类别是「大类;中类;小类」，几个类别用「|」隔开：写第一个的小类
  const kind = textOf(textOf(place.type)?.split('|')[0]?.split(';').at(-1));
  const rating = numberOf(business.rating);
  const cost = numberOf(business.cost);
  const opening = textOf(business.opentime_today);
  const phone = textOf(business.tel)?.split(';').join('、');
  const point = pointOf(place.location);
  return [
    `${index + 1}. ${textOf(place.name)}`,
    ...[
      distance !== undefined && `距离指定坐标 ${distanceText(distance)}`,
      address && `地址：${address}`,
      kind && `类别：${kind}`,
      // 没有人评过、没有价格时可能写成 0
      rating && `评分：${rating}（满分 5 分）`,
      cost && `人均消费：${cost} 元`,
      opening && `今日营业时间：${opening}`,
      phone && `电话：${phone}`,
      point && `坐标：纬度 ${point.latitude.toFixed(4)}，经度 ${point.longitude.toFixed(4)}`,
    ].flatMap((line) => (line ? [`   ${line}`] : [])),
  ];
}

/** 地址：市、区加上街道门牌；街道门牌里已经写了市、区的不重复 */
function addressOf(place: Json): string {
  const street = textOf(place.address) ?? '';
  const area = [textOf(place.cityname), textOf(place.adname)].filter(
    (part, index, all) => part && !street.includes(part) && all.indexOf(part) === index,
  );
  return area.join('') + street;
}

/** 高德的「经度,纬度」换回 WGS-84 */
function pointOf(location: unknown): Point | undefined {
  const [longitude, latitude] = (textOf(location) ?? '').split(',').map(Number);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return undefined;
  return fromAmap({ latitude: latitude!, longitude: longitude! });
}
