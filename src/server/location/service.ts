import { randomUUID } from 'node:crypto';
import { ToolError, type Logger, type Storage } from '../../core/index.js';
import { isOwnConversation, type ConversationPlace } from '../memories/shared.js';
import { maxWaitMs, systemClock, type Clock } from '../tasks/service.js';
import type {
  LocationPlace,
  LocationPlaceErrorCode,
  LocationPoint,
  LocationResponse,
} from '../types.js';
import { createCityNames, tidyName, type CitySource } from './city.js';
import type { ChangedInterval, LocationDb } from './location-db.js';
import { createPhone } from './phone.js';
import {
  defaultMinutes,
  intervalRefusedText,
  locateRefusedText,
  locateToolName,
  locationBlock,
  type locationText,
} from './texts.js';
import { placeAt } from './where.js';

// 位置（ADR-0041）：收下手机上报的点，管标记的地点和上报的间隔；在用户自己的会话里告诉她用户在哪。收下以后什么都不触发：
// 不写事件、不请求模型。坐标、地点的名字、城市名、Wi-Fi 的名字不进日志和报错，日志只记条数、等了多久、取没取到

/** 改间隔时最少、最多多少分钟 */
export const intervalMinutes = { min: 5, max: 720 };
/** 最多几个标记的地点：安卓一个 app 最多 100 个围栏 */
export const maxPlaces = 100;
/** 点留多久 */
const keepMs = 30 * 24 * 3_600_000;
/** 多久清一次 */
const pruneIntervalMs = 24 * 3_600_000;
/** 最近一个点多久以前的就不告诉她了 */
const staleMs = 24 * 3_600_000;
/** 最近一个点在这么久以内时不向手机现取 */
const freshMs = 2 * 60_000;
/** 她查位置时，城市名和附近的道路最多等多久 */
const namesMs = 2_000;
/** 误差超过多少米就不查附近的道路：那时给出路名反而误导 */
const maxRoadAccuracy = 200;
/** 取得的时间最多比现在晚多少：手机和这里的钟差一点不算错 */
const aheadMs = 5 * 60_000;

/**
 * 查坐标附近的道路，来自插件（见 plugin-host/extensions.ts 的 address）。没有插件能查、查不到、出错时是 undefined，signal
 * 中止时马上是 undefined。不抛错
 */
export type AddressSource = (
  at: Pick<LocationPoint, 'latitude' | 'longitude'>,
  signal: AbortSignal,
) => Promise<{ readonly road?: string } | undefined>;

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
  /** 这个会话此刻给不给她位置的两个工具：是用户自己的会话，30 天内有过上报。不抛错；不知道是哪个会话时不给 */
  available(conversation: ConversationPlace | undefined): boolean;
  /**
   * 请求末尾告诉她用户在哪的那一块：最近一次上报的，不向手机现取，不等任何东西，城市名还不知道时在后台问，下次就有。
   * 不是用户自己的会话、没有点、最近的点太久了、不知道是什么地方时没有。tools 是这一次有的工具。不抛错
   */
  tail(conversation: ConversationPlace, tools: readonly string[]): string | undefined;
  /** 估算上下文时用的那一块：同 tail，不去问城市名 */
  estimate(conversation: ConversationPlace, tools: readonly string[]): string | undefined;
  /**
   * 她用工具查：最近的点不是刚有的就向手机现取一次（最多 3 秒），再等城市名和附近的道路（一起最多 2 秒）。24 小时内没有
   * 点时返回 undefined。已经不是用户自己的会话时抛 ToolError
   */
  locate(
    conversationId: string | undefined,
    signal: AbortSignal,
  ): Promise<Parameters<typeof locationText>[0] | undefined>;
  /**
   * 她用工具改间隔：填的是默认的间隔时恢复，返回 undefined；否则改这么多小时，返回恢复的时间。已经不是用户自己的会话时抛
   * ToolError
   */
  adjustInterval(
    conversationId: string | undefined,
    change: { minutes: number; hours: number },
  ): Promise<Date | undefined>;
};

