import { describe, expect, it } from 'vitest';
import {
  albumLimitMs,
  createArrivals,
  type ArrivalInfo,
  type Clock,
  type Departure,
} from './arrivals.js';

/** 假时钟：advance 拨过去，到点的计时依次调用（期间新排的、也到点了的照样调用） */
function fakeClock() {
  let now = 1_000_000;
  let timers: Array<{ at: number; fn: () => void }> = [];
  const clock: Clock = {
    now: () => now,
    later(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.push(timer);
      return () => {
        timers = timers.filter((other) => other !== timer);
      };
    },
  };
  return {
    clock,
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        now = next.at;
        next.fn();
      }
      now = end;
    },
    /** 还排着的计时 */
    get timers() {
      return timers.length;
    },
  };
}

/** 等 promise 都跑完一轮 */
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** 一个 promise 现在兑现了没有（undefined 算兑现了：没有要等的） */
async function resolved(promise: Promise<unknown> | undefined): Promise<boolean> {
  if (!promise) return true;
  let done = false;
  void promise.then(() => (done = true));
  await flush();
  return done;
}

const limitMs = 20_000;

function setup() {
  const time = fakeClock();
  const timeouts: Array<{ chatId: string; waitedMs: number }> = [];
  const arrivals = createArrivals({
    limitMs,
    clock: time.clock,
    onTimeout: (info) => timeouts.push(info),
  });
  const left: Departure[] = [];
  arrivals.onLeave((departure) => left.push(departure));
  return { time, arrivals, timeouts, left };
}

