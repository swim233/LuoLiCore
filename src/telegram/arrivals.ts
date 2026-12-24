/* 在路上的更新（ADR-0020）。「在路上」：前端从 getUpdates 收到了、还没处理完（记进历史，或者确定不记）的
   更新。按聊天、按收到的先后排着；相册的几条合成一个，排在它第一条的位置上，几条都处理完才算处理完。两处用它：
   - 适配器照先后处理：同一个聊天里，一条更新等它前面的都处理完再处理。轮询要晚一会儿才交出来的（deferred：
     相册、相册里某一条的编辑，Chat SDK 的轮询先攒着它们）从收到算起最多等 limitMs，过了就不再等它，后面的
     接着处理，它也从这里去掉（晚到时照常处理）。别的照旧等到处理完；
   - bot 等在路上的消息：一轮等待合并到时间时，触发者在这个聊天里还有新消息在路上（heldFor），就先不开始
     回复。每条新消息从收到算起最多算 limitMs；编辑不算。
   另外记着最近一次成功的拉取带回了谁的新消息：Telegram 收到第一条就返回，紧跟着的那一条要等下一次拉取才带回来。
   下一次成功了才知道后面还有没有（「确认」）；它断了、卡住时，另一条根本没收到，上面那本账里看不到。所以一轮
   等待合并到时间时，触发者的消息还没确认（unconfirmedFor）也先不开始回复，上限同样是从收到算起 limitMs。
   不依赖 Chat SDK，时钟能换（测试里用假的）。 */

/** 在路上的更新从收到算起最多算多久（等它的先后、等它开始回复都是），过了就当它不在路上 */
export const arrivalLimitMs = 20_000;

/**
 * 相册从第一条收到算起，最多等这么久来确认后面没有了，过了就处理手上的几张。比上面的短：之后攒齐最多还要 2 秒，剩下的
 * 用来下载图片（见 leftFor）
 */
export const albumLimitMs = 12_000;

/** 时钟：现在的时刻（毫秒），过一会儿调用一个函数（返回取消的函数） */
export type Clock = {
  now(): number;
  later(fn: () => void, ms: number): () => void;
};

export const systemClock: Clock = {
  now: () => Date.now(),
  later(fn, ms) {
    const timer = setTimeout(fn, ms);
    // 只是上限的计时，不拖住进程退出
    timer.unref();
    return () => clearTimeout(timer);
  },
};

/** 一条更新是什么：在哪个聊天、新消息的发言人（编辑没有）、轮询是不是要晚一会儿才交出来 */
export type ArrivalInfo = {
  chatId: string;
  /**
   * 新消息的发言人（Telegram 用户 id；代发的群、频道是它的 chat id，见 message.ts 的 senderOf）：等在路上的
   * 消息只看新消息
   */
  userId?: string;
  /** 新消息的 message_id（编辑没有）：处理它时据此问还剩多久（leftFor） */
  messageId?: number;
  /** 轮询要晚一会儿才交出来（相册、相册里某一条的编辑）：等它最多等到上限 */
  deferred?: boolean;
};

/** 一条更新离开：处理完了（settled），或者轮询晚交出来的过了上限、不再等它（expired） */
export type Departure = { key: string; chatId: string; reason: 'settled' | 'expired' };

/** 轮到一条更新：wait 是前面的都处理完（晚交出来的过了上限也算）；前面没有在路上的时没有 */
export type Turn = {
  wait?: Promise<void>;
  /** 前面有轮询还没交出来的：等前面的这一段不能让轮询等着（见 adapter.ts 的 processInOrder） */
  afterDeferred: boolean;
};

type Arrival = {
  key: string;
  chatId: string;
  userId?: string;
  /** 是哪几条新消息（相册的各条） */
  messageIds: Set<number>;
  deferred: boolean;
  receivedAt: number;
  /** 还没处理完的几条（相册是各条，别的只有它自己） */
  parts: Set<string>;
  /** 已经开始处理（轮询交出来了） */
  started: boolean;
  /** 有更新在等它时，最早开始等的时刻 */
  waitingSince?: number;
  /** 离开时兑现 */
  done: Promise<void>;
  finish: () => void;
  /** 过了上限时兑现 */
  expired: Promise<void>;
  expire: () => void;
  cancelTimer: () => void;
};

export type Arrivals = ReturnType<typeof createArrivals>;

/** bot 看的那一部分：谁的消息还在路上、谁的还没确认，变了时通知；正在处理的这条还剩多久 */
export type InFlight = Pick<
  Arrivals,
  'heldFor' | 'unconfirmedFor' | 'leftFor' | 'onLeave' | 'onConfirm'
>;

