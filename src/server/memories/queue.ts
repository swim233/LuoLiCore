// 记忆的操作排队。同一步里的几个工具调用是并发执行的，两个新增同时来时不能都以为「还没满」：一份记忆的操作排成一串。
// 会话自己的那份按会话排；合并后的那份（ADR-0042）不管从哪个会话来都排成一串。合并、撤销、owner 换人会改掉哪个会话用
// 哪一份，和别的操作都不同时做

export type MemoryQueue = {
  /**
   * 排进这个会话该用的那份的那一串。轮到时才看用的是哪一份：share 是合并后的那份此刻的那一次合并（见核心的
   * sharedMemoryJoin），会话自己的为 undefined；做完之前不会变。同一个会话的按调用的先后
   */
  run<T>(conversationId: string, work: (share: number | undefined) => Promise<T>): Promise<T>;
  /** 独占：等已经排着的全部做完再做，之后来的等它做完 */
  alone<T>(work: () => Promise<T>): Promise<T>;
};

/** 做完就兑现，不管成没成，从不出错 */
const settled = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => {},
    () => {},
  );

export function createMemoryQueue(
  shareOf: (conversationId: string) => Promise<number | undefined>,
): MemoryQueue {
  // 每个会话只留最后一个还没做完的，做完了就去掉；不同会话互不等待
  const tails = new Map<string, Promise<unknown>>();
  // 最近一次独占的；没有时是做完了的
  let barrier: Promise<unknown> = Promise.resolve();
  // 合并后的那份的那一串：先轮到自己会话的，再在这里排
  let sharedTail: Promise<unknown> = Promise.resolve();

  return {
    run(conversationId, work) {
      const previous = tails.get(conversationId) ?? barrier;
      const result = previous.then(async () => {
        const share = await shareOf(conversationId);
        if (share === undefined) return work(undefined);
        const turn = sharedTail.then(() => work(share));
        sharedTail = settled(turn);
        return turn;
      });
      const tail = settled(result);
      tails.set(conversationId, tail);
      void tail.then(() => {
        if (tails.get(conversationId) === tail) tails.delete(conversationId);
      });
      return result;
    },
    alone(work) {
      // 排着的都由它等，之后来的从它后面排起
      const result = Promise.all([barrier, ...tails.values()]).then(work);
      barrier = settled(result);
      tails.clear();
      return result;
    },
  };
}
