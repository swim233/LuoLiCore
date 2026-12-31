import { formatLocal } from '../tasks/schedule.js';
import { dayText, historyErrors, historyToolName } from './history-texts.js';
import type { StoredPoint } from './location-db.js';
import { oneLine, timelyNote } from './texts.js';

// 原始位置记录给模型的字（ADR-0041）：工具的说明、结果、报错。都是用户审定的，原文在
// .handoff/android/location-records/texts.md

export const recordsToolName = 'get_raw_location_history';

/** 一次最多查几天、返回几条，一次回复最多查几次 */
export const recordsLimits = { days: 7, points: 300, queries: 3 };

/** 这一次没有查询历史位置的工具时，不提它 */
export const recordsDescription = (canRecall: boolean) =>
  `此工具用于查询用户的手机上报的原始位置记录，逐条列出时刻、坐标、误差和上报触发来源，不作归纳。需要坐标，或需要分析用户的移动过程（如路线、速度、某一时刻的位置）时使用${
    canRecall ? `；仅需知道用户到过哪些地方时，使用 ${historyToolName}` : ''
  }。用户的问题与用户过去的行踪无关时，不要使用此工具。查询结果仅在此次回复中可见，之后的回复需要时重新查询。回复中不要写出坐标。${timelyNote}`;

export const recordsParams = {
  from: '开始时间，格式为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm。',
  to: `结束时间，格式与 from 相同；仅填写日期时包含当天。未填写时为 from 当天结束；可选。一次最多查询 ${recordsLimits.days} 天。`,
};

/** 存下来的结果，以后的回复、面板上看到的都是它 */
export const recordsQueriedText = '已查询用户的原始位置记录，查询结果仅在当次回复中可见。';

export const recordsErrors = {
  badTime: 'from 和 to 须为 YYYY-MM-DD 或 YYYY-MM-DD HH:mm 格式的时间。',
  reversed: historyErrors.reversed,
  future: 'from 不可晚于当前时间。',
  tooLong: `一次最多查询 ${recordsLimits.days} 天，请分次查询。`,
  /** keepDays 是点留几天；这一次没有查询历史位置的工具时，不提它 */
  tooOld: (keepDays: number, canRecall: boolean) =>
    `原始位置记录仅保留 ${keepDays} 天${
      canRecall ? `，更早的位置请使用 ${historyToolName} 查询` : ''
    }。`,
  tooManyPoints: (count: number) =>
    `此期间共有 ${count} 条位置记录，一次最多返回 ${recordsLimits.points} 条，请缩小时间范围。`,
  tooManyQueries: `此次回复中查询用户的原始位置记录已达 ${recordsLimits.queries} 次上限，此次调用未执行。请依据已有的查询结果回答用户。`,
  /** 执行时已经不是用户自己的会话了；不说有没有记录 */
  refused: '此会话无法查询用户的原始位置记录。',
};

export const noRecordsText = '没有此期间的位置记录：用户的手机未上报位置，或记录已被用户删除。';

/** 上报的一个点，进出的写明是哪个地点；地点已经删掉的没有 place */
export type PlacedPoint = Pick<
  StoredPoint,
  'at' | 'latitude' | 'longitude' | 'accuracy' | 'reason'
> & { place?: string };

/** 上报触发来源 */
function reasonText({ reason, place }: PlacedPoint): string {
  if (reason === 'scheduled') return '定时上报';
  if (reason === 'requested') return '查询时上报';
  const where = place === undefined ? '已删除的地点' : `「${oneLine(place)}」`;
  return `${reason === 'enter' ? '进入' : '离开'}${where}`;
}

/** 查询的结果：一个点一行，照取得的先后，每天前面写日期。from、to 是查询的起止，照第一行里的写法 */
export function recordsText({
  from,
  to,
  points,
}: {
  from: string;
  to: string;
  points: readonly PlacedPoint[];
}): string {
  if (points.length === 0) return noRecordsText;
  const lines: string[] = [];
  let today: string | undefined;
  for (const point of points) {
    const at = formatLocal(new Date(point.at));
    const [date, clock] = [at.slice(0, 10), at.slice(11)];
    if (date !== today) lines.push(dayText(date));
    today = date;
    lines.push(
      [
        clock,
        `${point.latitude.toFixed(4)},${point.longitude.toFixed(4)}`,
        `误差 ${Math.round(point.accuracy)} 米`,
        reasonText(point),
      ].join('  '),
    );
  }
  const range = from === to ? from : `${from} 至 ${to}`;
  return [`用户的手机在 ${range} 上报的位置记录，共 ${points.length} 条：`, ...lines].join('\n');
}
