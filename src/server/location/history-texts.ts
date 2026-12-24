import { weekdayNames } from '../../core/index.js';
import { formatLocal } from '../tasks/schedule.js';
import type { DayPart } from './days.js';
import type { Spot } from './names.js';
import { defaultMinutes, locateToolName, oneLine } from './texts.js';

// 历史位置给模型的字（ADR-0041）：工具的说明、结果、报错。都是用户审定的，原文在 .handoff/android/a6-history/texts.md

export const historyToolName = 'get_location_history';

/** 一次最多查几天，附上坐标时最多几天 */
export const maxDays = { plain: 31, coordinates: 3 };
/** 一次回复最多查几次 */
export const maxQueries = 3;

/** 此刻没有查询即时位置的工具时，不提它 */
export const historyDescription = (canLocate: boolean) =>
  `此工具用于查询用户过去到过哪些地方，按日期列出用户在各处的起止时间。用户询问自己过去的行踪（如「上周三我在哪」「我平时几点出门」），或回答用户的问题需要知道用户过去到过哪里时使用。${
    canLocate ? `需要用户即时的位置时，使用 ${locateToolName}。` : ''
  }用户的问题与用户过去的行踪无关时，不要使用此工具。查询结果仅在此次回复中可见，之后的回复需要时重新查询。不要仅依据查询结果新增记忆。`;

export const historyParams = {
  from: '开始日期，格式为 YYYY-MM-DD。',
  to: `结束日期，格式为 YYYY-MM-DD，包含当天。未填写时与 from 相同；可选。一次最多查询 ${maxDays.plain} 天。`,
  coordinates: `是否附上各处的坐标。仅在需要用坐标查询其他内容（如用户去过的某处附近的店铺）时填写 true，此时一次最多查询 ${maxDays.coordinates} 天。未填写时为 false；可选。`,
};

/** 存下来的结果，以后的回复、面板上看到的都是它 */
export const historyQueriedText = '已查询用户的历史位置，查询结果仅在当次回复中可见。';

export const historyErrors = {
  badDate: 'from 和 to 须为 YYYY-MM-DD 格式的日期。',
  reversed: 'from 不可晚于 to。',
  future: '不可查询今天以后的日期。',
  tooLong: `一次最多查询 ${maxDays.plain} 天，请分次查询。`,
  tooLongWithCoordinates: `附上坐标时一次最多查询 ${maxDays.coordinates} 天，请分次查询。`,
  tooMany: `此次回复中查询用户的历史位置已达 ${maxQueries} 次上限，此次调用未执行。请依据已有的查询结果回答用户。`,
  /** 执行时已经不是用户自己的会话了；不说有没有记录 */
  refused: '此会话无法查询用户的历史位置。',
};

export const noHistoryText = '没有用户在此期间的位置记录。';
const unknownPlace = '用户未标记的地点';
const noRecord = '无记录';

const notes = {
  marked: '带引号的为用户标记的地点。',
  about: `「约」表示时间依据手机定时上报的位置推算，并不准确；手机默认每 ${defaultMinutes} 分钟上报一次，因此可能相差 1 小时或更久。`,
  none: `「${noRecord}」表示没有用户在此期间的位置记录：用户的手机未上报位置，或记录已被用户删除。`,
};
const unnamedText = (count: number) => `以上有 ${count} 处用户未标记的地点未能查到地名。`;

/** 「12-21 至 12-24」，同一天时「12-21」：给人看的那一行后面写的 */
export const rangeText = (from: string, to: string) =>
  from === to ? from.slice(5) : `${from.slice(5)} 至 ${to.slice(5)}`;

type NonePart = Extract<DayPart, { type: 'none' }>;
type StayPart = Extract<DayPart, { type: 'stay' }> & {
  /** 在哪：标记的地点的名字，或查过地名的一处 */
  place: { marked: string } | { spot: Spot };
};
/** 一天里的几段，停留的写明在哪 */
export type PlacedDay = { date: string; parts: Array<NonePart | StayPart> };

/** 离开不到这么久又回到同一处的，并成一条：在门口进出几次，不必都写 */
const briefAwayMs = 30 * 60_000;

/**
 * 相邻两条在同一处的并成一条。中间写着没有记录的不并。有离开的记录、又过了一会儿才回来的也不并，否则看不出出过门
 */
