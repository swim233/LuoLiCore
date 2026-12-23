import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow } from '../../server/types';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import { applyRow, bindApi, markRead, watchRead } from './sync';
import { tick } from './test-kit';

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
