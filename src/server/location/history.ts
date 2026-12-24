import type { LocationPlace } from '../types.js';
import { daysOf, type Day } from './days.js';
import type { LocationDb } from './location-db.js';
import { createStays, type Stay } from './stays.js';
import { createWhereTracker } from './where.js';

// 历史位置（ADR-0041）：哪天到过哪里。还留着的点用到时现算；点到期以前把停留算好、长期留着，从算到的那里接着往下算，
// 所以同一天在点到期前后查出来的一样

export type LocationHistory = {
  /** 从 from 那天到 to 那天，各天到过哪里 */
  days(from: Date, to: Date): Day[];
  /** 最近一个点那时在哪个标记的地点里 */
  place(): LocationPlace | undefined;
  /** 早于这个时间的点：先把停留算好存下，再删掉。返回删了几个 */
  settle(before: Date): number;
  /** 点和停留全部删掉，返回删了几个点 */
  clear(): number;
};

export function createLocationHistory(db: LocationDb, now: () => Date): LocationHistory {
  /** 从算到的那里接着算 */
  function resume(last: Stay | undefined) {
    const settled = db.settled() ?? { entered: [] };
    return createStays(db.places(), { ...settled, ...(last && { last }) });
  }

  return {
    days(from, to) {
      const stored = db.stays();
      const run = resume(stored.pop());
      for (const point of db.points(db.settled()?.at)) run.add(point);
      const stays = [...stored, ...run.stays];
      return daysOf({ stays, stillThere: run.stillThere() }, from, to, now());
    },
    place() {
      const settled = db.settled();
      const tracker = createWhereTracker(db.places(), settled?.entered);
      for (const point of db.points(settled?.at)) tracker.add(point);
      return tracker.place();
    },
    settle(before) {
      const until = before.toISOString();
      return db.atomically(() => {
        const stored = db.stays();
        const run = resume(stored.pop());
        let at: string | undefined;
        for (const point of db.points(db.settled()?.at)) {
          if (point.at >= until) break;
          run.add(point);
          ({ at } = point);
        }
        if (at !== undefined) {
          db.replaceStays([...stored, ...run.stays]);
          db.setSettled({ at, ...run.state() });
        }
        return db.deletePoints(until);
      });
    },
    clear: () =>
      db.atomically(() => {
        // 手机的钟快几分钟时，最后一个点比现在晚：不算到它为止的话，重发时它又回来了
        const last = db.latestPoint()?.at ?? db.settled()?.at ?? '';
        const at = now().toISOString();
        db.replaceStays([]);
        db.setSettled({ at: at > last ? at : last, entered: [] });
        return db.deletePoints();
      }),
  };
}
