import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from '../core/index.js';
import { tokenRefused, transientFailure } from './adapter.js';
import { describeFailure } from './failure.js';

// 启动时连不上 Telegram：隔一会儿再试，一直试到连上。重试的只是启动的两个请求（见 adapter.ts 的 prepare），前端的别的
// 部分都等连上以后才接，所以没连上的那几次不留下什么

/** 第几次没连上以后等多久再试；再往后一直是最后一个。429 给了时间的照它等 */
const retryMs = [2_000, 5_000, 10_000, 15_000] as const;

export type StartRetry = {
  /** 第几次没连上 */
  attempt: number;
  delayMs: number;
  /** 为什么没连上（抹掉了 token） */
  reason: string;
};

/**
 * 试到 attempt 成功为止，返回试了几次。没成时等一会儿再试，每次记一行 telegram.start_retry、调 onRetry。只有 Telegram
 * 说 token 不对（见 tokenRefused）、signal 中止了（等着的时候、请求途中都马上）时抛出；认不出的错误也再试：代理时好时坏，
 * 宁可多试，不能退出。日志里的 kind 照 transientFailure，它说不上来的是 other
 */
export async function untilConnected(
  attempt: () => Promise<void>,
  {
    signal,
    logger,
    redact,
    onRetry,
    pause = (ms, signal) => sleep(ms, undefined, { signal }),
  }: {
    signal: AbortSignal | undefined;
    logger: Logger;
    redact: (text: string) => string;
    onRetry?: ((retry: StartRetry) => void) | undefined;
    /** 等一会儿，中止时抛错；测试里换成可控的 */
    pause?: ((ms: number, signal: AbortSignal | undefined) => Promise<unknown>) | undefined;
  },
): Promise<number> {
  for (let count = 1; ; count++) {
    let delayMs: number;
    try {
      await attempt();
      return count;
    } catch (error) {
      if (signal?.aborted || tokenRefused(error)) throw error;
      const transient = transientFailure(error);
      delayMs = transient?.retryAfterMs ?? retryMs[Math.min(count, retryMs.length) - 1]!;
      const failure = describeFailure(error, redact);
      logger.warn(
        { attempt: count, delayMs, kind: transient?.kind ?? 'other', error: failure },
        'telegram.start_retry',
      );
      const { message, cause } = failure;
      const inner = cause?.at(-1)?.message;
      onRetry?.({
        attempt: count,
        delayMs,
        reason: redact(inner ? `${message}: ${inner}` : message),
      });
    }
    await pause(delayMs, signal);
  }
}