describe('照收到的先后', () => {
  it('同一个聊天里后到的等前面的处理完；不同聊天互不影响', async () => {
    const { arrivals, left } = setup();
    arrivals.receive('u1', { chatId: 'a', userId: '11' });
    arrivals.receive('u2', { chatId: 'a', userId: '22' });
    arrivals.receive('u3', { chatId: 'b', userId: '11' });

    expect(arrivals.turn('u1')).toEqual({ afterDeferred: false });
    expect(arrivals.turn('u3')).toEqual({ afterDeferred: false });
    const second = arrivals.turn('u2');
    expect(second.afterDeferred).toBe(false);
    expect(await resolved(second.wait)).toBe(false);

    arrivals.settle('u3');
    expect(await resolved(second.wait)).toBe(false);
    arrivals.settle('u1');
    expect(await resolved(second.wait)).toBe(true);
    expect(left).toEqual([
      { key: 'u3', chatId: 'b', reason: 'settled' },
      { key: 'u1', chatId: 'a', reason: 'settled' },
    ]);
  });

  it('相册的几条合成一个，排在第一条的位置上；几条都处理完才离开', async () => {
    const { arrivals, left } = setup();
    arrivals.receive('album', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    arrivals.receive('text', { chatId: 'a', userId: '22' });
    // 相册的第二条晚一批才收到：位置照第一条的
    arrivals.receive('album', { chatId: 'a', userId: '11', deferred: true }, 'p2');

    const text = arrivals.turn('text');
    expect(text.afterDeferred).toBe(true);
    expect(arrivals.turn('album')).toEqual({ afterDeferred: false });

    arrivals.settle('album', 'p1');
    expect(await resolved(text.wait)).toBe(false);
    expect(left).toEqual([]);
    arrivals.settle('album', 'p2');
    expect(await resolved(text.wait)).toBe(true);
    expect(left).toEqual([{ key: 'album', chatId: 'a', reason: 'settled' }]);
  });

  it('相册排在比它先到、还没处理完的后面（前面的不是攒着的：不用在后台等）', async () => {
    const { arrivals } = setup();
    arrivals.receive('photo', { chatId: 'a', userId: '11' });
    arrivals.receive('album', { chatId: 'a', userId: '11', deferred: true }, 'p1');

    const album = arrivals.turn('album');
    expect(album.afterDeferred).toBe(false);
    expect(await resolved(album.wait)).toBe(false);
    arrivals.settle('photo');
    expect(await resolved(album.wait)).toBe(true);
  });

  it('不在账里的（已经离开、没登记过）：前面没有要等的', () => {
    const { arrivals } = setup();
    arrivals.receive('u1', { chatId: 'a' });
    expect(arrivals.turn('unknown')).toEqual({ afterDeferred: false });
    arrivals.settle('u1');
    arrivals.settle('u1');
    expect(arrivals.turn('u1')).toEqual({ afterDeferred: false });
  });
});

describe('上限', () => {
  it('攒着的相册一直没处理完：后面的等到从相册收到算起的上限，记一次超时（等了多久），账里去掉', async () => {
    const { time, arrivals, timeouts, left } = setup();
    arrivals.receive('album', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    time.advance(5_000);
    arrivals.receive('u1', { chatId: 'a', userId: '22' });
    arrivals.receive('u2', { chatId: 'a', userId: '22' });
    const first = arrivals.turn('u1');
    const second = arrivals.turn('u2');
    expect(first.afterDeferred).toBe(true);

    time.advance(limitMs - 5_000 - 1);
    expect(await resolved(first.wait)).toBe(false);
    time.advance(1);
    expect(await resolved(first.wait)).toBe(true);
    // 第二条照样排在第一条后面
    expect(await resolved(second.wait)).toBe(false);
    expect(timeouts).toEqual([{ chatId: 'a', waitedMs: limitMs - 5_000 }]);
    expect(left).toEqual([{ key: 'album', chatId: 'a', reason: 'expired' }]);

    // 相册晚到了：照常处理，不再影响谁
    arrivals.settle('album', 'p1');
    arrivals.settle('u1');
    expect(await resolved(second.wait)).toBe(true);
    arrivals.settle('u2');
    expect(arrivals.size).toBe(0);
    expect(time.timers).toBe(0);
  });

  it('只到了一部分、一直没处理的相册：没有谁在等时不记超时；到了上限账里不留下它', () => {
    const { time, arrivals, timeouts, left } = setup();
    arrivals.receive('album', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    time.advance(limitMs);
    expect(arrivals.size).toBe(0);
    expect(timeouts).toEqual([]);
    expect(left).toEqual([{ key: 'album', chatId: 'a', reason: 'expired' }]);
    expect(time.timers).toBe(0);
  });

  it('不是攒着的过了上限：照样排着、后面的等它处理完；只是不再算在路上', async () => {
    const { time, arrivals, timeouts } = setup();
    arrivals.receive('slow', { chatId: 'a', userId: '11' });
    arrivals.receive('next', { chatId: 'a', userId: '11' });
    const next = arrivals.turn('next');
    time.advance(limitMs + 1);
    expect(await resolved(next.wait)).toBe(false);
    expect(timeouts).toEqual([]);
    // 两条都过了上限
    expect(arrivals.heldFor('a', ['11'])).toBeUndefined();
    arrivals.settle('slow');
    expect(await resolved(next.wait)).toBe(true);
  });
});

describe('谁的消息还在路上（heldFor）', () => {
  it('只看给的这几个人、这个聊天里的新消息；给出最晚的那一条还要算多久', () => {
    const { time, arrivals } = setup();
    arrivals.receive('a1', { chatId: 'a', userId: '11' });
    time.advance(3_000);
    arrivals.receive('a2', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    arrivals.receive('b1', { chatId: 'a', userId: '22' });
    arrivals.receive('edit', { chatId: 'a' });
    arrivals.receive('other', { chatId: 'b', userId: '11' });
    time.advance(1_000);

    expect(arrivals.heldFor('a', ['11'])).toBe(limitMs - 1_000);
    expect(arrivals.heldFor('a', ['22'])).toBe(limitMs - 1_000);
    expect(arrivals.heldFor('a', ['33'])).toBeUndefined();
    expect(arrivals.heldFor('c', ['11'])).toBeUndefined();

    arrivals.settle('a2', 'p1');
    expect(arrivals.heldFor('a', ['11'])).toBe(limitMs - 4_000);
    arrivals.settle('a1');
    expect(arrivals.heldFor('a', ['11', '33'])).toBeUndefined();
  });

  it('过了上限的不算', () => {
    const { time, arrivals } = setup();
    arrivals.receive('a1', { chatId: 'a', userId: '11' });
    time.advance(limitMs - 1);
    expect(arrivals.heldFor('a', ['11'])).toBe(1);
    time.advance(1);
    expect(arrivals.heldFor('a', ['11'])).toBeUndefined();
  });
});

describe('谁的新消息还没确认（unconfirmedFor）', () => {
  /** 一次成功的拉取，带回这几条 */
  const pull = (arrivals: ReturnType<typeof setup>['arrivals'], ...brought: ArrivalInfo[]) => {
    arrivals.pullStarted();
    arrivals.pullSucceeded(brought);
  };

  it('收到以后到下一次拉取成功为止；只看给的这几个人、这个聊天里的新消息；换成新带回来的，通知原来那几个聊天', () => {
    const { time, arrivals } = setup();
    const confirmed: string[] = [];
    const stop = arrivals.onConfirm((chatId) => confirmed.push(chatId));
    expect(arrivals.unconfirmed).toBe(false);
    pull(arrivals, { chatId: 'a', userId: '11' }, { chatId: 'b', userId: '22' }, { chatId: 'c' });
    expect(arrivals.unconfirmed).toBe(true);
    // 轮询在处理这一批，还没有再拉：等不到，不算
    expect(arrivals.unconfirmedFor('a', ['11'])).toBeUndefined();

    time.advance(1_000);
    arrivals.pullStarted();
    expect(arrivals.unconfirmedFor('a', ['33', '11'])).toBe(limitMs - 1_000);
    expect(arrivals.unconfirmedFor('a', ['22'])).toBeUndefined();
    expect(arrivals.unconfirmedFor('b', ['11'])).toBeUndefined();
    // 编辑不算
    expect(arrivals.unconfirmedFor('c', ['11'])).toBeUndefined();

    expect(confirmed).toEqual([]);
    arrivals.pullSucceeded([{ chatId: 'a', userId: '22' }]);
    expect(confirmed).toEqual(['a', 'b']);
    arrivals.pullStarted();
    expect(arrivals.unconfirmedFor('a', ['11'])).toBeUndefined();
    expect(arrivals.unconfirmedFor('a', ['22'])).toBe(limitMs);
    stop();
    arrivals.pullSucceeded([]);
    expect(arrivals.unconfirmed).toBe(false);
    expect(confirmed).toEqual(['a', 'b']);
  });

  it('一直没有拉取成功：算到从收到算起的上限', () => {
    const { time, arrivals } = setup();
    pull(arrivals, { chatId: 'a', userId: '11' });
    // 失败了不报告，重试时又开始一次
    arrivals.pullStarted();
    time.advance(5_000);
    arrivals.pullStarted();
    expect(arrivals.unconfirmedFor('a', ['11'])).toBe(limitMs - 5_000);
    time.advance(limitMs - 5_000);
    expect(arrivals.unconfirmedFor('a', ['11'])).toBeUndefined();
  });

  it('清空：不再等，不通知；通知出错不影响别的', () => {
    const { arrivals } = setup();
    const confirmed: string[] = [];
    arrivals.onConfirm(() => {
      throw new Error('通知出错');
    });
    arrivals.onConfirm((chatId) => confirmed.push(chatId));
    pull(arrivals, { chatId: 'a', userId: '11' });
    pull(arrivals, { chatId: 'b', userId: '11' });
    expect(confirmed).toEqual(['a']);

    arrivals.pullStarted();
    arrivals.clear();
    expect(arrivals.unconfirmed).toBe(false);
    expect(confirmed).toEqual(['a']);
  });
});

describe('攒着的相册还能等多久来确认（collectingFor）', () => {
  it('从最早的那个收到算起；交出来的、不是攒着的不算；过了是 0', () => {
    const { time, arrivals } = setup();
    arrivals.receive('text', { chatId: 'a', userId: '11' });
    expect(arrivals.collectingFor()).toBeUndefined();
    arrivals.receive('first', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    time.advance(3_000);
    arrivals.receive('second', { chatId: 'b', userId: '22', deferred: true }, 'p1');
    arrivals.receive('first', { chatId: 'a', userId: '11', deferred: true }, 'p2');
    expect(arrivals.collectingFor()).toBe(albumLimitMs - 3_000);
    arrivals.begin('first');
    expect(arrivals.collectingFor()).toBe(albumLimitMs);
    time.advance(albumLimitMs + 1);
    expect(arrivals.collectingFor()).toBe(0);
    arrivals.begin('second');
    expect(arrivals.collectingFor()).toBeUndefined();
  });
});

describe('停止', () => {
  it('还没开始处理的攒着的不再等，排在后面的接着走；已经开始处理的照常等它处理完；都不通知', async () => {
    const { arrivals, left, timeouts } = setup();
    arrivals.receive('started', { chatId: 'a', userId: '11', deferred: true }, 'p1');
    arrivals.receive('afterStarted', { chatId: 'a', userId: '11' });
    arrivals.receive('pending', { chatId: 'b', userId: '11', deferred: true }, 'p1');
    arrivals.receive('afterPending', { chatId: 'b', userId: '11' });
    arrivals.begin('started');
    const afterStarted = arrivals.turn('afterStarted');
    const afterPending = arrivals.turn('afterPending');

    arrivals.stopWaiting();
    expect(await resolved(afterPending.wait)).toBe(true);
    expect(await resolved(afterStarted.wait)).toBe(false);
    arrivals.settle('started', 'p1');
    expect(await resolved(afterStarted.wait)).toBe(true);
    expect(left).toEqual([{ key: 'started', chatId: 'a', reason: 'settled' }]);
    expect(timeouts).toEqual([]);
  });

  it('清空：在等的都接着走，计时都取消，不通知', async () => {
    const { time, arrivals, left } = setup();
    arrivals.receive('album', { chatId: 'a', deferred: true }, 'p1');
    arrivals.receive('slow', { chatId: 'a', userId: '11' });
    arrivals.receive('next', { chatId: 'a', userId: '11' });
    arrivals.begin('album');
    const next = arrivals.turn('next');

    arrivals.clear();
    expect(await resolved(next.wait)).toBe(true);
    expect(arrivals.size).toBe(0);
    expect(time.timers).toBe(0);
    expect(left).toEqual([]);
  });
});

describe('离开时的通知', () => {
  it('处理完、攒着的过了上限时通知；取消以后不再通知；通知出错不影响别的', () => {
    const { time, arrivals, left } = setup();
    const unsubscribe = arrivals.onLeave(() => {
      throw new Error('通知出错');
    });
    arrivals.receive('u1', { chatId: 'a' });
    arrivals.receive('album', { chatId: 'b', deferred: true }, 'p1');
    arrivals.settle('u1');
    time.advance(limitMs);
    expect(left).toEqual([
      { key: 'u1', chatId: 'a', reason: 'settled' },
      { key: 'album', chatId: 'b', reason: 'expired' },
    ]);

    unsubscribe();
    const later: Departure[] = [];
    const stop = arrivals.onLeave((departure) => later.push(departure));
    stop();
    arrivals.receive('u2', { chatId: 'a' });
    arrivals.settle('u2');
    expect(later).toEqual([]);
    expect(left).toHaveLength(3);
  });
});
