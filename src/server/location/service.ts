import { randomUUID } from 'node:crypto';
import type { Logger } from '../../core/index.js';
import { maxWaitMs, systemClock, type Clock } from '../tasks/service.js';
import type {
  LocationPlace,
  LocationPlaceErrorCode,
  LocationPoint,
  LocationResponse,
} from '../types.js';
import type { ChangedInterval, LocationDb } from './location-db.js';
import { placeAt } from './where.js';

// 位置（ADR-0041）：收下手机上报的点，管标记的地点和上报的间隔。收下以后什么都不触发：不写事件、不请求模型。
// 坐标、地点的名字、Wi-Fi 的名字不进日志和报错，日志只记条数

/** 平时多少分钟上报一次 */
export const defaultMinutes = 60;
/** 改间隔时最少、最多多少分钟 */
export const intervalMinutes = { min: 5, max: 720 };
/** 最多几个标记的地点：安卓一个 app 最多 100 个围栏 */
export const maxPlaces = 100;
/** 点留多久 */
const keepMs = 30 * 24 * 3_600_000;
/** 多久清一次 */
const pruneIntervalMs = 24 * 3_600_000;
/** 取得的时间最多比现在晚多少：手机和这里的钟差一点不算错 */
const aheadMs = 5 * 60_000;

/** 增、改地点的结果 */
export type PlaceResult =
  { ok: true; place: LocationPlace } | { ok: false; code: LocationPlaceErrorCode };

export type LocationService = {
  /** 清一次过期的点，之后每天一次；接着等改过的间隔到时 */
  start(): void;
  /** 停掉定时器（之后要关 location.db） */
  stop(): void;
  /** 现在的间隔、标记的地点、最近一个点 */
  read(): LocationResponse;
  /**
   * 收下一批点。id 见过的、30 天以前取得的不记，也算收下，免得手机一直重发。有一个比现在晚 5 分钟以上就整批不收，返回
   * false
   */
  receive(points: readonly LocationPoint[]): boolean;
  /** 清空上报过的点，地点和间隔不动 */
  clearPoints(): void;
  addPlace(input: Omit<LocationPlace, 'id'>): PlaceResult;
  updatePlace(place: LocationPlace): PlaceResult;
  /** 没有这个地点时返回 false */
  deletePlace(id: string): boolean;
  /** 改间隔，until 时恢复默认。分钟数不在 5 到 720 之间的整数、until 不在以后的不改，返回 false */
  changeInterval(change: { minutes: number; until: Date; by: ChangedInterval['by'] }): boolean;
  /** 恢复默认的间隔 */
  resetInterval(): void;
};

export function createLocationService({
  db,
  notify,
  logger,
  clock = systemClock,
}: {
  db: LocationDb;
  /** 间隔、地点变了：推 location 事件 */
  notify: () => void;
  logger: Logger;
  clock?: Clock;
}): LocationService {
  let stopped = false;
  let intervalTimer: unknown;
  let pruneTimer: unknown;
  const now = () => clock.now().getTime();

  /** 定时器里做的事：出错只记日志 */
  function guarded(run: () => void, failed: string): void {
    try {
      run();
    } catch (error) {
      logger.error(
        { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        failed,
      );
    }
  }

  /** 等改过的间隔到时，到了就恢复默认、推一次 */
  function watchInterval(): void {
    if (intervalTimer !== undefined) clock.clearTimeout(intervalTimer);
    intervalTimer = undefined;
    if (stopped) return;
    // 出错时过一会儿再看
    let wait: number | undefined = maxWaitMs;
    guarded(() => {
      const changed = db.interval();
      const left = changed ? Date.parse(changed.until) - now() : 0;
      if (changed && left <= 0) {
        db.setInterval(undefined);
        notify();
      }
      wait = left > 0 ? Math.min(left, maxWaitMs) : undefined;
    }, 'location.interval_failed');
    if (wait !== undefined) intervalTimer = clock.setTimeout(watchInterval, wait);
  }

  /** 删、改以后在文件里也抹掉。没做成不影响那次删、改，下一次或每天清理时再抹 */
  const erase = () => guarded(() => db.eraseOld(), 'location.erase_failed');

  function prune(): void {
    guarded(() => {
      const count = db.deletePoints(new Date(now() - keepMs).toISOString());
      if (count > 0) logger.info({ count }, 'location.pruned');
    }, 'location.prune_failed');
    erase();
    pruneTimer = clock.setTimeout(prune, pruneIntervalMs);
  }

  const named = (name: string) => db.places().find((place) => place.name === name);

  return {
    start() {
      prune();
      watchInterval();
    },
    stop() {
      stopped = true;
      for (const timer of [intervalTimer, pruneTimer]) {
        if (timer !== undefined) clock.clearTimeout(timer);
      }
    },
    read() {
      const changed = db.interval();
      const places = db.places();
      const points = db.points();
      const [point] = points;
      return {
        interval:
          changed && Date.parse(changed.until) > now() ? changed : { minutes: defaultMinutes },
        places,
        last: point
          ? {
              at: point.at,
              accuracy: point.accuracy,
              placeId: placeAt(points, places, db.moves())?.id ?? null,
            }
          : null,
      };
    },
    receive(points) {
      const received = points.length;
      if (points.some((point) => Date.parse(point.at) > now() + aheadMs)) {
        logger.warn({ received }, 'location.points_rejected');
        return false;
      }
      const stored = db.addPoints(
        points
          .filter((point) => Date.parse(point.at) >= now() - keepMs)
          // 带时差的换成 UTC：库里照文字比先后
          .map((point) => ({ ...point, at: new Date(point.at).toISOString() })),
      );
      logger.info({ received, stored }, 'location.points');
      return true;
    },
    clearPoints() {
      const count = db.deletePoints();
      erase();
      logger.info({ count }, 'location.points_cleared');
    },
    addPlace(input) {
      if (named(input.name)) return { ok: false, code: 'duplicate' };
      if (db.places().length >= maxPlaces) return { ok: false, code: 'full' };
      const place = { ...input, id: randomUUID() };
      db.addPlace(place);
      notify();
      return { ok: true, place };
    },
    updatePlace(place) {
      const same = named(place.name);
      if (same && same.id !== place.id) return { ok: false, code: 'duplicate' };
      if (!db.updatePlace(place)) return { ok: false, code: 'missing' };
      erase();
      notify();
      return { ok: true, place };
    },
    deletePlace(id) {
      if (!db.deletePlace(id)) return false;
      erase();
      notify();
      return true;
    },
    changeInterval({ minutes, until, by }) {
      const { min, max } = intervalMinutes;
      if (!Number.isInteger(minutes) || minutes < min || minutes > max) return false;
      if (!(until.getTime() > now())) return false;
      db.setInterval({ minutes, until: until.toISOString(), by });
      notify();
      watchInterval();
      return true;
    },
    resetInterval() {
      if (!db.interval()) return;
      db.setInterval(undefined);
      notify();
      watchInterval();
    },
  };
}
