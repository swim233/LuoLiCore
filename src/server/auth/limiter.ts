// 密码登录的失败限速（ADR-0034）：只算密码错（登录时的，改密码时当前密码错的）；没设密码、被锁时被拒的不算。
// 计数在内存里，重启清空。通行密钥猜不了，不在这里

/** 同一 IP：这么长时间里错了这么多次，锁这个 IP 这么久（从最后那一次起算） */
export const ipLimit = { failures: 5, windowMs: 15 * 60_000, lockMs: 15 * 60_000 } as const;

/** 所有来源合计：这么长时间里错了这么多次，密码登录整个停这么久（从最后那一次起算） */
export const totalLimit = { failures: 20, windowMs: 60 * 60_000, pauseMs: 60 * 60_000 } as const;

/** 被挡住了：哪一道（同一 IP 被锁、合计那一道停了），到什么时候 */
export type Blocked = { reason: 'ip' | 'total'; until: Date };

export type Limiter = {
  /** 这个 IP 此刻能不能试密码；不能时是哪一道挡住的（合计那一道先看） */
  check(ip: string): Blocked | undefined;
  /** 记一次密码错。这一次让 IP 被锁、让合计那一道停下时，返回各自到什么时候（锁着期间不会再记，不重复） */
  fail(ip: string): { locked?: Date; paused?: Date };
  /** 这个 IP 密码对了：清掉它的计数（合计那一道不清） */
  succeed(ip: string): void;
};

/** now 是「现在」（毫秒），测试里用假时钟 */
export function createLimiter(now: () => number): Limiter {
  const ips = new Map<string, { failures: number[]; lockedUntil?: number }>();
  let totals: number[] = [];
  let pausedUntil: number | undefined;

  /** 去掉已经不算数、也没锁着的 IP（被记下的失败一小时最多 20 次，这张表很小） */
  function prune(at: number): void {
    for (const [ip, entry] of ips) {
      entry.failures = entry.failures.filter((time) => at - time < ipLimit.windowMs);
      const locked = entry.lockedUntil !== undefined && at < entry.lockedUntil;
      if (!locked) delete entry.lockedUntil;
      if (entry.failures.length === 0 && !locked) ips.delete(ip);
    }
    totals = totals.filter((time) => at - time < totalLimit.windowMs);
  }

  return {
    check(ip) {
      const at = now();
      if (pausedUntil !== undefined && at < pausedUntil) {
        return { reason: 'total', until: new Date(pausedUntil) };
      }
      const lockedUntil = ips.get(ip)?.lockedUntil;
      if (lockedUntil !== undefined && at < lockedUntil) {
        return { reason: 'ip', until: new Date(lockedUntil) };
      }
      return undefined;
    },
    fail(ip) {
      const at = now();
      prune(at);
      const result: { locked?: Date; paused?: Date } = {};
      const entry = ips.get(ip) ?? { failures: [] };
      ips.set(ip, entry);
      entry.failures.push(at);
      if (entry.failures.length >= ipLimit.failures) {
        entry.lockedUntil = at + ipLimit.lockMs;
        entry.failures = [];
        result.locked = new Date(entry.lockedUntil);
      }
      totals.push(at);
      if (totals.length >= totalLimit.failures) {
        pausedUntil = at + totalLimit.pauseMs;
        totals = [];
        result.paused = new Date(pausedUntil);
      }
      return result;
    },
    succeed(ip) {
      const entry = ips.get(ip);
      if (!entry) return;
      entry.failures = [];
      if (entry.lockedUntil === undefined) ips.delete(ip);
    },
  };
}
