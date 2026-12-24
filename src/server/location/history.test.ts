import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatLocal } from '../tasks/schedule.js';
import type { LocationPlace, LocationPoint } from '../types.js';
import { cleanUp, onCleanup } from '../worker/test-workers.js';
import type { Day } from './days.js';
import { createLocationHistory } from './history.js';
import { openLocationDb, type LocationDb } from './location-db.js';

// 历史位置存在库里的那一半（ADR-0041）：点到期前定下来、清空、改和删地点、老的库升上来。直接用库和 createLocationHistory，
// 从点算停留的规矩见 stays.test.ts，工具见 recall.test.ts。地点、坐标都是编的

let originalTz: string | undefined;
beforeEach(() => {
  originalTz = process.env.TZ;
  process.env.TZ = 'Asia/Shanghai';
});
afterEach(async () => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
  await cleanUp();
});

const hour = 3_600_000;
const day = 24 * hour;
const spot = (meters: number) => ({ latitude: 12 + meters / 111_195, longitude: 34 });
const place = (id: string, meters: number): LocationPlace => ({
  id,
  name: id,
  ...spot(meters),
  radius: 150,
  wifi: [],
  resident: false,
});

/** 2026-12 的本地时间「日 时:分」 */
const time = (text: string) => {
  const [date, hours, minutes] = text.split(/[ :]/).map(Number);
  return new Date(2026, 11, date, hours, minutes);
};
let ids = 0;
/** 一个点：什么时候、往北多少米；给了 move 时是进入、离开「家」这样的 */
const seen = (
  when: string | Date,
  meters: number,
  move?: ['enter' | 'leave', string],
  accuracy = 20,
) =>
  ({
    id: `p${++ids}`,
    at: (typeof when === 'string' ? time(when) : when).toISOString(),
    ...spot(meters),
    accuracy,
    ...(move ? { reason: move[0], placeId: move[1] } : { reason: 'scheduled' }),
  }) as LocationPoint;

function setup(points: LocationPoint[], now: string, db = openLocationDb(':memory:')) {
  onCleanup(() => db.close());
  for (const one of [place('家', 0), place('公司', 5000), place('隔壁', 120)]) db.addPlace(one);
  db.addPoints(points);
  const clock = { now: time(now) };
  const history = createLocationHistory(db, () => clock.now);
  /** 从 12 月几日到几日 */
  const days = (from: number, to: number) =>
    history.days(time(`${from} 00:00`), time(`${to} 00:00`));
  return {
    db,
    clock,
    history,
    days,
    brief: (from: number, to = from) => days(from, to).map(brief),
  };
}

/** 一天写成一行：起止是钟点，推算的前面有 ~，接着前一天的、到 24 点还没有完的写 … */
function brief({ date, parts }: Day): string {
  const clock = (at: string, exact: boolean) =>
    `${exact ? '' : '~'}${formatLocal(new Date(at)).slice(11)}`;
  return [
    date.slice(8),
    ...parts.map((part) => {
      const stay = part.type === 'stay';
      const start = part.before ? '…' : clock(part.start, !stay || part.startExact);
      const end = part.after ? '…' : clock(part.end, !stay || part.endExact);
      return `${stay ? (part.placeId ?? '外面') : '无'} ${start}–${end}`;
    }),
  ].join('；');
}

/** 两天：20 日 21:40 到家，21 日去公司，夜里回家，22 日出门 */
const twoDays = () => [
  seen('20 21:40', 100, ['enter', '家']),
  seen('20 23:30', 10),
  seen('21 04:00', 20),
  seen('21 08:10', 160, ['leave', '家']),
  seen('21 08:35', 5100, ['enter', '公司']),
  seen('21 13:00', 5000),
  seen('21 18:05', 5160, ['leave', '公司']),
  seen('21 19:00', 9000),
  seen('21 21:30', 100, ['enter', '家']),
  seen('21 23:20', 70),
  seen('22 03:00', 80),
  seen('22 08:20', 160, ['leave', '家']),
  seen('22 09:00', 9500),
];
const twoDaysBrief = [
  '20；无 …–21:40；家 21:40–…',
  '21；家 …–08:10；公司 08:35–18:05；外面 ~19:00–~19:00；家 21:30–…',
  '22；家 …–08:20；外面 ~09:00–~09:00',
];

