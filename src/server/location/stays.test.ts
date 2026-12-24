import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatLocal } from '../tasks/schedule.js';
import type { LocationPlace } from '../types.js';
import { dateOf, daysOf, type DayPart } from './days.js';
import type { StoredPoint } from './location-db.js';
import { createStays, type Stay } from './stays.js';

// 从点算停留、分到各天（ADR-0041）。纯函数，地点、坐标都是编的

let originalTz: string | undefined;
beforeEach(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

/** 往北 meters 米的一处 */
const spot = (meters: number) => ({ latitude: 12 + meters / 111_195, longitude: 34 });
const place = (id: string, meters: number, more: Partial<LocationPlace> = {}): LocationPlace => ({
  id,
  name: id,
  ...spot(meters),
  radius: 150,
  wifi: [],
  resident: false,
  ...more,
});
const home = place('家', 0);
const work = place('公司', 5000);

/** 2026-12 的本地时间「日 时:分」 */
const time = (text: string) => {
  const [day, hour, minute] = text.split(/[ :]/).map(Number);
  return new Date(2026, 11, day, hour, minute);
};

let ids = 0;
type More = { accuracy?: number; meters?: number };
const point = (
  when: string,
  meters: number,
  reason: StoredPoint['reason'],
  placeId?: string,
  accuracy = 20,
): StoredPoint => ({
  id: `p${++ids}`,
  at: time(when).toISOString(),
  ...spot(meters),
  accuracy,
  reason,
  ...(placeId === undefined ? {} : { placeId }),
});
/** 定时上报的一个点 */
const seen = (when: string, meters: number, accuracy?: number) =>
  point(when, meters, 'scheduled', undefined, accuracy);
/** 从几点到几点，每小时上报一次 */
const hourly = (day: number, from: number, to: number, meters: number, accuracy?: number) =>
  Array.from({ length: to - from + 1 }, (_, n) => seen(`${day} ${from + n}:20`, meters, accuracy));
const enter = (when: string, { id, latitude }: LocationPlace, more: More = {}) =>
  point(when, more.meters ?? (latitude - 12) * 111_195 + 100, 'enter', id, more.accuracy);
const leave = (when: string, { id, latitude }: LocationPlace, more: More = {}) =>
  point(when, more.meters ?? (latitude - 12) * 111_195 + 160, 'leave', id, more.accuracy);

function staysOf(points: StoredPoint[], places = [home, work]) {
  const run = createStays(places);
  for (const one of points.toSorted((a, b) => a.at.localeCompare(b.at))) run.add(one);
  return { stays: run.stays, stillThere: run.stillThere() };
}
/** 时刻，推算的前面有 ~ */
const clock = (at: string, exact: boolean) =>
  `${exact ? '' : '~'}${formatLocal(new Date(at)).slice(8)}`;
/** 一条停留写成「地点 起–止」，没有标记的写「外面」 */
const brief = ({ placeId = '外面', start, startExact, end, endExact }: Stay) =>
  `${placeId} ${clock(start, startExact)}–${clock(end, endExact)}`;
const list = (...args: Parameters<typeof staysOf>) => staysOf(...args).stays.map(brief);

/** 一天里的一段，起止只写钟点；接着前一天的、到 24 点还没有完的写 … */
function briefPart(part: DayPart): string {
  const [exactStart, exactEnd] =
    part.type === 'stay' ? [part.startExact, part.endExact] : [true, true];
  const name = part.type === 'none' ? '无记录' : (part.placeId ?? '外面');
  const start = part.before ? '…' : clock(part.start, exactStart).replace(/\d\d /, '');
  const end = part.after ? '…' : clock(part.end, exactEnd).replace(/\d\d /, '');
  return `${name} ${start}–${end}`;
}
/** 从 12 月几日到几日，各天有什么；now 是现在 */
const days = (
  points: StoredPoint[],
  [from, to]: [number, number],
  now: string,
  places?: LocationPlace[],
) =>
  daysOf(staysOf(points, places), time(`${from} 12:00`), time(`${to} 12:00`), time(now)).map(
    ({ date, parts }) => [date.slice(8), ...parts.map(briefPart)].join('；'),
  );

describe('停留', () => {
  it('上班的一天：进出的时间是准的，在那里的点并进去；路上不到 3 小时，不写无记录', () => {
    const points = [
      enter('20 21:40', home),
      ...hourly(20, 22, 23, 10),
      ...hourly(21, 0, 7, 20),
      leave('21 08:10', home),
      seen('21 08:20', 2500),
      enter('21 08:35', work),
      ...hourly(21, 9, 17, 5030),
      leave('21 18:05', work),
      enter('21 21:40', home),
      seen('21 22:20', 5),
    ];
    expect(list(points)).toEqual([
      '家 20 21:40–21 08:10',
      '外面 ~21 08:20–~21 08:20',
      '公司 21 08:35–21 18:05',
      '家 21 21:40–~21 22:20',
    ]);
  });

  it('在外面：离这一条的第一个点 200 米以内的并成一条，时间是推算的；坐标取精度最好的点', () => {
    const points = [
      seen('21 10:00', 9000, 60),
      seen('21 11:00', 9190, 15),
      seen('21 12:00', 8810, 30),
      // 离上一个点 200 米以内，离第一个点不是
      seen('21 13:00', 8790),
    ];
    const { stays } = staysOf(points);
    expect(stays.map(brief)).toEqual(['外面 ~21 10:00–~21 12:00', '外面 ~21 13:00–~21 13:00']);
    expect(stays[0]).toMatchObject({ ...spot(9190), accuracy: 15 });
  });

  it('坐火车：每个点各成一条', () => {
    const points = [1, 2, 3].map((n) => seen(`21 ${9 + n}:00`, n * 200_000));
    expect(list(points)).toEqual([
      '外面 ~21 10:00–~21 10:00',
      '外面 ~21 11:00–~21 11:00',
      '外面 ~21 12:00–~21 12:00',
    ]);
  });

  it('夜里少报：同一处相隔 6 小时以内是一条，更久的断开；不论标没标记', () => {
    for (const [name, meters] of [
      ['家', 10],
      ['外面', 9000],
    ] as const) {
      expect(list([seen('20 23:00', meters), seen('21 05:00', meters)])).toEqual([
        `${name} ~20 23:00–~21 05:00`,
      ]);
      expect(list([seen('20 23:00', meters), seen('21 05:01', meters)])).toHaveLength(2);
    }
  });

  it('进了没有出的记录：到最后一个在那里的点为止，是推算的；出了没有进的，只知道那时离开', () => {
    expect(
      list([
        enter('21 08:35', work),
        ...hourly(21, 9, 17, 5010),
        seen('21 18:20', 9000),
        leave('21 21:00', home),
      ]),
    ).toEqual(['公司 21 08:35–~21 17:20', '外面 ~21 18:20–~21 18:20', '家 ~21 21:00–21 21:00']);
  });

  it('离开以后又回来的另算一条；还在里面时又报了一次进入（如手机重启）不断开', () => {
    expect(
      list([
        seen('21 07:00', 0),
        leave('21 08:00', home),
        enter('21 08:30', home),
        seen('21 09:00', 0),
        enter('21 09:30', home),
        leave('21 10:00', home),
      ]),
    ).toEqual(['家 ~21 07:00–21 08:00', '家 21 08:30–21 10:00']);
  });

  it('离开时的点不另开一条，也不当作那一处的坐标；只有离开的记录时用那个地点的坐标', () => {
    const { stays } = staysOf([
      enter('21 08:35', work, { accuracy: 40 }),
      leave('21 18:05', work, { meters: 6000, accuracy: 5 }),
      leave('21 23:00', home, { meters: 3000, accuracy: 5 }),
    ]);
    // 之间一个点都没有、又超过 6 小时：不算一直在那里
    expect(stays.map(brief)).toEqual([
      '公司 21 08:35–~21 08:35',
      '公司 ~21 18:05–21 18:05',
      '家 ~21 23:00–21 23:00',
    ]);
    expect(stays.slice(1)).toMatchObject(
      [spot(5000), spot(0)].map((at) => ({ ...at, accuracy: 150 })),
    );
    const [near] = staysOf([
      enter('21 13:35', work, { accuracy: 40 }),
      leave('21 18:05', work, { meters: 6000, accuracy: 5 }),
    ]).stays;
    expect(near).toMatchObject({ ...spot(5100), accuracy: 40 });
  });

  it('精度比 200 米差的点：不另开一条，不算离开，对得上时算还在那里', () => {
    // 标记的地点：漂到几公里外也不断开，那时不算在那里；外面的同样
    for (const [name, meters] of [
      ['家', 10],
      ['外面', 9000],
    ] as const) {
      const around = [seen('21 10:00', meters), seen('21 12:00', meters + 5000, 201)];
      expect(list(around)).toEqual([`${name} ~21 10:00–~21 10:00`]);
      expect(list([...around, seen('21 13:00', meters)])).toEqual([`${name} ~21 10:00–~21 13:00`]);
    }
    expect(list([seen('21 10:00', 9000), seen('21 12:00', 9480, 300)])).toEqual([
      '外面 ~21 10:00–~21 12:00',
    ]);
    // 只有不准的点时什么都没有；进出的记录不看精度
    expect(list([seen('21 10:00', 9000, 201)])).toEqual([]);
    expect(
      list([
        enter('21 10:00', work, { accuracy: 900 }),
        seen('21 11:00', 5000, 900),
        leave('21 12:00', work, { accuracy: 900 }),
      ]),
    ).toEqual(['公司 21 10:00–21 12:00']);
  });

  it('地点删了：照坐标算成外面的一处，进入的时间仍是准的', () => {
    const points = [
      enter('21 08:35', work),
      seen('21 13:00', 5000),
      leave('21 18:05', work),
      enter('21 21:40', home),
    ].map((one) => (one.placeId === work.id ? { ...one, placeId: undefined } : one));
    expect(list(points as StoredPoint[], [home])).toEqual([
      '外面 21 08:35–21 18:05',
      '家 21 21:40–~21 21:40',
    ]);
  });

  it('分几次算和一次算完一样，在哪里断开都行', () => {
    const points = [
      enter('20 21:40', home),
      seen('20 23:00', 100, 30),
      seen('21 02:00', 60, 10),
      leave('21 08:10', home),
      seen('21 09:00', 9000, 50),
      seen('21 10:00', 9150),
      seen('21 11:00', 9300, 400),
      seen('21 12:00', 9250),
      enter('21 13:00', work, { accuracy: 700 }),
      seen('21 14:00', 5100, 700),
      seen('21 20:30', 5000),
    ];
    const { stays } = staysOf(points);
    for (let cut = 0; cut <= points.length; cut++) {
      const first = createStays([home, work]);
      for (const one of points.slice(0, cut)) first.add(one);
      const last = first.stays.at(-1);
      const rest = createStays([home, work], { ...first.state(), ...(last && { last }) });
      for (const one of points.slice(cut)) rest.add(one);
      expect([...first.stays.slice(0, -1), ...rest.stays]).toEqual(stays);
    }
  });
});

describe('各天', () => {
  it('跨天的各天各写一段，整天都在的从头到尾；现在还在标记的地点里的没有完', () => {
    const points = [
      enter('20 21:40', home),
      ...[21, 22, 23].flatMap((day) => [seen(`${day} 02:00`, 0), seen(`${day} 07:00`, 0)]),
      ...[20, 21, 22].flatMap((day) => [seen(`${day} 12:30`, 0), seen(`${day} 18:00`, 0)]),
      ...[20, 21, 22].map((day) => seen(`${day} 23:00`, 0)),
    ].filter(({ at }) => at >= time('20 21:40').toISOString());
    expect(days([...points, leave('23 08:10', home)], [20, 23], '23 09:00')).toEqual([
      '20；无记录 …–21:40；家 21:40–…',
      '21；家 …–…',
      '22；家 …–…',
      '23；家 …–08:10',
    ]);
    expect(days(points, [22, 24], '23 13:00')).toEqual(['22；家 …–…', '23；家 …–…', '24']);
    // 超过 6 小时没有消息，不再算还在那里
    expect(days(points, [23, 23], '23 13:01')).toEqual(['23；家 …–~07:00；无记录 07:00–…']);
  });

  it('手机关机一天：整天没有记录，前后两天写明从几点起没有', () => {
    const points = [
      enter('21 08:30', work),
      seen('21 13:00', 5000),
      leave('21 18:20', work),
      seen('23 09:00', 9000),
      seen('23 11:59', 5000),
      seen('23 14:59', 9000),
    ];
    expect(days(points, [20, 23], '23 15:30')).toEqual([
      '20；无记录 …–…',
      '21；无记录 …–08:30；公司 08:30–18:20；无记录 18:20–…',
      '22；无记录 …–…',
      '23；无记录 …–09:00；外面 ~09:00–~09:00；公司 ~11:59–~11:59；无记录 11:59–14:59；外面 ~14:59–~14:59',
    ]);
    expect(days([], [22, 23], '23 15:30')).toEqual(['22；无记录 …–…', '23；无记录 …–…']);
  });

  it('漏报了离开，有一个不准的点说明已经出去了：停留不断开，但不说现在还在那里；又有准的点在里面时照旧算还在', () => {
    // 5 公里外、误差 1000 米；另一个误差大到说明不了什么
    const [gone, unsure] = [seen('21 23:00', 5000, 1000), seen('21 23:00', 5000, 6000)];
    const today = (...later: StoredPoint[]) =>
      days([enter('21 21:40', home), ...later], [21, 21], '21 23:50');
    expect(today(gone)).toEqual(['21；无记录 …–21:40；家 21:40–~21:40']);
    // 离开了一个已经删掉的地点，那时在公司
    expect(today(point('21 23:00', 5000, 'leave'))).toEqual(today(gone));
    expect(today(unsure)).toEqual(['21；无记录 …–21:40；家 21:40–…']);
    expect(today(gone, seen('21 23:30', 0))).toEqual(['21；无记录 …–21:40；家 21:40–…']);
  });

  it('手机的钟快几分钟，点比现在晚：离开了的、在外面的都不说现在还在那里', () => {
    const left = [enter('21 07:03', home), leave('21 08:10', home)];
    expect(days(left, [21, 21], '21 08:08')).toEqual(['21；无记录 …–07:03；家 07:03–08:08']);
    expect(days(left, [21, 21], '21 08:12')).toEqual(['21；无记录 …–07:03；家 07:03–08:10']);
    expect(days([seen('21 09:13', 9000)], [21, 21], '21 09:10')).toEqual([
      '21；无记录 …–09:10；外面 ~09:13–~09:13',
    ]);
  });

  it('不在标记的地点里时，不说现在还在那里；离开不到 3 小时的不写无记录', () => {
    const out = [seen('23 09:00', 9000), seen('23 10:00', 9000)];
    expect(days(out, [23, 23], '23 10:30')).toEqual(['23；无记录 …–09:00；外面 ~09:00–~10:00']);
    const left = [leave('23 09:00', home)];
    expect(days(left, [23, 23], '23 11:59')).toEqual(['23；无记录 …–09:00；家 ~09:00–09:00']);
    expect(days(left, [23, 23], '23 12:00')[0]).toContain('；无记录 09:00–…');
  });

  it('一天从本机时区的 0 点算：换了时区，同样的停留分到别的日子', () => {
    const points = [enter('21 23:00', home), leave('22 02:00', home)];
    const { stays, stillThere } = staysOf(points);
    const split = () =>
      daysOf(
        { stays, stillThere },
        new Date(stays[0]!.start),
        new Date(stays[0]!.end),
        time('30 00:00'),
      ).map(({ date, parts }) =>
        [date.slice(8), ...parts.filter(({ type }) => type === 'stay').map(briefPart)].join('；'),
      );
    expect(split()).toEqual(['21；家 23:00–…', '22；家 …–02:00']);
    process.env.TZ = 'UTC';
    expect(split()).toEqual(['21；家 15:00–18:00']);
    expect(dateOf(new Date(stays[0]!.end))).toBe('2026-12-21');
    // 夏令时开始的那天只有 23 小时
    process.env.TZ = 'America/New_York';
    const short = daysOf(
      { stays: [], stillThere: false },
      new Date(2026, 2, 8),
      new Date(2026, 2, 8),
      new Date(2026, 11, 1),
    )[0]!.parts[0]!;
    expect(Date.parse(short.end) - Date.parse(short.start)).toBe(23 * 3_600_000);
  });
});
