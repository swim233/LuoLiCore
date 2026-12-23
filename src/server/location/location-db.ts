import { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../core/index.js';
import type { LocationPlace, LocationPoint, LocationReason } from '../types.js';

// 位置自己的 SQLite 文件（默认数据库所在目录下的 location.db，LUOLI_LOCATION_DB，ADR-0041），不进核心的表：手机上报的点、
// 标记的地点、改过的间隔。坐标是 WGS-84。坐标、地点的名字、Wi-Fi 的名字不进日志，也不进抛出的错误。
// 第 i 项把版本 i 的库升到 i + 1
const migrations = [
  `
CREATE TABLE points (
  id         TEXT PRIMARY KEY,  -- 手机生成的，见过的不再记
  at         TEXT NOT NULL,     -- 手机取得位置的时间（ISO，UTC）
  latitude   REAL NOT NULL,
  longitude  REAL NOT NULL,
  accuracy   REAL NOT NULL,     -- 精度（米）
  reason     TEXT NOT NULL,     -- 为什么报（见 types.ts 的 LocationReason）
  place_id   TEXT               -- 进入、离开的是哪个地点；别的、地点已经删掉的为 NULL
);
CREATE INDEX points_at ON points(at);
CREATE INDEX points_place ON points(place_id, at) WHERE place_id IS NOT NULL;
CREATE TABLE places (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  latitude   REAL NOT NULL,
  longitude  REAL NOT NULL,
  radius     INTEGER NOT NULL,  -- 半径（米）
  wifi       TEXT NOT NULL,     -- 那里的 Wi-Fi 的名字（JSON 数组）
  resident   INTEGER NOT NULL   -- 是常住的地点：1
);
CREATE TABLE changed_interval (  -- 改过的上报间隔，没改过时是空的
  one        INTEGER PRIMARY KEY CHECK (one = 1),
  minutes    INTEGER NOT NULL,
  until      TEXT NOT NULL,     -- 到什么时候恢复默认（ISO）
  changed_by TEXT NOT NULL      -- assistant 洛璃 | user 用户
);
`,
];

/** 一个地点最近一次进出的记录，id 是报它的那个点的 */
export type Move = { id: string; placeId: string; reason: 'enter' | 'leave' };

/** 存着的一个点：地点删掉以后，进出的也没有 placeId */
export type StoredPoint = Omit<LocationPoint, 'reason' | 'placeId'> & {
  reason: LocationReason;
  placeId?: string;
};

/** 改过的上报间隔 */
export type ChangedInterval = { minutes: number; until: string; by: 'assistant' | 'user' };

export type LocationDb = {
  /** 记一批点，返回新记了几个：id 见过的不再记；进出的地点已经没有了的照记，不指向它 */
  addPoints(points: readonly LocationPoint[]): number;
  /** 全部的点，最近取得的在前，同一时刻取得的后记的在前。可以遍历几遍，用到哪里读到哪里 */
  points(): Iterable<StoredPoint>;
  /** 各个地点最近一次进出，先后同 points */
  moves(): Move[];
  /** 删掉全部的点，或只删这个时间以前取得的，返回几个 */
  deletePoints(before?: string): number;
  /** 标记的地点，按标记的先后 */
  places(): LocationPlace[];
  addPlace(place: LocationPlace): void;
  /** 没有这个地点时返回 false */
  updatePlace(place: LocationPlace): boolean;
  /** 删掉一个地点，记着它的点留着、不再指向它。没有这个地点时返回 false */
  deletePlace(id: string): boolean;
  /** 改过的间隔，过了时间的也照给 */
  interval(): ChangedInterval | undefined;
  /** undefined 是恢复默认 */
  setInterval(interval: ChangedInterval | undefined): void;
  /**
   * 删掉、改掉的内容，当初写的那一份还在 -wal 里：并进主文件，把 -wal 清空，在文件里也抹掉。删、改以后都要调一次。
   * node:sqlite 是同步的，等锁的时候整个进程都停着，所以不等：有别的连接正在读（备份）时这次收拢不了，也不抛错，留到下一次。
   * 写不了（磁盘满）时抛错，已经做了的删、改不受影响
   */
  eraseOld(): void;
  close(): void;
};

const schemaVersion = migrations.length;

/** 读写时别的进程正锁着，等多久（毫秒） */
const busyMs = 5000;

/** 打开（不存在时新建）location.db。目录须已存在。打不开、版本比程序新时抛错 */
export function openLocationDb(path: string): LocationDb {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    // 删掉的内容用 0 盖掉，不只是标成可用：清空、过期的位置不该还能从文件里读出来
    db.exec('PRAGMA secure_delete = ON');
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
    if (version > schemaVersion) {
      throw new Error(`location.db 的版本比程序新（文件为 ${version}，程序支持 ${schemaVersion}）`);
    }
    if (version < schemaVersion) {
      transaction(db, 'BEGIN', () => {
        for (const migration of migrations.slice(version)) db.exec(migration);
        db.exec(`PRAGMA user_version = ${schemaVersion}`);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }

  const insertPoint = db.prepare(
    `INSERT INTO points (id, at, latitude, longitude, accuracy, reason, place_id)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT id FROM places WHERE id = ?))
     ON CONFLICT (id) DO NOTHING`,
  );
  const points = db.prepare('SELECT * FROM points ORDER BY at DESC, rowid DESC');
  const moves = db.prepare(
    `SELECT id, place_id, reason FROM (
       SELECT id, place_id, reason, at, rowid AS stored,
         ROW_NUMBER() OVER (PARTITION BY place_id ORDER BY at DESC, rowid DESC) AS nth
       FROM points WHERE place_id IS NOT NULL
     ) WHERE nth = 1 ORDER BY at DESC, stored DESC`,
  );
  const deleteAll = db.prepare('DELETE FROM points');
  const deleteBefore = db.prepare('DELETE FROM points WHERE at < ?');
  const allPlaces = db.prepare('SELECT * FROM places ORDER BY rowid');
  const insertPlace = db.prepare(
    `INSERT INTO places (name, latitude, longitude, radius, wifi, resident, id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const updatePlace = db.prepare(
    `UPDATE places SET name = ?, latitude = ?, longitude = ?, radius = ?, wifi = ?, resident = ?
     WHERE id = ?`,
  );
  const removePlace = db.prepare('DELETE FROM places WHERE id = ?');
  const forgetPlace = db.prepare('UPDATE points SET place_id = NULL WHERE place_id = ?');
  const readInterval = db.prepare('SELECT * FROM changed_interval');
  const writeInterval = db.prepare(
    `INSERT INTO changed_interval (one, minutes, until, changed_by) VALUES (1, ?, ?, ?)
     ON CONFLICT (one) DO UPDATE
     SET minutes = excluded.minutes, until = excluded.until, changed_by = excluded.changed_by`,
  );
  const clearInterval = db.prepare('DELETE FROM changed_interval');

  const values = (place: LocationPlace) =>
    [
      place.name,
      place.latitude,
      place.longitude,
      place.radius,
      JSON.stringify(place.wifi),
      place.resident ? 1 : 0,
      place.id,
    ] as const;

  return {
    addPoints: (points) =>
      transaction(db, 'BEGIN', () => {
        let added = 0;
        for (const point of points) {
          const { changes } = insertPoint.run(
            point.id,
            point.at,
            point.latitude,
            point.longitude,
            point.accuracy,
            point.reason,
            'placeId' in point ? point.placeId : null,
          );
          added += Number(changes);
        }
        return added;
      }),
    points: () => ({
      *[Symbol.iterator]() {
        for (const row of points.iterate()) {
          yield {
            id: String(row.id),
            at: String(row.at),
            latitude: Number(row.latitude),
            longitude: Number(row.longitude),
            accuracy: Number(row.accuracy),
            reason: String(row.reason) as LocationReason,
            ...(row.place_id === null ? {} : { placeId: String(row.place_id) }),
          };
        }
      },
    }),
    moves: () =>
      moves.all().map((row) => ({
        id: String(row.id),
        placeId: String(row.place_id),
        reason: String(row.reason) as Move['reason'],
      })),
    deletePoints: (before) =>
      Number((before === undefined ? deleteAll.run() : deleteBefore.run(before)).changes),
    places: () =>
      allPlaces.all().map((row) => ({
        id: String(row.id),
        name: String(row.name),
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        radius: Number(row.radius),
        wifi: wifiOf(String(row.wifi)),
        resident: Number(row.resident) === 1,
      })),
    addPlace: (place) => void insertPlace.run(...values(place)),
    updatePlace: (place) => Number(updatePlace.run(...values(place)).changes) > 0,
    deletePlace: (id) =>
      transaction(db, 'BEGIN', () => {
        forgetPlace.run(id);
        return Number(removePlace.run(id).changes) > 0;
      }),
    interval() {
      const row = readInterval.get();
      if (!row) return undefined;
      return {
        minutes: Number(row.minutes),
        until: String(row.until),
        by: String(row.changed_by) as ChangedInterval['by'],
      };
    },
    setInterval(interval) {
      if (interval) writeInterval.run(interval.minutes, interval.until, interval.by);
      else clearInterval.run();
    },
    eraseOld() {
      db.exec('PRAGMA busy_timeout = 0');
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } finally {
        db.exec(`PRAGMA busy_timeout = ${busyMs}`);
      }
    },
    close() {
      if (db.isOpen) db.close();
    },
  };
}

/** 库里那一格 Wi-Fi 的名字。坏了的话 JSON.parse 的报错带着原文，会进日志：换成不带的 */
function wifiOf(text: string): string[] {
  try {
    return JSON.parse(text) as string[];
  } catch {
    throw new Error('location.db 已损坏：places 的 wifi 不是合法的 JSON');
  }
}
