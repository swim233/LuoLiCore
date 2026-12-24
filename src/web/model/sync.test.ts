import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow } from '../../server/types';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import {
  applyMessage,
  applyRow,
  bindApi,
  loadOlder,
  markRead,
  openConversation,
  watchRead,
} from './sync';
import { tick } from './test-kit';
import type { MsgRow } from './types';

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
