import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow, Hello } from '../../server/types';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import { applyHello } from './live-feed';
import {
  applyMessage,
  applyReset,
  applyResync,
  applyRow,
  applyToday,
  beginTodayRequest,
  bindApi,
  loadOlder,
  markRead,
  openConversation,
  refreshToday,
  watchRead,
} from './sync';
import { tick } from './test-kit';
import type { MsgRow, TodaySummary } from './types';

/* 会话那一行的已读和未读：正看着时来的新消息当场算读过，未读数不先冒出来再没 */

const row = (over: Partial<ConversationRow> = {}): ConversationRow => ({
  id: 'w',
  platform: 'web',
  kind: 'web',
  title: '聊天',
  createdAt: '2026-12-01T00:00:00.000Z',
  lastAt: '2026-12-01T00:00:00.000Z',
  last: { seq: 1, createdAt: '2026-12-01T00:00:00.000Z', role: 'user', text: '在吗' },
  messages: 1,
  segments: 1,
  unread: 0,
  readSeq: 1,
  memories: 0,
  ...over,
});
/** 她回完一句：服务推来的那一行 */
const replied = (seq = 2, unread = 1) =>
  row({
    last: { seq, createdAt: '2026-12-01T00:00:01.000Z', role: 'assistant', text: '在' },
    messages: seq,
    unread,
  });