function merged(parts: PlacedDay['parts']): PlacedDay['parts'] {
  const result: PlacedDay['parts'] = [];
  const same = ({ placeId, place: a }: StayPart, { placeId: other, place: b }: StayPart) => {
    if ('marked' in a || 'marked' in b) return placeId === other;
    return a.spot === b.spot || (a.spot.name !== undefined && a.spot.name === b.spot.name);
  };
  for (const part of parts) {
    const last = result.at(-1);
    const away = last ? Date.parse(part.start) - Date.parse(last.end) : 0;
    if (
      last?.type === 'stay' &&
      part.type === 'stay' &&
      same(last, part) &&
      (!last.endExact || away <= briefAwayMs)
    ) {
      const { end, endExact, after } = part;
      const better = part.accuracy < last.accuracy ? part : last;
      const { latitude, longitude, accuracy } = better;
      result[result.length - 1] = {
        ...last,
        ...{ end, endExact, after, latitude, longitude, accuracy },
      };
    } else result.push(part);
  }
  return result;
}

const clock = (at: string) => formatLocal(new Date(at)).slice(11);

/** 一段的起止，如「至 08:10」「约 19:00–21:00」「21:40 起」 */
function stayTime({ start, end, before, after, startExact, endExact }: StayPart): string {
  const [first, last] = [clock(start), clock(end)];
  const about = (exact: boolean) => (exact ? '' : '约 ');
  // 今天的到现在还没有完，不写到几点
  if (before && after) return last === '00:00' ? '00:00–24:00' : '00:00 起';
  if (after) return `${about(startExact)}${first} 起`;
  // 只有离开的记录时也这样写
  if (before || (start === end && endExact && !startExact)) {
    return endExact ? `至 ${last}` : `至约 ${last}`;
  }
  if (first === last) return `${about(startExact || endExact)}${first}`;
  return startExact ? `${first}–${about(endExact)}${last}` : `约 ${first}–${last}`;
}

/** 中间、头尾没有记录的一段；整天都没有的不走这里 */
function noneTime({ start, end, before, after }: NonePart): string {
  if (after) return `${clock(start)} 以后${noRecord}`;
  if (before) return `${clock(end)} 以前${noRecord}`;
  return `${clock(start)}–${clock(end)} ${noRecord}`;
}

/** 「12-21 周一」 */
function dayText(date: string): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return `${date.slice(5)} ${weekdayNames[new Date(year, month - 1, day).getDay()]}`;
}

/** 查询的结果。coordinates 为真时每处后面写上坐标 */
export function historyText({
  days,
  coordinates,
}: {
  days: readonly PlacedDay[];
  coordinates: boolean;
}): string {
  const used = new Set<string>();
  const unnamed = new Set<Spot>();

  function stayText(stay: StayPart): string {
    const { place, latitude, longitude } = stay;
    const time = stayTime(stay);
    if (time.includes('约')) used.add(notes.about);
    let name: string;
    if ('marked' in place) {
      used.add(notes.marked);
      name = `「${oneLine(place.marked)}」`;
    } else {
      if (place.spot.name === undefined) unnamed.add(place.spot);
      name = place.spot.name ?? unknownPlace;
    }
    return coordinates
      ? `${name}（纬度 ${latitude.toFixed(4)}，经度 ${longitude.toFixed(4)}）${time}`
      : `${name}${'marked' in place ? '' : ' '}${time}`;
  }

  function noneText(part: NonePart): string {
    used.add(notes.none);
    return noneTime(part);
  }

  /** 各行：从哪天到哪天，写什么。整天没有记录的几天并成一行 */
  const lines: Array<{ from: string; to: string; text: string }> = [];
  for (const { date, parts } of days) {
    const none = parts.every((part) => part.type === 'none' && part.before && part.after);
    const last = lines.at(-1);
    if (none && last?.text === noRecord) last.to = date;
    else {
      const text = merged(parts)
        .map((part) => (part.type === 'stay' ? stayText(part) : noneText(part)))
        .join('；');
      lines.push({ from: date, to: date, text: none ? noRecord : text });
    }
  }
  if (lines.every(({ text }) => text === noRecord)) return noHistoryText;
  if (lines.some(({ text }) => text === noRecord)) used.add(notes.none);

  const [first, last] = [days[0]!.date, days.at(-1)!.date];
  const explained = [notes.marked, notes.about, notes.none].filter((note) => used.has(note));
  return [
    `用户在 ${first === last ? first : `${first} 至 ${last}`} 的位置记录：`,
    ...lines.map(
      ({ from, to, text }) =>
        `${from === to ? dayText(from) : `${dayText(from)}至 ${dayText(to)}`}：${text}`,
    ),
    ...(explained.length > 0 ? [explained.join('')] : []),
    ...(unnamed.size > 0 ? [unnamedText(unnamed.size)] : []),
  ].join('\n');
}
