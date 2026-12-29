import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow } from '../../server/types';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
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
  beforeEach(() => {
    db.reset();
    all = Array.from({ length: 450 }, (_, i) => msg(i + 1));
    bindApi({
      conversation: async () => ({ conversation: row(), segments: [] }),
      messages: (_id: string, { before, limit }: { before?: number; limit: number }) => {
        const older = all.filter((m) => before === undefined || m.seq < before);
        const messages = older.slice(-limit);
        return Promise.resolve({ messages, hasMore: older.length > messages.length });
      },
    } as unknown as Api);
    applyRow(row());
  });

  /** 服务改了一条，推过来 */
  const edit = (seq: number, text: string) => {
    all[seq - 1] = msg(seq, text);
    applyMessage({ conversationId: 'w', message: all[seq - 1]!, edited: true });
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

  it('断开期间来了几条：重新连上以后补上', async () => {
    await openConversation('w');
    all.push(msg(451), msg(452));
    const last = {
      seq: 452,
      createdAt: '2026-12-01T00:00:00.000Z',
      role: 'user' as const,
      text: '新',
    };
    applyResync([row({ last })], {} as TodaySummary);
    await tick();
    expect(db.msgs('w')).toEqual(all.slice(250));
  });
});

const today = { date: '2026-12-01', timeZone: 'UTC', callsBeforeToday: 0 } as TodaySummary;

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

/* 「今天」没有序号可比，按先后算：发请求以前推来的，不挡接口那份 */
describe('接口取到的「今天」和推来的', () => {
  const today = (replies: number, date = '2026-12-22') =>
    ({ date, timeZone: 'UTC', callsBeforeToday: 0, replies }) as TodaySummary;
  beforeEach(() => {
    db.reset();
    bindApi({
      today: () => Promise.resolve(today(1, '2026-12-23')),
      statsHistory: () => Promise.reject(new Error('这里不看历史')),
    } as unknown as Api);
  });

  it('第一次连上、断线重连：没推来过，用接口的', () => {
    const first = beginTodayRequest();
    applyReset([], first(today(3)));
    expect(db.today!.replies).toBe(3);

    applyToday(today(4));
    const again = beginTodayRequest();
    applyResync([], again(today(7, '2026-12-23')));
    expect(db.today!.replies).toBe(7);
  });

  it('过了 0 点重新取：换成新的一天', async () => {
    applyToday(today(3));
    await refreshToday();
    expect(db.today).toMatchObject({ replies: 1, date: '2026-12-23' });
  });
});
