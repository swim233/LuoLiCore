/** 定时器用的时钟；测试里换成假的 */
export type Clock = {
  now(): Date;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export const systemClock: Clock = {
  now: () => new Date(),
  // 不拖住进程退出
  setTimeout: (run, ms) => setTimeout(run, ms).unref(),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** 定时器一次最多等这么久，到时候重新看一眼：电脑睡眠、系统改时间之后也能及时发现到点了 */
export const maxWaitMs = 60_000;