describe('点到期', () => {
  it('先把停留定下来再删点：同一天在到期前后查出来的一样，在哪一刻到期都行', () => {
    const { db, days, brief: all, history } = setup(twoDays(), '22 10:00');
    expect(all(20, 22)).toEqual(twoDaysBrief);
    const before = days(20, 22);
    for (let at = time('20 12:00').getTime(); at < time('22 12:00').getTime(); at += hour) {
      history.settle(new Date(at));
      expect(days(20, 22)).toEqual(before);
    }
    expect([[...db.points()].length, db.stays().length]).toEqual([0, 5]);
  });

  it('随便一串点也一样：一天天到期，中间隔几天没有开机也行', () => {
    let seed = 20_261_224;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
    for (let round = 0; round < 40; round++) {
      const points: LocationPoint[] = [];
      for (let at = time('1 00:00').getTime(); at < time('9 00:00').getTime();) {
        at += pick([0.2, 1, 1, 1, 2, 4, 7, 30]) * hour * random();
        const move = pick([undefined, undefined, 'enter', 'leave'] as const);
        const [name, meters] = pick([
          ['家', 0],
          ['隔壁', 120],
          ['公司', 5000],
        ] as const);
        points.push(
          seen(
            new Date(at),
            pick([meters, meters + 90, 9000, 9150, 9300]),
            move && [move, name],
            pick([10, 40, 180, 800]),
          ),
        );
      }
      // 到期的点都是很久以前的：现在离最后一个点超过 6 小时
      const { days, history } = setup(points, '11 00:00');
      const before = days(1, 10);
      for (let at = 2; at < 10; at += pick([1, 1, 3])) {
        history.settle(new Date(time(`${at} 00:00`).getTime() + random() * day));
        expect(days(1, 10)).toEqual(before);
      }
    }
  });

  it('算和删在一个事务里：中途出错两样都不做，下一次再来', () => {
    const real = openLocationDb(':memory:');
    let broken = true;
    const db: LocationDb = {
      ...real,
      setSettled: (settled) => {
        if (broken) throw new Error('database or disk is full');
        real.setSettled(settled);
      },
    };
    const { brief: all, history } = setup(twoDays(), '22 10:00', db);
    expect(() => history.settle(time('22 00:00'))).toThrow('full');
    expect([[...db.points()].length, db.stays()]).toEqual([13, []]);
    broken = false;
    expect(history.settle(time('22 00:00'))).toBe(10);
    expect(all(20, 22)).toEqual(twoDaysBrief);
  });

  it('进入的记录到期了，仍知道现在在哪：坐标分不开的两处不会认错', () => {
    const { history } = setup(
      [seen('1 20:00', 60, ['enter', '隔壁']), seen('5 20:00', 30), seen('6 20:00', 30)],
      '6 21:00',
    );
    expect(history.place()?.id).toBe('隔壁');
    history.settle(time('5 21:00'));
    expect(history.place()?.id).toBe('隔壁');
  });

  it('老的库打得开：点和地点还在，能算出停留、到期以后存得下；升到一半出错时什么都没有动，下一次再升', () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-location-'));
    onCleanup(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'location.db');
    const old = new DatabaseSync(path);
    // 第 1 版的表
    old.exec(`
      CREATE TABLE points (id TEXT PRIMARY KEY, at TEXT NOT NULL, latitude REAL NOT NULL,
        longitude REAL NOT NULL, accuracy REAL NOT NULL, reason TEXT NOT NULL, place_id TEXT);
      CREATE TABLE places (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, latitude REAL NOT NULL,
        longitude REAL NOT NULL, radius INTEGER NOT NULL, wifi TEXT NOT NULL, resident INTEGER NOT NULL);
      CREATE TABLE changed_interval (one INTEGER PRIMARY KEY CHECK (one = 1), minutes INTEGER NOT NULL,
        until TEXT NOT NULL, changed_by TEXT NOT NULL);
      INSERT INTO places VALUES ('旧家', '旧家', 12, 34, 150, '[]', 1);
      PRAGMA user_version = 1;`);
    const insert = old.prepare('INSERT INTO points VALUES (?, ?, 12, 34, 20, ?, ?)');
    insert.run('a', time('19 20:00').toISOString(), 'enter', '旧家');
    insert.run('b', time('19 22:00').toISOString(), 'leave', '旧家');
    // 升版的后一半会撞上它
    old.exec('CREATE TABLE settled (one)');
    expect(() => openLocationDb(path)).toThrow('settled');
    old.exec('DROP TABLE settled');
    old.close();

    const { brief: all, history } = setup([], '22 10:00', openLocationDb(path));
    const expected = ['19；无 …–20:00；旧家 20:00–22:00；无 22:00–…'];
    expect(all(19)).toEqual(expected);
    history.settle(time('22 00:00'));
    expect(all(19)).toEqual(expected);
  });
});

