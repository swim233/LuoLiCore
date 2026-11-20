import type { MatchState } from '../feeds-db.js';

// 条件成立（trigger 为 match，ADR-0015）的状态怎么走：纯函数，引擎每次查通时调用，状态存在 feeds.db
// 的「谁在盯」那一行上。成立是「一次取到的条目里有一条符合 where」，0 条是不成立。
// 查不到的那一次不调用（状态不动）

/** 一次查通看到的：条件成立没有、取到几条、几条符合、什么时候（ISO） */
export type MatchObservation = { matching: boolean; total: number; matched: number; at: string };

/**
 * 起点：建任务、改了条件或来源以后重新查的那一次，对账补上以后第一次查通。成立着的不待命：要先变回不成立
 * （并满 rearm_minutes）再成立才到点；不成立的待命
 */
export function initialMatch({ matching, total, matched, at }: MatchObservation): MatchState {
  return { matching, since: at, armed: !matching, total, matched };
}

/**
 * 查通一次以后的状态，和这一次要不要到点。还没有状态时照起点定，不到点。有状态时：
 * 1. 成立没有和上次不同：记下，since 改成这一次的时刻；
 * 2. 成立：待命时到点一次，然后不再待命；不待命时什么都不做（同一轮）；
 * 3. 不成立、不待命：没填 rearm_minutes 时马上待命；填了时，在这一次已经连续不成立满那么多分钟才待命
 */
export function advanceMatch(
  previous: MatchState | undefined,
  observed: MatchObservation,
  rearmMinutes: number | undefined,
): { state: MatchState; triggered: boolean } {
  if (!previous) return { state: initialMatch(observed), triggered: false };
  let { matching, since, armed } = previous;
  if (observed.matching !== matching) {
    matching = observed.matching;
    since = observed.at;
  }
  let triggered = false;
  if (matching) {
    if (armed) {
      triggered = true;
      armed = false;
    }
  } else if (!armed) {
    armed =
      rearmMinutes === undefined ||
      Date.parse(observed.at) - Date.parse(since) >= rearmMinutes * 60_000;
  }
  return {
    state: { matching, since, armed, total: observed.total, matched: observed.matched },
    triggered,
  };
}
