// 发给模型的字、面板上的字，都收在这里。用户逐字审过，原文在 .handoff/android/amap/texts.md，改之前先问

import type { Mode } from './routes.js';

export const placesName = 'search_places';
export const routeName = 'plan_route';

export const placesDescription =
  '此工具用于在高德地图中查找地点，如餐馆、店铺、车站、景点。查找某个坐标附近的地点时，填写 latitude 和 longitude；查找某个城市中的地点时，填写 city。坐标须来自用户的消息或工具的结果，不要自行估计。此工具仅能查找中国境内的地点。查询结果仅在此次回复中可见，之后的回复需要时重新查询。';

export const placesInput = {
  keywords: '要查找的地点的名称或类别，如「火锅」「博物馆」。仅填写一个关键词。',
  latitude: '纬度。填写时查找此坐标附近的地点，须与 longitude 同时填写；可选。',
  longitude: '经度。须与 latitude 同时填写；可选。',
  radius: '查找距离坐标多少米以内的地点，100 至 50000，未填写时为 2000。仅在填写坐标时有效；可选。',
  city: '查找此城市中的地点。填写中文的城市名称，如「杭州市」。未填写坐标时须填写。',
};

/** canSearch 是这一次有没有 search_places，没有时不提它 */
export const routeDescription = (canSearch: boolean) =>
  `此工具用于在高德地图中查询从出发地到目的地的路线，查询结果包含路线的距离、预计用时和途经的主要路段。出发地和目的地均须填写坐标${
    canSearch ? '；仅知道地点的名称时，先使用 search_places 查找该地点的坐标' : ''
  }。坐标须来自用户的消息或工具的结果，不要自行估计。此工具仅能查询中国境内的路线。查询结果仅在此次回复中可见，之后的回复需要时重新查询。`;

export const routeInput = {
  originLatitude: '出发地的纬度。',
  originLongitude: '出发地的经度。',
  destinationLatitude: '目的地的纬度。',
  destinationLongitude: '目的地的经度。',
  mode: '出行方式。walking 为步行，bicycling 为骑行，driving 为驾车，transit 为公共交通。',
};

/** 出行方式的名称：结果的开头、面板上那一行都用它 */
export const modeNames: Readonly<Record<Mode, string>> = {
  walking: '步行',
  bicycling: '骑行',
  driving: '驾车',
  transit: '公共交通',
};

// ─── 找地方的结果 ───

export const foundNearby = (radius: number, count: number) =>
  `在指定坐标 ${radius} 米以内找到 ${count} 个地点，由近到远：`;
export const foundInCity = (city: string, count: number) => `在${city}找到 ${count} 个地点：`;
export const noPlaces = '未找到符合条件的地点。可更换关键词，或扩大查找范围。';

// ─── 路线的结果 ───

export const noRoute = '未找到从出发地到目的地的路线。可更换出行方式。';

// ─── 参数有误 ───

export const keywordsEmpty = 'keywords 不可为空。';
export const keywordsTooLong = (max: number) => `keywords 不可超过 ${max} 个字符。`;
export const halfPoint = 'latitude 和 longitude 须同时填写。';
export const nowhere = '未填写坐标时须填写 city。';

// ─── 出错 ───

export const abroad = '高德地图无法查询中国境外的地点。';
export const tooFar = '出发地与目的地距离过远，无法查询此出行方式的路线。';
export const placesSpent = (limit: number) =>
  `今日在高德地图中查找地点的次数已用完（每天最多 ${limit} 次）。`;
export const routesSpent = (limit: number) =>
  `今日在高德地图中查询路线的次数已用完（每天最多 ${limit} 次）。`;
export const replySpent = (limit: number) =>
  `此次回复中查询高德地图已达 ${limit} 次上限，此次调用未执行。请依据已有的查询结果回答用户。`;
export const accountSpent = '高德地图账号的查询额度已用完。';
export const badKey = '高德地图的 API key 无效，或 API key 的类型不是「Web 服务」。';
export const networkFailed = '高德地图查询失败：网络错误。';
export const failed = (reason: string) => `高德地图查询失败：${reason}。`;

// ─── 以后的回复里，这两次调用的结果 ───

export const placesLater = '已在高德地图中查找地点，查询结果仅在当次回复中可见。';
export const routeLater = '已在高德地图中查询路线，查询结果仅在当次回复中可见。';

// ─── 面板 ───

export const pluginTitle = '高德地图';
export const pluginSummary = '经高德地图查找地点、查询路线。';
export const placesTitle = '查找地点';
export const routeTitle = '查询路线';
/** 「查找地点」后面的那一句 */
export const placesFound = (keywords: string, count: number) => `${keywords} · ${count} 个地点`;

export const keyMeta = {
  title: 'API key',
  description: '在高德开放平台创建，服务平台须选择「Web 服务」，无需开启数字签名。',
};
export const placesLimitMeta = {
  title: '每日查找地点上限',
  description: '到达后当天不再查找地点。',
  unit: '次',
};
export const routesLimitMeta = {
  title: '每日查询路线上限',
  description: '到达后当天不再查询路线。',
  unit: '次',
};
/** 用量条的名称 */
export const placesQuota = '今日查找地点';
export const routesQuota = '今日查询路线';

/** 「测试」不通时的一句（照在线搜索的样子，不带句号） */
export const probeFailed = {
  wrongType: 'API key 的类型不是「Web 服务」',
  badKey: 'API key 无效',
  timeout: '请求超时',
  network: '网络错误',
  other: (reason: string) => `请求失败（${reason}）`,
};
