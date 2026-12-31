import type { TaskDue } from './tasks/due.js';

// 到点的入口（ADR-0010）：任务到点、插件和 worker 的事件要她回一次时，按会话所在的平台交给它的前端。前端在这里登记，任务
// 在这里接上，两边谁先谁后都行（ADR-0049）

/**
 * 一个平台的前端给出的入口。两个函数都要马上返回，不等合并、不等回复；出错只记日志
 * - deliver：交给前端当作一次触发；
 * - accepts：这个会话现在还收不收到点（如 Telegram 的群已经被移出白名单就不收）。到点时（准时的、
 *   超时的都算）在写事件之前先问；不收时这次到点的任务取消，不写事件、不触发。前端正在退出不算不收。
 *   任务服务不认识白名单，由前端回答
 */
export type TaskEntrance = {
  deliver(due: TaskDue): void | Promise<void>;
  accepts(conversationId: string): boolean | Promise<boolean>;
};

/** 任务那一头，规矩见任务服务的这两个函数。setEntrance 返回去掉它的函数 */
export type EntranceTarget = {
  expectEntrance(platform: string): void;
  setEntrance(platform: string, entrance: TaskEntrance): () => void;
};

export type Entrances = {
  /** 前端登记一个平台的入口，返回撤掉的函数，只撤这一份。同一个平台已经登记时抛错 */
  register(platform: string, entrance: TaskEntrance): () => void;
  /** 这个平台会有入口，只是要晚一点才登记（Telegram 连上以后）：在那之前到点的先放着 */
  expect(platform: string): void;
  /** 任务接上：在这之前说过会有的、登记了的都告诉它，以后的当场告诉。返回断开的函数 */
  connect(target: EntranceTarget): () => void;
};

export function createEntrances(): Entrances {
  const registered = new Map<string, { entrance: TaskEntrance; unset?: () => void }>();
  /** 任务接上之前说过会有的 */
  const expected = new Set<string>();
  let target: EntranceTarget | undefined;

  return {
    register(platform, entrance) {
      if (registered.has(platform)) {
        throw new Error(`${platform} 平台的到点入口已登记，不可重复登记`);
      }
      const mine = { entrance, unset: target?.setEntrance(platform, entrance) };
      registered.set(platform, mine);
      return () => {
        if (registered.get(platform) !== mine) return;
        registered.delete(platform);
        mine.unset?.();
      };
    },
    expect(platform) {
      if (target) target.expectEntrance(platform);
      else expected.add(platform);
    },
    connect(next) {
      if (target) throw new Error('到点入口的接收方已登记，不可重复登记');
      target = next;
      for (const platform of expected) {
        if (!registered.has(platform)) next.expectEntrance(platform);
      }
      for (const [platform, mine] of registered) {
        mine.unset = next.setEntrance(platform, mine.entrance);
      }
      return () => {
        if (target === next) target = undefined;
      };
    },
  };
}
