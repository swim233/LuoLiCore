/** 概括的请求同时最多发几个：会话的标题、任务和 worker 的合起来算 */
const maxRunning = 2;

/** 轮到时才执行 run；first 时插到最前面 */
export type GistQueue = <T>(run: () => Promise<T>, options?: { first?: boolean }) => Promise<T>;

export function createGistQueue(): GistQueue {
  let running = 0;
  const waiting: Array<() => void> = [];

  function next(): void {
    if (running >= maxRunning) return;
    const start = waiting.shift();
    if (!start) return;
    running++;
    start();
  }

  return async (run, { first = false } = {}) => {
    await new Promise<void>((resolve) => {
      if (first) waiting.unshift(resolve);
      else waiting.push(resolve);
      next();
    });
    try {
      return await run();
    } finally {
      running--;
      next();
    }
  };
}
