type Lane = { starts: number[]; waiting: Array<() => void>; timer?: NodeJS.Timeout };

/**
 * 排队：同一个 lane 在 windowMs 毫秒里最多放行 max 次，多的照先后等着。signal 中止时马上抛出它的原因，不占位置
 */
export function createPace(max: number, windowMs: number) {
  const lanes = new Map<string, Lane>();

  function pump(lane: Lane): void {
    while (lane.waiting.length > 0) {
      const wait = (lane.starts.at(-max) ?? -Infinity) + windowMs - performance.now();
      if (wait > 0) {
        lane.timer ??= setTimeout(() => {
          delete lane.timer;
          pump(lane);
        }, Math.ceil(wait));
        return;
      }
      lane.starts = [...lane.starts, performance.now()].slice(-max);
      lane.waiting.shift()!();
    }
  }

  return async (name: string, signal: AbortSignal): Promise<void> => {
    signal.throwIfAborted();
    const lane = lanes.get(name) ?? { starts: [], waiting: [] };
    lanes.set(name, lane);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const stop = () => {
      // 刚放行、还没往下走的已经不在队里
      const index = lane.waiting.indexOf(resolve);
      if (index >= 0) lane.waiting.splice(index, 1);
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', stop, { once: true });
    lane.waiting.push(resolve);
    pump(lane);
    try {
      await promise;
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
}
