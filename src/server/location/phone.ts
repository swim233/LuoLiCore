import { randomUUID } from 'node:crypto';
import type { Clock } from '../tasks/service.js';
import type { LocationPoint } from '../types.js';

// 向手机现取一次位置（ADR-0041）：她用工具查用户在哪时要一次，手机照旧经上报的接口回

/** 最多等手机多久 */
const askMs = 3_000;
/** 取得的时间最多比要的时候早多少：手机的钟可能慢一点 */
const slowMs = 10_000;

export type Phone = {
  /**
   * 要一次。返回等不等得到（最多等 askMs，不抛错）；没有手机连着时返回 undefined，不用等。正在要的时候又来要，合成一次，
   * 等的是同一次
   */
  ask(): Promise<boolean> | undefined;
  /** 收下了这些点：有一个是正在要的那一次之后取得的，就算取到了（见 slowMs）。不核对编号 */
  received(points: readonly LocationPoint[]): void;
  /** 不再等 */
  stop(): void;
};

/** send 把编号发给连着的手机，一部都没有时返回 false */
export function createPhone(send: (id: string) => boolean, clock: Clock): Phone {
  let asking: { since: number; answer: Promise<boolean>; end: (got: boolean) => void } | undefined;

  return {
    ask() {
      if (asking) return asking.answer;
      if (!send(randomUUID())) return undefined;
      const { promise: answer, resolve } = Promise.withResolvers<boolean>();
      const timer = clock.setTimeout(() => asking?.end(false), askMs);
      const end = (got: boolean) => {
        clock.clearTimeout(timer);
        asking = undefined;
        resolve(got);
      };
      asking = { since: clock.now().getTime() - slowMs, answer, end };
      return answer;
    },
    received(points) {
      const since = asking?.since;
      if (since !== undefined && points.some(({ at }) => Date.parse(at) >= since)) {
        asking?.end(true);
      }
    },
    stop: () => asking?.end(false),
  };
}
