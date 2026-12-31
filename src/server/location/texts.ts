import { formatLocal } from '../tasks/schedule.js';
import type { LocationPlace, LocationResponse } from '../types.js';
import type { StoredPoint } from './location-db.js';

// 位置给模型的字（ADR-0041）：请求末尾的 <location>、查询位置和调整间隔两个工具的说明和结果（历史位置的在 history-texts.ts，原始位置
// 记录的在 records-texts.ts）。都是用户审定的，原文在 .handoff/android/a4-tell/texts.md

export const locateToolName = 'get_user_location';
export const intervalToolName = 'set_location_interval';

/** 平时多少分钟上报一次 */
export const defaultMinutes = 60;

/** 用户起的地点名、服务给的城市名都是外来的字：压成一行 */
export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
/** 放进 <location> 里的，另把 <location、</location 开头的 < 转义（不分大小写），关不上这一块 */
const inBlock = (text: string) => oneLine(text).replace(/<(?=\/?location)/gi, '&lt;');

/** 这个点离现在多久 */
function ago(point: StoredPoint, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(point.at)) / 60_000);
  if (minutes < 1) return '刚刚';
  return minutes < 60 ? `${minutes} 分钟前` : `${Math.floor(minutes / 60)} 小时前`;
}

const reportedAt = (point: StoredPoint, now: Date) =>
  `${formatLocal(new Date(point.at))}（${ago(point, now)}）`;
const restored = (until: Date) => `至 ${formatLocal(until)} 恢复为 ${defaultMinutes} 分钟`;

/** 最近一个点：在哪个标记的地点里、那里的城市名，没有、不知道时没有 */
export type Whereabouts = {
  point: StoredPoint;
  place: Pick<LocationPlace, 'name'> | undefined;
  city: string | undefined;
  now: Date;
};

/** 请求末尾的那一块；地点、城市都没有时没有。canLocate 是这一次有没有查询位置的工具，没有时不提它 */
export function locationBlock(
  { point, place, city, now }: Whereabouts,
  canLocate: boolean,
): string | undefined {
  const where = [
    ...(place ? [`在用户标记的地点「${inBlock(place.name)}」`] : []),
    ...(city ? [inBlock(city)] : []),
  ];
  if (where.length === 0) return undefined;
  const query = canLocate ? `需要用户即时的准确位置时，使用 ${locateToolName} 查询。` : '';
  return [
    '<location>',
    `用户的手机最近一次上报的位置：${reportedAt(point, now)}，${where.join('，')}。`,
    `此为背景信息，并非用户的消息。对话内容与用户的位置无关时，不要提起用户的位置，也不要依据此信息新增记忆。${query}回复时不要输出 <location> 标签。`,
    '</location>',
  ].join('\n');
}

/** 查位置的三个工具说明的最后一句 */
export const timelyNote = '位置信息具有时效性，据此新增记忆时须写明日期。';

export const locateDescription = `此工具用于查询用户的即时位置，查询结果包含坐标。回答用户的问题需要知道用户在哪里，而请求末尾 <location> 中的信息不够用时使用：需要用户的准确位置（如查找用户附近的店铺、规划路线），<location> 中的上报时间较早，或请求末尾没有 <location>。此时直接使用此工具查询，不要询问用户在哪里。用户的问题与用户的位置无关时，不要使用此工具。记忆和对话中提到的用户所在地，不代表用户当前位于该地。查询结果仅在此次回复中可见，之后的回复需要时重新查询。回复中不要写出坐标。${timelyNote}`;

/** 存下来的结果，以后的回复、面板上看到的都是它 */
export const locatedText = '已查询用户的位置，查询结果仅在当次回复中可见。';
/** 执行时已经不是用户自己的会话了（设置里的 owner 换了人），以错误结束；不说有没有位置 */
export const locateRefusedText = '此会话无法查询用户的位置。';
export const intervalRefusedText = '此会话无法调整用户的手机上报位置的间隔。';

export const nowhereText = '用户的手机最近 24 小时内未上报位置，请询问用户在哪里。';
/** 末尾的说明：这一次没有从手机取到新的 */
export const missedText =
  '此次未能从用户的手机取得即时位置，以上为用户的手机最近一次上报的位置，用户可能已离开该处。';

/** 查询的结果。road 是附近的道路，不知道时没有；间隔没有改过时不写；missed 是这一次没有从手机取到新的 */
export function locationText({
  point,
  place,
  city,
  road,
  now,
  interval,
  missed,
}: Whereabouts & {
  road: string | undefined;
  interval: LocationResponse['interval'];
  missed: boolean;
}): string {
  return [
    `上报时间：${reportedAt(point, now)}`,
    ...(place ? [`地点：${oneLine(place.name)}（用户标记的地点）`] : []),
    ...(city ? [`城市：${oneLine(city)}`] : []),
    ...(road ? [`附近的道路：${road}`] : []),
    `坐标：纬度 ${point.latitude.toFixed(4)}，经度 ${point.longitude.toFixed(4)}，误差约 ${Math.round(point.accuracy)} 米`,
    ...(interval.until === undefined
      ? []
      : [`手机上报位置的间隔：${interval.minutes} 分钟，${restored(new Date(interval.until))}`]),
    ...(missed ? [missedText] : []),
  ].join('\n');
}

/** 查询的那一行后面给人看的字：什么时候上报的 */
export function reportedText({ point, now }: Pick<Whereabouts, 'point' | 'now'>): string {
  const when = ago(point, now);
  return when === '刚刚' ? when : `${when}上报`;
}

export const intervalDescription = `此工具用于调整用户的手机上报位置的时间间隔。手机默认每 ${defaultMinutes} 分钟上报一次；用户进出标记的地点、使用 ${locateToolName} 查询时，手机会另行上报，无需为此调整间隔。仅在完成用户的要求需要手机更频繁或更少地上报位置时使用。间隔越短，手机耗电越多。超过 hours 指定的时长后，间隔自动恢复为 ${defaultMinutes} 分钟。`;

export const intervalChangedText = (minutes: number, until: Date) =>
  `已将手机上报位置的间隔调整为 ${minutes} 分钟，${restored(until)}。`;

export const intervalResetText = `手机上报位置的间隔已恢复为 ${defaultMinutes} 分钟。`;

/** 结果里恢复的钟点 */
export const restoredAt = (result: string) => /至 \S+ (\d\d:\d\d) 恢复/.exec(result)?.[1];