describe('正看着的会话来了新消息', () => {
  let marked: Array<{ seq: number; ok(r: ConversationRow): void; fail(): void }>;
  let shown: number[];
  let offs: Array<() => void>;
  beforeEach(() => {
    marked = [];
    shown = [];
    db.reset();
    bindApi({
      markRead: (_id: string, seq: number) =>
        new Promise((ok, no) => marked.push({ seq, ok, fail: () => no(new Error('断了')) })),
    } as unknown as Api);
    applyRow(row());
    // 界面每次重画看到的未读数
    offs = [bus.on('conv:update', () => shown.push(db.conv('w')!.unread))];
  });
  afterEach(() => {
    offs.forEach((off) => off());
    vi.useRealTimers();
  });

  it('没有人看着：未读照常出来，不标已读', () => {
    offs.push(watchRead(() => false));
    applyRow(replied());
    expect(shown).toEqual([1]);
    expect(marked).toEqual([]);
  });

  it('正看着：一次都不出未读，已读位置当场推到最后一条、告诉服务', async () => {
    offs.push(watchRead((r) => r.id === 'w'));
    applyRow(replied());
    expect(db.conv('w')).toMatchObject({ unread: 0, readSeq: 2, messages: 2 });
    expect(marked.map((m) => m.seq)).toEqual([2]);
    // 时间线停稳以后再查一次：已经标过，不再发
    markRead('w', 2);
    expect(marked).toHaveLength(1);
    // 服务还没收到时推来的行（同一条，已读位置还是旧的）不收
    applyRow(replied());
    // 紧接着又回了一句，服务那边两条都还没读
    applyRow(replied(3, 2));
    expect(marked.map((m) => m.seq)).toEqual([2, 3]);
    marked[0]!.ok({ ...replied(), readSeq: 2, unread: 0 });
    marked[1]!.ok({ ...replied(3, 0), readSeq: 3 });
    await tick();
    expect(shown.every((n) => n === 0)).toBe(true);
    expect(db.conv('w')).toMatchObject({ unread: 0, readSeq: 3 });
  });

  it('标已读失败：未读还回来，不马上重发，隔 3 秒让时间线再查一次', async () => {
    vi.useFakeTimers();
    offs.push(watchRead(() => true));
    // 时间线每次重画都会再查一次要不要标
    const check = () => markRead('w', 2);
    offs.push(bus.on('conv:update', check), bus.on('conv:messages', check));
    applyRow(replied());
    marked[0]!.fail();
    await vi.advanceTimersByTimeAsync(2900);
    expect(db.conv('w')).toMatchObject({ unread: 1, readSeq: 1 });
    expect(marked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(marked).toHaveLength(2);
    marked[1]!.ok({ ...replied(2, 0), readSeq: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(db.conv('w')).toMatchObject({ unread: 0, readSeq: 2 });
  });

  it('本来就有没看的：不当场清，等看到底再标', () => {
    applyRow(replied());
    offs.push(watchRead(() => true));
    applyRow(replied(3, 2));
    expect(db.conv('w')!.unread).toBe(2);
    expect(marked).toEqual([]);
  });
});

/* 手上的消息是连着的一段：旧消息改了（编辑、移出上下文），服务推来整条，不能让它插到最前面，否则中间那段往上翻不到 */

const msg = (seq: number, text = `第 ${seq} 条`) =>
  ({
    id: `m${seq}`,
    seq,
    role: 'user',
    message: { id: `m${seq}`, role: 'user', parts: [{ type: 'text', text }], metadata: {} },
  }) as unknown as MsgRow;

describe('还没取到的旧消息有了改动', () => {
  /** 服务那边的全部消息 */
  let all: MsgRow[];
  /** 攒着的回应：调一下才回来，带的是发请求那一刻的内容 */
  let held: Array<{ ok(): void; fail(): void }> | null;
  beforeEach(() => {
    db.reset();
    all = Array.from({ length: 450 }, (_, i) => msg(i + 1));
    held = null;
    bindApi({
      conversation: async () => ({ conversation: row(), segments: [] }),
      messages: (_id: string, { before, limit }: { before?: number; limit: number }) => {
        const older = all.filter((m) => before === undefined || m.seq < before);
        const messages = older.slice(-limit);
        const page = { messages, hasMore: older.length > messages.length };
        if (!held) return Promise.resolve(page);
        return new Promise((ok, no) =>
          held!.push({ ok: () => ok(page), fail: () => no(new Error('断了')) }),
        );
      },
    } as unknown as Api);
    applyRow(row());
  });

  /** 服务改了一条，推过来 */
  const edit = (seq: number, text: string) => {
    all[seq - 1] = msg(seq, text);
    applyMessage({ conversationId: 'w', message: all[seq - 1]!, edited: true });
  };
  const release = async (how: 'ok' | 'fail' = 'ok') => {
    const waiting = held!;
    held = null;
    waiting.forEach((h) => h[how]());
    await tick();
  };
  /** 一直往上翻到头，手上的应当和服务的一样：一条不缺、次序对、是改过的样子 */
  const expectAllAfterPaging = async () => {
    while (db.msgInfo.get('w')!.hasMore) await loadOlder('w', true);
    expect(db.msgs('w')).toEqual(all);
  };

  it('会话开着：不放进来，翻到那里时取到改过的；手上的就地换，新消息接在最后', async () => {
    await openConversation('w');
    edit(10, '改过的');
    expect(db.msgs('w')[0]!.seq).toBe(251);
    edit(300, '手上的改了');
    all.push(msg(451));
    applyMessage({ conversationId: 'w', message: all[450]!, edited: false });
    expect(db.msgs('w')).toEqual(all.slice(250));
    await expectAllAfterPaging();
  });

  it('第一批在路上时来的改动', async () => {
    held = [];
    const opening = openConversation('w');
    edit(10, '改过的');
    edit(300, '手上的改了');
    await release();
    await opening;
    expect(db.msgs('w')).toEqual(all.slice(250));
    await expectAllAfterPaging();
  });

  it('往上翻的那一批在路上时来的改动：那一批里的换成新的，更早的不放；取失败时记下的不留到重试', async () => {
    await openConversation('w');
    held = [];
    let older = loadOlder('w');
    edit(100, '第一次改');
    await release('fail');
    await older;
    edit(100, '第二次改');
    held = [];
    older = loadOlder('w', true);
    edit(60, '这一批里的另一条');
    edit(10, '更早的也改了');
    await release();
    await older;
    expect(db.msgs('w')).toEqual(all.slice(50));
    await expectAllAfterPaging();
  });
});

/* 断线重连：每次连上先收到 hello，会话列表另外取，取到以后才补取；中间实时事件已经在到了 */

const today = { date: '2026-12-01', timeZone: 'UTC', callsBeforeToday: 0 } as TodaySummary;

describe('重连后补取：缺多少按断开那一刻手上最后一条算', () => {
  let all: MsgRow[];
  /** 攒着的回应：调一下才回来，带的是发请求那一刻的内容 */
  let held: Array<() => void> | null;
  let failing: boolean;
  const listRow = () =>
    row({
      last: { seq: all.length, createdAt: '2026-12-01T00:00:00.000Z', role: 'user', text: '在吗' },
      messages: all.length,
      readSeq: all.length,
    });
  /** 连上：收到 hello */
  const hello = () =>
    applyHello({
      startedAt: '2026-12-01T00:00:00.000Z',
      uptimeSeconds: 10,
      telegram: { enabled: false, connected: false },
      assistant: { name: '洛璃', wakeWords: [] },
      web: { author: '小明' },
      live: { seq: 0, replies: [] },
    } as Hello);
  /** 会话列表取回来了 */
  const listed = async () => {
    applyResync([listRow()], today);
    await tick();
  };
  /** 断开期间服务那边来了这么多 */
  const grow = (to: number) => {
    while (all.length < to) all.push(msg(all.length + 1));
  };
  /** 实时推来一条 */
  const push = () => {
    grow(all.length + 1);
    applyMessage({ conversationId: 'w', message: all.at(-1)!, edited: false });
  };

  beforeEach(async () => {
    db.reset();
    all = [];
    grow(450);
    held = null;
    failing = false;
    bindApi({
      conversation: async () => ({ conversation: listRow(), segments: [] }),
      messages: (_id: string, { limit }: { limit: number }) => {
        if (failing) return Promise.reject(new Error('断了'));
        const page = { messages: all.slice(-limit), hasMore: all.length > limit };
        if (!held) return Promise.resolve(page);
        return new Promise((ok) => held!.push(() => ok(page)));
      },
      statsHistory: () => new Promise(() => {}),
    } as unknown as Api);
    applyRow(listRow());
    await openConversation('w'); // 手上是 251-450
  });

  it('补取前先到一条实时消息：中间不缺', async () => {
    hello();
    grow(900);
    push();
    await listed();
    expect(db.msgs('w')).toEqual(all.slice(250));
  });

  it('补取失败、又断了再连上：仍按最早没补上的那一次算', async () => {
    hello();
    grow(700);
    push();
    failing = true;
    await listed();
    grow(900);
    hello();
    push();
    failing = false;
    await listed();
    expect(db.msgs('w')).toEqual(all.slice(250));
  });

  it('补取还在路上时又断了再连上：先到的成功不算补上了后一次缺的', async () => {
    hello();
    grow(700);
    push();
    held = [];
    await listed();
    const first = held;
    grow(1100); // 后一次缺的比 200 条多：按取回来以后的最后一条算就够不着了
    hello();
    push();
    held = null;
    first!.forEach((ok) => ok());
    await tick();
    await listed();
    expect(db.msgs('w')).toEqual(all.slice(250));
  });

  it('缺得超过 1000 条：整个丢掉重取', async () => {
    hello();
    grow(1600);
    push();
    await listed();
    expect(db.msgInfo.has('w')).toBe(false);
  });
});

it('重连后只是最后一条的预览、事件标题、头像变了，会话那一行也换上', () => {
  db.reset();
  const last = { seq: 1, createdAt: '2026-12-01T00:00:00.000Z', role: 'user' as const, text: '旧' };
  applyRow(row({ last }));
  applyResync([row({ last: { ...last, text: '改过的' } })], today);
  expect(db.conv('w')!.last!.text).toBe('改过的');
  applyResync([row({ last: { ...last, text: '改过的', title: '事件的标题' } })], today);
  expect(db.conv('w')!.last!.title).toBe('事件的标题');
  applyResync(
    [row({ last: { ...last, text: '改过的', title: '事件的标题' }, avatar: '/a.png' })],
    today,
  );
  expect(db.conv('w')!.avatar).toBe('/a.png');
});

/* 「今天」没有序号可比：发请求以后推来过的，接口那份不要，不然数往回退 */
describe('接口取到的「今天」和推来的', () => {
  const today = (replies: number, date = '2026-12-22') =>
    ({ date, timeZone: 'UTC', callsBeforeToday: 0, replies }) as TodaySummary;
  let answer: (t: TodaySummary) => void;
  beforeEach(() => {
    db.reset();
    bindApi({
      today: () => new Promise<TodaySummary>((ok) => (answer = ok)),
      statsHistory: () => Promise.reject(new Error('这里不看历史')),
    } as unknown as Api);
  });

  it('第一次连上、断线重连：发请求以后推来过，用推来的；没推来过，用接口的', () => {
    const first = beginTodayRequest();
    applyToday(today(4));
    applyReset([], first(today(3)));
    expect(db.today!.replies).toBe(4);

    const again = beginTodayRequest();
    applyToday(today(6, '2026-12-23'));
    applyResync([], again(today(5)));
    expect(db.today).toMatchObject({ replies: 6, date: '2026-12-23' });

    const quiet = beginTodayRequest();
    applyResync([], quiet(today(7, '2026-12-23')));
    expect(db.today!.replies).toBe(7);
  });

  it('没取成、隔一会儿又取：两次之间推来的不挡后一次的', () => {
    beginTodayRequest();
    applyToday(today(4));
    const retry = beginTodayRequest();
    applyReset([], retry(today(5)));
    expect(db.today!.replies).toBe(5);
  });

  it('过了 0 点重新取的同样：路上推来过就不要', async () => {
    applyToday(today(3));
    let done = refreshToday();
    applyToday(today(1, '2026-12-23'));
    answer(today(0, '2026-12-23'));
    await done;
    expect(db.today!.replies).toBe(1);

    done = refreshToday();
    answer(today(2, '2026-12-23'));
    await done;
    expect(db.today!.replies).toBe(2);
  });

  it('两个请求同时在路上：后发的那份不被先发的盖掉', async () => {
    const resync = beginTodayRequest();
    applyToday(today(3));
    const done = refreshToday();
    answer(today(0, '2026-12-23'));
    await done;
    applyResync([], resync(today(2)));
    expect(db.today).toMatchObject({ replies: 0, date: '2026-12-23' });
  });
});