describe('清空', () => {
  it('点和停留都没了，在库文件的原始字节里也找不到', () => {
    const dir = mkdtempSync(join(tmpdir(), 'luoli-location-'));
    onCleanup(() => rmSync(dir, { recursive: true, force: true }));
    const db = openLocationDb(join(dir, 'location.db'));
    const bytes = (value: number) => {
      const buffer = Buffer.alloc(8);
      buffer.writeDoubleBE(value);
      return buffer;
    };
    const inFiles = (meters: number) =>
      readdirSync(dir).some((file) =>
        readFileSync(join(dir, file)).includes(bytes(spot(meters).latitude)),
      );
    const { brief: all, history } = setup(twoDays(), '22 10:00', db);
    // 9000 的已经定下来，9500 的还是点
    history.settle(time('22 00:00'));
    db.eraseOld();
    expect([9000, 9500].map(inFiles)).toEqual([true, true]);
    expect(history.clear()).toBe(3);
    db.eraseOld();
    expect([9000, 9500].map(inFiles)).toEqual([false, false]);
    expect([db.stays(), all(20)]).toEqual([[], ['20；无 …–…']]);
  });

  it('进入了、还没有离开的也忘掉：之后来一个不准的点，不当成还在那里', () => {
    const {
      db,
      clock,
      brief: all,
      history,
    } = setup([seen('21 21:40', 100, ['enter', '家'])], '22 10:00');
    history.settle(time('22 00:00'));
    expect(history.place()?.id).toBe('家');
    history.clear();
    db.addPoints([seen('22 10:05', 100, undefined, 900)]);
    clock.now = time('22 10:10');
    expect([history.place(), all(22)]).toEqual([undefined, ['22；无 …–…']]);
  });
});

describe('标记的地点变了', () => {
  it('删掉地点：历史留着坐标，不再指向它；定下来的照样', () => {
    const { db, days, history } = setup(twoDays(), '22 10:00');
    history.settle(time('21 12:00'));
    const where = () =>
      days(20, 22).flatMap(({ parts }) =>
        parts.flatMap((part) => (part.type === 'stay' ? [part.placeId] : [])),
      );
    expect(where()).toEqual(['家', '家', '公司', undefined, '家', '家', undefined]);
    db.deletePlace('家');
    db.deletePlace('公司');
    db.deletePlace('隔壁');
    expect(where()).toEqual(Array(7).fill(undefined));
    expect(days(20, 20)[0]!.parts.at(-1)).toMatchObject({ type: 'stay', ...spot(100) });
  });
});