export function createArrivals({
  limitMs = arrivalLimitMs,
  albumMs = albumLimitMs,
  clock = systemClock,
  onTimeout,
}: {
  limitMs?: number;
  albumMs?: number;
  clock?: Clock;
  /** 有更新在等的、轮询晚交出来的一条过了上限，不再等它：在哪个聊天、最早的那个等了多久 */
  onTimeout?: (info: { chatId: string; waitedMs: number }) => void;
} = {}) {
  const byKey = new Map<string, Arrival>();
  // 每个聊天里在路上的，按收到的先后
  const byChat = new Map<string, Arrival[]>();
  const listeners = new Set<(departure: Departure) => void>();
  // 还没确认的新消息：最近一次成功的拉取是什么时候、带回了哪些聊天里谁的（聊天 → 发言人）。更早的都确认过了
  let unconfirmed: { at: number; senders: Map<string, Set<string>> } = {
    at: 0,
    senders: new Map(),
  };
  // 拉取正在进行，或者没连上、在等重试：这时才等得到确认
  let pulling = false;
  const confirmListeners = new Set<(chatId: string) => void>();

  /** 从账里去掉，前面等它的接着走；没有 reason 时不通知（停止时） */
  function leave(arrival: Arrival, reason?: Departure['reason']): void {
    if (byKey.get(arrival.key) !== arrival) return;
    byKey.delete(arrival.key);
    const list = byChat.get(arrival.chatId) ?? [];
    list.splice(list.indexOf(arrival), 1);
    if (list.length === 0) byChat.delete(arrival.chatId);
    arrival.cancelTimer();
    arrival.finish();
    if (!reason) return;
    for (const listener of listeners) {
      try {
        listener({ key: arrival.key, chatId: arrival.chatId, reason });
      } catch {
        // 通知出错不影响别的
      }
    }
  }

  /** 过了上限：不再算在路上。轮询晚交出来的不再等它，从账里去掉；别的还排着，等它处理完 */
  function expire(arrival: Arrival): void {
    arrival.expire();
    if (!arrival.deferred || byKey.get(arrival.key) !== arrival) return;
    if (arrival.waitingSince !== undefined) {
      try {
        onTimeout?.({ chatId: arrival.chatId, waitedMs: clock.now() - arrival.waitingSince });
      } catch {
        // 记日志出错也照样不再等它
      }
    }
    leave(arrival, 'expired');
  }

  return {
    /**
     * 收到一条更新，排在这个聊天的最后。key 已经在路上时（相册的又一条）只加上这一条（part），
     * 位置和收到的时刻照第一条的
     */
    receive(key: string, info: ArrivalInfo, part = key): void {
      const messageIds = info.messageId === undefined ? [] : [info.messageId];
      const found = byKey.get(key);
      if (found) {
        found.parts.add(part);
        for (const id of messageIds) found.messageIds.add(id);
        return;
      }
      let resolveDone!: () => void;
      let resolveExpired!: () => void;
      const arrival: Arrival = {
        key,
        chatId: info.chatId,
        userId: info.userId,
        messageIds: new Set(messageIds),
        deferred: info.deferred ?? false,
        receivedAt: clock.now(),
        parts: new Set([part]),
        started: false,
        done: new Promise<void>((resolve) => (resolveDone = resolve)),
        finish: () => resolveDone(),
        expired: new Promise<void>((resolve) => (resolveExpired = resolve)),
        expire: () => resolveExpired(),
        cancelTimer: () => {},
      };
      arrival.cancelTimer = clock.later(() => expire(arrival), limitMs);
      byKey.set(key, arrival);
      const list = byChat.get(info.chatId) ?? [];
      list.push(arrival);
      byChat.set(info.chatId, list);
    },

    /** 开始处理它了（轮询交出来了） */
    begin(key: string): void {
      const arrival = byKey.get(key);
      if (arrival) arrival.started = true;
    },

    /** 轮到它了没有：前面还在路上的（见 Turn）。不在账里的（已经离开）前面没有要等的 */
    turn(key: string): Turn {
      const arrival = byKey.get(key);
      const list = arrival ? byChat.get(arrival.chatId)! : [];
      const ahead = arrival ? list.slice(0, list.indexOf(arrival)) : [];
      if (ahead.length === 0) return { afterDeferred: false };
      const now = clock.now();
      const waits = ahead.map((prior) => {
        if (!prior.deferred) return prior.done;
        prior.waitingSince ??= now;
        return Promise.race([prior.done, prior.expired]);
      });
      return {
        wait: Promise.all(waits).then(() => {}),
        afterDeferred: ahead.some((prior) => prior.deferred),
      };
    },

    /** 它的一条（part）处理完了；几条都处理完时离开 */
    settle(key: string, part = key): void {
      const arrival = byKey.get(key);
      if (!arrival) return;
      arrival.parts.delete(part);
      if (arrival.parts.size === 0) leave(arrival, 'settled');
    },

    /**
     * 这个聊天里这几个人还有新消息在路上（没过上限）时，最晚的那一条还要算多久（毫秒）；没有时 undefined
     */
    heldFor(chatId: string, userIds: readonly string[]): number | undefined {
      const now = clock.now();
      let until: number | undefined;
      for (const arrival of byChat.get(chatId) ?? []) {
        if (arrival.userId === undefined || !userIds.includes(arrival.userId)) continue;
        const end = arrival.receivedAt + limitMs;
        if (end > now) until = Math.max(until ?? end, end);
      }
      return until === undefined ? undefined : until - now;
    },

    /**
     * 这个聊天里的这条新消息（相册算在一起）从收到算起，离上限还有多久（毫秒）；过了上限、不在账里的是 0。处理它的
     * 赶在这之前记下，等着它的那一轮才等得到
     */
    leftFor(chatId: string, messageId: number): number {
      const found = byChat.get(chatId)?.find(({ messageIds }) => messageIds.has(messageId));
      return found ? Math.max(0, found.receivedAt + limitMs - clock.now()) : 0;
    },

    /** 一条更新离开时调用（停止时的清理不调）；返回取消的函数 */
    onLeave(listener: (departure: Departure) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 开始拉取更新。失败、中止都不用报告：还会再拉，照样算没确认 */
    pullStarted(): void {
      pulling = true;
    },

    /**
     * 拉取成功：之前收到的都确认过了，通知那几个聊天。brought 是这次带回来的，先登记（receive）再调这里，通知到的
     * 那一轮才看得到它们在路上
     */
    pullSucceeded(brought: readonly ArrivalInfo[]): void {
      pulling = false;
      const senders = new Map<string, Set<string>>();
      for (const { chatId, userId } of brought) {
        if (userId === undefined) continue;
        senders.set(chatId, (senders.get(chatId) ?? new Set()).add(userId));
      }
      const confirmed = [...unconfirmed.senders.keys()];
      unconfirmed = { at: clock.now(), senders };
      for (const chatId of confirmed) {
        for (const listener of confirmListeners) {
          try {
            listener(chatId);
          } catch {
            // 通知出错不影响别的
          }
        }
      }
    },

    /** 有新消息还没确认：下一次拉取该早点回来 */
    get unconfirmed(): boolean {
      return unconfirmed.senders.size > 0;
    },

    /**
     * 这个聊天里这几个人有新消息还没确认、而且等得到时，还要算多久（毫秒）；没有时 undefined。轮询停在处理
     * 上一批时等不到，不算
     */
    unconfirmedFor(chatId: string, userIds: readonly string[]): number | undefined {
      const senders = unconfirmed.senders.get(chatId);
      if (!pulling || !senders || !userIds.some((id) => senders.has(id))) return undefined;
      const left = unconfirmed.at + limitMs - clock.now();
      return left > 0 ? left : undefined;
    },

    /**
     * 轮询还攒着相册（或者相册里某一条的编辑）没交出来时，最早的那个还能再等多久来确认（毫秒，过了是 0）；没有攒着的
     * 是 undefined
     */
    collectingFor(): number | undefined {
      const since = [...byKey.values()].flatMap(({ deferred, started, receivedAt }) =>
        deferred && !started ? [receivedAt] : [],
      );
      if (since.length === 0) return undefined;
      return Math.max(0, Math.min(...since) + albumMs - clock.now());
    },

    /** 一个聊天里没确认的消息确认了时调用；返回取消的函数 */
    onConfirm(listener: (chatId: string) => void): () => void {
      confirmListeners.add(listener);
      return () => confirmListeners.delete(listener);
    },

    /**
     * 停止：轮询不会再交出来的（晚交出来、还没开始处理的）不再等它们，去掉，排在后面的接着处理。
     * 已经开始处理的照常等它们处理完。不通知
     */
    stopWaiting(): void {
      for (const arrival of [...byKey.values()]) {
        if (arrival.deferred && !arrival.started) leave(arrival);
      }
    },

    /** 清空（停止的最后），还在等的都接着走。不通知 */
    clear(): void {
      pulling = false;
      unconfirmed = { at: 0, senders: new Map() };
      for (const arrival of [...byKey.values()]) {
        arrival.expire();
        leave(arrival);
      }
    },

    /** 账里有几个（测试用：不留下永远不清的） */
    get size(): number {
      return byKey.size;
    },
  };
}
