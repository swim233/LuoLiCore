/* 动态贴纸排队开播（纯逻辑）。同一页里的 worker 合用一块内存上限：两张写得刻意的同时展开，整个标签页会崩；
   一张一张来，前一张画出第一帧、或者被结束掉以后才轮到下一张。正常的贴纸一张只要零点几秒。 */

export function createTurns() {
  const queue: (() => void)[] = [];
  let holder: (() => void) | null = null;
  const next = () => {
    holder = queue.shift() ?? null;
    holder?.();
  };
  /** 轮到时调 start；返回让出（还没轮到就是退出排队），调几次都行 */
  return function take(start: () => void) {
    // 同一个函数排两次也是两个位置
    const entry = () => start();
    queue.push(entry);
    if (!holder) next();
    return () => {
      if (holder === entry) next();
      else {
        const i = queue.indexOf(entry);
        if (i >= 0) queue.splice(i, 1);
      }
    };
  };
}
