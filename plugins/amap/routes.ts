import { z } from 'zod';
import { cut, listOf, numberOf, objectOf, textOf, type Json } from './client.js';
import * as texts from './texts.js';
import { distanceText, durationText } from './units.js';

// 查路线：参数，和把返回写成给她看的字

const modes = ['walking', 'bicycling', 'driving', 'transit'] as const;
export type Mode = (typeof modes)[number];

/** 公交最多给几个方案 */
export const maxPlans = 2;
/** 途经路段最多写几段 */
const maxRoads = 8;
/** 停运的提示最多多少个字：是高德的原话，平常不到二十个字 */
const maxNoticeChars = 60;

const latitude = () => z.number().min(-90).max(90);
const longitude = () => z.number().min(-180).max(180);

export const routeInput = z.object({
  origin_latitude: latitude().describe(texts.routeInput.originLatitude),
  origin_longitude: longitude().describe(texts.routeInput.originLongitude),
  destination_latitude: latitude().describe(texts.routeInput.destinationLatitude),
  destination_longitude: longitude().describe(texts.routeInput.destinationLongitude),
  mode: z.enum(modes).describe(texts.routeInput.mode),
});

export type RouteResult = { count: number; text: string };

export const noRoute: RouteResult = { count: 0, text: texts.noRoute };

/** 步行、骑行、驾车的返回：只写第一条路线 */
export function pathResult(mode: Mode, body: Json): RouteResult {
  const [path] = listOf(objectOf(body.route).paths);
  const distance = numberOf(path?.distance);
  if (!path || distance === undefined) return noRoute;
  const steps = listOf(path.steps);
  const cost = objectOf(path.cost);
  // 步行、驾车的用时在 cost 里，骑行的在外面一层
  const seconds = numberOf(cost.duration) ?? numberOf(path.duration);
  const tolls = numberOf(cost.tolls);
  const lights = numberOf(cost.traffic_lights);
  const overview = [
    `全程 ${distanceText(distance)}`,
    ...(seconds === undefined ? [] : [`预计用时 ${durationText(seconds)}`]),
    ...(tolls ? [`过路费 ${tolls} 元`] : []),
    ...(lights ? [`途经红绿灯 ${lights} 个`] : []),
  ].join('，');
  const roads = mainRoads(steps);
  return {
    count: 1,
    text: [
      `${texts.modeNames[mode]}路线：${overview}。`,
      ...(roads.length === 0 ? [] : [`途经路段：${roads.join('，')}。`]),
    ].join('\n'),
  };
}

/** 途经的路：同一条路连着的几段并成一段，没有名字的不写；太多时留最长的几段，仍照走的先后 */
function mainRoads(steps: readonly Json[]): string[] {
  const roads: Array<{ name: string; meters: number }> = [];
  for (const step of steps) {
    const name = textOf(step.road_name);
    const meters = numberOf(step.step_distance);
    if (name === undefined || meters === undefined) continue;
    const last = roads.at(-1);
    if (last?.name === name) last.meters += meters;
    else roads.push({ name, meters });
  }
  const longest = new Set([...roads].sort((a, b) => b.meters - a.meters).slice(0, maxRoads));
  return roads
    .filter((road) => longest.has(road))
    .map(({ name, meters }) => `${name} ${distanceText(meters)}`);
}

/** 公交的返回 */
export function transitResult(body: Json): RouteResult {
  const plans = listOf(objectOf(body.route).transits)
    .map(planText)
    .filter((plan) => plan !== undefined)
    .slice(0, maxPlans);
  if (plans.length === 0) return noRoute;
  return {
    count: plans.length,
    text: [
      `${texts.modeNames.transit}路线，共 ${plans.length} 个方案：`,
      ...plans.map((plan, index) => `方案 ${index + 1}：${plan}`),
    ].join('\n'),
  };
}

/** 一个公交方案：一行总的，一行怎么走 */
function planText(plan: Json): string | undefined {
  const legs = listOf(plan.segments).flatMap(segmentLegs);
  if (legs.length === 0) return undefined;
  const cost = objectOf(plan.cost);
  const seconds = numberOf(cost.duration);
  const fare = numberOf(cost.transit_fee);
  // 方案里写的步行总长，跨城时是空的，所以自己加
  const walked = legs.reduce<number>((sum, leg) => sum + (typeof leg === 'number' ? leg : 0), 0);
  const overview = [
    ...(seconds === undefined ? [] : [`预计用时 ${durationText(seconds)}`]),
    ...(fare ? [`票价 ${fare} 元`] : []),
    ...(walked === 0 ? [] : [`步行 ${distanceText(walked)}`]),
  ].join('，');
  const way = legs
    .map((leg) => (typeof leg === 'number' ? `步行 ${distanceText(leg)}` : leg))
    .join('；');
  return `${overview === '' ? '' : `${overview}。\n`}${way}。`;
}

/** 方案里的一段拆成几样，照走的先后：数是步行多少米，字是坐什么车 */
function segmentLegs(segment: Json): Array<number | string> {
  const walking = numberOf(objectOf(segment.walking).distance);
  // 同一段有几条线能坐时，只写第一条
  const [line] = listOf(objectOf(segment.bus).buslines);
  const train = objectOf(segment.railway);
  const trainName = textOf(train.trip) ?? textOf(train.name);
  const taxi = numberOf(objectOf(segment.taxi).distance);
  return [
    ...(walking ? [walking] : []),
    ...(line ? [rideText(lineName(textOf(line.name) ?? ''), line)] : []),
    ...(trainName === undefined ? [] : [rideText(`火车 ${trainName}`, train)]),
    ...(taxi ? [`乘坐出租车 ${distanceText(taxi)}`] : []),
  ];
}

function rideText(name: string, ride: Json): string {
  const from = textOf(objectOf(ride.departure_stop).name);
  const to = textOf(objectOf(ride.arrival_stop).name);
  // 只数了中间经过的站，加上下车的那一站
  const between = numberOf(ride.via_num);
  const notice = noticeOf(ride.bus_time_tips);
  const parts = [
    `乘坐${name}`,
    ...(from !== undefined && to !== undefined ? [`从${from}到${to}`] : []),
    ...(between === undefined ? [] : [`乘坐 ${between + 1} 站`]),
  ];
  return parts.join('，') + (notice === undefined ? '' : `（${notice}）`);
}

/**
 * 此刻坐不上、可能坐不上时，高德给的一句提示，官方文档里没有写它。看不见的字符（零宽的、改变文字方向的）去掉；一个字都
 * 没有的（是空的、只有括号）当作没有，免得写出一对空括号
 */
function noticeOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = textOf(value.replace(/\p{Cf}/gu, ''));
  return text !== undefined && /\p{L}/u.test(text) ? cut(text, maxNoticeChars) : undefined;
}

/** 高德的线路名带着起点站和终点站，如「12路(甲站--乙站)」，终点站就是开往的方向：写成「12路（乙站方向）」 */
function lineName(name: string): string {
  const match = /^(.+?)[(（][^()（）]+?--([^()（）]+)[)）]$/.exec(name);
  return match ? `${match[1]}（${match[2]}方向）` : name;
}