export function createLocationService({
  db,
  notify,
  askPhone,
  city: citySource,
  address,
  owner,
  storage,
  logger,
  clock = systemClock,
}: {
  db: LocationDb;
  /** 间隔、地点变了：推 location 事件 */
  notify: () => void;
  /** 向连着的手机现取一次（id 是这一次的编号），一部都没有时返回 false */
  askPhone: (id: string) => boolean;
  /** 城市名从哪里查 */
  city: CitySource;
  /** 附近的道路从哪里查 */
  address: AddressSource;
  /** 此刻设置里的 owner */
  owner: () => string | undefined;
  /** 照会话 id 查它在哪里 */
  storage: Pick<Storage, 'overview'>;
  logger: Logger;
  clock?: Clock;
}): LocationService {
  let stopped = false;
  let intervalTimer: unknown;
  let pruneTimer: unknown;
  const phone = createPhone(askPhone, clock);
  const cities = createCityNames(citySource, logger, clock);
  const now = () => clock.now().getTime();

  const logFailure = (error: unknown, failed: string) =>
    logger.error(
      { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      failed,
    );

  /** 定时器里做的、不能抛错的事：出错只记日志，返回 undefined */
  function guarded<T>(run: () => T, failed: string): T | undefined {
    try {
      return run();
    } catch (error) {
      logFailure(error, failed);
      return undefined;
    }
  }

  /** 末尾那一块、两个工具都只在用户自己的会话里有，照此刻设置里的 owner 认。群里绝不给（用户的硬要求），判断只在这一处 */
  const mayKnow = (conversation: ConversationPlace) => isOwnConversation(conversation, owner());

  /** 执行工具时再认一次：从回复开始到现在，设置里的 owner 可能换了人 */
  async function mustBeOwn(conversationId: string | undefined, refused: string): Promise<void> {
    const conversation =
      conversationId === undefined
        ? undefined
        : await storage.overview(conversationId, { textChars: 0 });
    if (!conversation || !mayKnow(conversation)) throw new ToolError(refused);
  }

  /** 此刻的间隔 */
  function intervalNow(): LocationResponse['interval'] {
    const changed = db.interval();
    return changed && Date.parse(changed.until) > now() ? changed : { minutes: defaultMinutes };
  }

  /** 最近一个点 */
  function latestPoint() {
    const [point] = db.points();
    return point;
  }

  /** 最近一个点，和那时在哪个标记的地点里；没有点、太久了时没有 */
  function whereabouts() {
    const point = latestPoint();
    if (!point || now() - Date.parse(point.at) > staleMs) return undefined;
    return { point, place: placeAt(db.points(), db.places(), db.moves()), now: clock.now() };
  }

  /** 这个点附近的道路，最多等 namesMs。每次现查，不留着 */
  async function roadNear(
    point: Pick<LocationPoint, 'latitude' | 'longitude' | 'accuracy'>,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    if (point.accuracy > maxRoadAccuracy) return undefined;
    const late = new AbortController();
    const timer = clock.setTimeout(() => late.abort(), namesMs);
    const found = await address(point, AbortSignal.any([signal, late.signal]));
    clock.clearTimeout(timer);
    return tidyName(found?.road ?? '') || undefined;
  }

  /** 请求末尾的那一块。look 为真时，城市名还不知道就在后台问 */
  const block = (conversation: ConversationPlace, tools: readonly string[], look: boolean) =>
    guarded(() => {
      const where = mayKnow(conversation) ? whereabouts() : undefined;
      if (!where) return undefined;
      if (look) cities.look(where.point);
      const city = cities.known(where.point);
      return locationBlock({ ...where, city }, tools.includes(locateToolName));
    }, 'location.tell_failed');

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

  function changeInterval({
    minutes,
    until,
    by,
  }: Parameters<LocationService['changeInterval']>[0]): boolean {
    const { min, max } = intervalMinutes;
    if (!Number.isInteger(minutes) || minutes < min || minutes > max) return false;
    if (!(until.getTime() > now())) return false;
    db.setInterval({ minutes, until: until.toISOString(), by });
    notify();
    watchInterval();
    return true;
  }

  function resetInterval(): void {
    if (!db.interval()) return;
    db.setInterval(undefined);
    notify();
    watchInterval();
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
      phone.stop();
    },
    read() {
      const places = db.places();
      const point = latestPoint();
      return {
        interval: intervalNow(),
        places,
        last: point
          ? {
              at: point.at,
              accuracy: point.accuracy,
              placeId: placeAt(db.points(), places, db.moves())?.id ?? null,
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
      phone.received(points);
      // 先在后台问好最近一个点的城市名，她要看时多半已经有了
      guarded(() => {
        const where = whereabouts();
        if (where) cities.look(where.point);
      }, 'location.city_failed');
      return true;
    },
    clearPoints() {
      const count = db.deletePoints();
      cities.forget();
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
    changeInterval,
    resetInterval,
    available: (conversation) =>
      conversation !== undefined &&
      mayKnow(conversation) &&
      guarded(() => {
        const point = latestPoint();
        return point !== undefined && now() - Date.parse(point.at) <= keepMs;
      }, 'location.tell_failed') === true,
    tail: (conversation, tools) => block(conversation, tools, true),
    estimate: (conversation, tools) => block(conversation, tools, false),
    async locate(conversationId, signal) {
      await mustBeOwn(conversationId, locateRefusedText);
      const started = now();
      const before = latestPoint();
      const fresh = before !== undefined && started - Date.parse(before.at) <= freshMs;
      const got = fresh || (await phone.ask()) === true;
      signal.throwIfAborted();
      const point = whereabouts()?.point;
      const [road] = point
        ? await Promise.all([roadNear(point, signal), cities.wait(point, namesMs)])
        : [];
      // 等的时候可能又收到了新的点、改了地点：照此刻的写，道路只在还是那个点时写
      const where = whereabouts();
      logger.info(
        {
          conversationId,
          waitedMs: now() - started,
          ...(fresh ? {} : { fetched: got }),
          found: where !== undefined,
        },
        'location.queried',
      );
      return (
        where && {
          ...where,
          city: cities.known(where.point),
          road: where.point.id === point?.id ? road : undefined,
          interval: intervalNow(),
          missed: !got,
        }
      );
    },
    async adjustInterval(conversationId, { minutes, hours }) {
      await mustBeOwn(conversationId, intervalRefusedText);
      if (minutes === defaultMinutes) {
        resetInterval();
        return undefined;
      }
      const until = new Date(now() + hours * 3_600_000);
      if (!changeInterval({ minutes, until, by: 'assistant' })) throw new Error('间隔不对');
      return until;
    },
  };
}
