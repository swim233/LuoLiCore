import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// 通行密钥的 challenge（ADR-0034）：发出去的不记，每一个自己带着发出的时间和签名，交回来时验签名、验有效期。
// 签名用核心服务每次启动随机生成的密钥（只在内存里），签的是「随机数 + 发出时间 + 用途 + 站点 + 绑的登录」：
// 换了用途（登录、添加）、站点、登录就对不上；重启以后发过的都作废。
// 只记用过的（防重放），而且是核对全部通过以后才记：只有手里有通行密钥的人才能往这张表里加东西，外人一直刷选项
// 也挤不掉本人的 challenge（要是记发出去的、满了丢最旧的，外人刷接口就能让本人一直登录失败）

/** 一个 challenge 多久有效 */
export const challengeTtlMs = 5 * 60_000;

/** 发出时间往后最多认这么多（时钟回拨了一点时不至于全部作废） */
const skewMs = 60_000;

const nonceBytes = 16;
const timeBytes = 8;
const macBytes = 32;

/** 用途：用通行密钥登录、添加通行密钥 */
export type ChallengePurpose = 'login' | 'add';

/**
 * 绑定的东西：站点（rpId），添加时另有发起添加的那个登录（登录令牌的哈希；CLI 令牌的写 cli）。登录时没有登录可绑
 */
export type ChallengeBinding = { purpose: ChallengePurpose; rpId: string; owner?: string };

/** ok 有效；unknown 不是这里发的（签名对不上：别的用途、站点、登录，重启以前发的，乱写的）；expired 过期；used 用过 */
export type ChallengeVerdict = 'ok' | 'unknown' | 'expired' | 'used';

export type Challenges = {
  /** 发一个：base64url，56 字节（随机数 16、发出时间 8、签名 32） */
  issue(binding: ChallengeBinding): string;
  /** 查一个交回来的 challenge（不记为用过） */
  check(value: string, binding: ChallengeBinding): ChallengeVerdict;
  /** 核对全部通过以后记为用过，到期以后从表里清掉 */
  spend(value: string): void;
};

/** now 是「现在」（毫秒），测试里用假时钟 */
export function createChallenges(now: () => number): Challenges {
  const key = randomBytes(32);
  /** 用过的 → 到期的时刻 */
  const used = new Map<string, number>();

  function macOf(nonce: Buffer, time: Buffer, { purpose, rpId, owner = '' }: ChallengeBinding) {
    const hmac = createHmac('sha256', key);
    hmac.update(nonce).update(time);
    // 各段之间用 \0 隔开（rpId、令牌哈希里都没有 \0），不会有两种拼法拼出同一串
    hmac.update(`\0${purpose}\0${rpId}\0${owner}`);
    return hmac.digest();
  }

  function prune(at: number): void {
    for (const [value, expires] of used) if (expires <= at) used.delete(value);
  }

  return {
    issue(binding) {
      const nonce = randomBytes(nonceBytes);
      const time = Buffer.alloc(timeBytes);
      time.writeBigUInt64BE(BigInt(now()));
      return Buffer.concat([nonce, time, macOf(nonce, time, binding)]).toString('base64url');
    },
    check(value, binding) {
      if (!/^[A-Za-z0-9_-]+$/.test(value)) return 'unknown';
      const bytes = Buffer.from(value, 'base64url');
      if (bytes.length !== nonceBytes + timeBytes + macBytes) return 'unknown';
      const nonce = bytes.subarray(0, nonceBytes);
      const time = bytes.subarray(nonceBytes, nonceBytes + timeBytes);
      const mac = bytes.subarray(nonceBytes + timeBytes);
      if (!timingSafeEqual(mac, macOf(nonce, time, binding))) return 'unknown';
      const issued = Number(time.readBigUInt64BE());
      const at = now();
      if (issued > at + skewMs || at - issued >= challengeTtlMs) return 'expired';
      prune(at);
      return used.has(bytes.toString('base64url')) ? 'used' : 'ok';
    },
    spend(value) {
      prune(now());
      // 照解出来的字节记（同一串字节的 base64url 末位能有几种写法）
      const bytes = Buffer.from(value, 'base64url');
      used.set(
        bytes.toString('base64url'),
        Number(bytes.readBigUInt64BE(nonceBytes)) + challengeTtlMs,
      );
    },
  };
}
