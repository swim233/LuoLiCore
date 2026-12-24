import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoriesResponse, Memory, MemoryBackup, MemoryMergeResult } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { bus } from './bus';
import { db } from './db';
import { link } from './link';
import {
  addMemory,
  applyMemoryEvent,
  applyMergeEnd,
  applyMergeStart,
  clearMemories,
  SHARED_KEY,
  deleteMemory,
  failureText,
  listKey,
  memory,
  memorySharingChanged,
  mergeMemories,
  opKey,
  resetMemory,
  resyncMemories,
  restoreMemory,
  retryMemories,
  setAddDraft,
  setEditDraft,
  startEdit,
  stopEdit,
  undoMemories,
  updateMemory,
  watchMemories,
} from './memory';
import { DEFAULT_LIMITS, editorOf } from './memory-rules';
import { bindApi } from './sync';
import { tick } from './test-kit';
import type { Conversation } from './types';

/* 记忆的数据层：条数、打开时取、事件让开着的重新取、关着的标过期、各个操作等接口回来再改列表、出错换成面板的字、草稿的去留。
   接口换成假的，每次调用由测试里的 deferred 控制什么时候回、回什么 */

const mem = (ref: string, content: string, more: Partial<Memory> = {}): Memory => ({
  ref,
  content,
  createdAt: '2026-11-20T06:00:00.000Z',
  updatedAt: '2026-11-20T06:00:00.000Z',
  createdBy: 'assistant',
  updatedBy: 'assistant',
  ...more,
});
/** 往事：编号、内容、是谁写的都和平时的记忆一样，多一个 digest 标记 */
const past = (content: string, more: Partial<Memory> = {}): Memory =>
  mem('d1', content, { createdBy: 'merge', updatedBy: 'merge', digest: true, ...more });
const backup = (id: number, kind: 'delete' | 'update', m: Memory): MemoryBackup => ({
  id,
  kind,
  changedAt: '2026-12-03T06:00:00.000Z',
  changedBy: 'assistant',
  memory: m,
});
const listOf = (
  memories: Memory[],
  backups: MemoryBackup[] = [],
  digest?: Memory,
): MemoriesResponse => ({
  memories,
  ...(digest ? { digest } : {}),
  backups,
  limits: { perConversation: 3, maxChars: 20, digestMaxChars: 100, backupDays: 30 },
});

interface Call {
  name: string;
  args: unknown[];
  ok(v: unknown): void;
  fail(e: unknown): void;
}
let calls: Call[] = [];
const ask =
  (name: string) =>
  (...args: unknown[]) =>
    new Promise<never>((ok, fail) => calls.push({ name, args, ok: ok as Call['ok'], fail }));
const api = {
  memories: ask('memories'),
  addMemory: ask('add'),
  updateMemory: ask('update'),
  deleteMemory: ask('delete'),
  clearMemories: ask('clear'),
  undoMemories: ask('undo'),
  restoreMemory: ask('restore'),
  mergeMemories: ask('merge'),
} as unknown as Api;
/** 取走最早一个还没回的某种调用 */
const take = (name: string) => {
  const i = calls.findIndex((c) => c.name === name);
  expect(i, `没有 ${name} 的调用`).toBeGreaterThanOrEqual(0);
  return calls.splice(i, 1)[0]!;
};

const conv = (id: string, memories = 0): Conversation => ({
  id,
  platform: 'telegram',
  kind: 'group',
  title: id,
  createdAt: '2026-11-01T00:00:00.000Z',
  lastAt: '2026-11-01T00:00:00.000Z',
  messages: 0,
  segments: 1,
  unread: 0,
  readSeq: 0,
  memories,
});
const list = (id = 'c1') => memory.get().lists[id]!;

beforeEach(() => {
  calls = [];
  bindApi(api);
  link.set({ phase: 'ready' });
  db.reset();
  db.setConversations([conv('c1', 2), conv('c2')]);
  resetMemory();
});

/** 打开弹出框、把列表取回来 */
async function open(memories: Memory[], backups: MemoryBackup[] = [], digest?: Memory, id = 'c1') {
  const off = watchMemories(id);
  take('memories').ok(listOf(memories, backups, digest));
  await tick();
  return off;
}

describe('条数', () => {
  it('memory 事件只改这个会话行里的条数，关着时不取列表', () => {
    applyMemoryEvent('c1', 5);
    expect(db.conv('c1')!.memories).toBe(5);
    expect(db.conv('c2')!.memories).toBe(0);
    expect(calls).toEqual([]);
  });

  it('没有这个会话的事件不出错', () => {
    expect(() => applyMemoryEvent('nope', 3)).not.toThrow();
  });
});

describe('取列表', () => {
  it('打开时取一次：取回来以前是加载中，取回来是现成的，限额用接口给的', async () => {
    watchMemories('c1');
    expect(list().load).toBe('loading');
    take('memories').ok(listOf([mem('a1', '甲')], [backup(1, 'delete', mem('b2', '乙'))]));
    await tick();
    expect(list().load).toBe('ready');
    expect(list().memories.map((m) => m.ref)).toEqual(['a1']);
    expect(list().backups.map((b) => b.id)).toEqual([1]);
    expect(list().limits).toEqual({
      perConversation: 3,
      maxChars: 20,
      digestMaxChars: 100,
      backupDays: 30,
    });
  });

  it('没取到：读取失败带原因，「重试」再取', async () => {
    watchMemories('c1');
    take('memories').fail(new ApiError('与核心服务的连接中断', 0));
    await tick();
    expect(list()).toMatchObject({ load: 'error', error: '与核心服务的连接中断' });
    retryMemories('c1');
    expect(list().load).toBe('loading');
    take('memories').ok(listOf([]));
    await tick();
    expect(list().load).toBe('ready');
  });

  it('开着的时候来了 memory 事件：重新取；取的时候又来了，等这一次取完再取一次', async () => {
    await open([mem('a1', '甲')]);
    applyMemoryEvent('c1', 2);
    applyMemoryEvent('c1', 3);
    const first = take('memories');
    expect(calls.filter((c) => c.name === 'memories')).toHaveLength(0);
    first.ok(listOf([mem('a1', '甲'), mem('a2', '乙')]));
    await tick();
    take('memories').ok(listOf([mem('a1', '甲'), mem('a2', '乙'), mem('a3', '丙')]));
    await tick();
    expect(list().memories).toHaveLength(3);
    expect(db.conv('c1')!.memories).toBe(3);
  });

  it('关着时来的事件只标过期：下次打开不显示旧内容，取回来才显示', async () => {
    const off = await open([mem('a1', '甲')]);
    off();
    applyMemoryEvent('c1', 2);
    expect(calls).toEqual([]);
    expect(list().stale).toBe(true);
    watchMemories('c1');
    expect(list().load).toBe('loading');
    take('memories').ok(listOf([mem('a1', '甲'), mem('a2', '乙')]));
    await tick();
    expect(list()).toMatchObject({ load: 'ready', stale: false });
    expect(list().memories).toHaveLength(2);
  });

  it('没过期的再打开：旧内容先显示着，悄悄再取一次', async () => {
    const off = await open([mem('a1', '甲')]);
    off();
    watchMemories('c1');
    expect(list().load).toBe('ready');
    expect(calls.map((c) => c.name)).toEqual(['memories']);
  });

  it('重连以后：开着的重新取，关着的标过期', async () => {
    await open([mem('a1', '甲')]);
    const off2 = await open([mem('b1', '乙')], [], undefined, 'c2');
    off2();
    resyncMemories();
    expect(calls.map((c) => c.name)).toEqual(['memories']);
    expect(list('c2').stale).toBe(true);
    expect(list('c1').stale).toBe(false);
  });

  it('取回来时正在修改的那一条已经被洛璃删了：修改和它的草稿一起去掉，别的草稿留着', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '甲改');
    startEdit('c1', 'a2', '乙');
    setEditDraft('c1', 'a2', '乙改');
    startEdit('c1', 'a1', '甲');
    applyMemoryEvent('c1', 1);
    take('memories').ok(listOf([mem('a2', '乙')]));
    await tick();
    expect(memory.get().editing.c1).toBeUndefined();
    expect(memory.get().editDrafts.c1).toEqual({ a2: { text: '乙改', base: '乙' } });
  });
});

describe('新增', () => {
  it('等接口回来才改列表；成功后加在最后、草稿清掉、再悄悄对一次', async () => {
    await open([mem('a1', '甲')]);
    setAddDraft('c1', '丙');
    const p = addMemory('c1', ' 丙 ');
    expect(list().memories).toHaveLength(1);
    expect(memory.get().busy[opKey('c1', 'add')]).toBe(true);
    const call = take('add');
    expect(call.args).toEqual(['c1', ' 丙 ']);
    call.ok({ memory: mem('a3', '丙') });
    const res = await p;
    expect(res).toEqual({ ok: true, value: mem('a3', '丙') });
    expect(list().memories.map((m) => m.ref)).toEqual(['a1', 'a3']);
    expect(memory.get().addDrafts.c1).toBeUndefined();
    expect(memory.get().busy).toEqual({});
    expect(calls.map((c) => c.name)).toEqual(['memories']);
  });

  it('同一个操作进行时不重复发', async () => {
    await open([]);
    const p1 = addMemory('c1', '甲');
    const p2 = addMemory('c1', '乙');
    expect(await p2).toBeUndefined();
    take('add').ok({ memory: mem('a1', '甲') });
    await p1;
    expect(calls.filter((c) => c.name === 'add')).toHaveLength(0);
  });

  it('自己先查：空的、超过上限不送，原因记在输入框这一项上', async () => {
    await open([]);
    expect(await addMemory('c1', '  ')).toEqual({ ok: false, message: '记忆内容不能为空' });
    expect(await addMemory('c1', '字'.repeat(21))).toEqual({
      ok: false,
      message: '记忆内容超过 20 字',
    });
    expect(calls).toEqual([]);
    expect(memory.get().errors[opKey('c1', 'add')]).toBe('记忆内容超过 20 字');
    // 再打字原因就去掉
    setAddDraft('c1', '字');
    expect(memory.get().errors[opKey('c1', 'add')]).toBeUndefined();
  });

  it('核心服务没收：代号换成面板的字，草稿留着；重复的带编号；已满按新增的写法', async () => {
    await open([mem('a1', '甲')]);
    setAddDraft('c1', '甲');
    const p = addMemory('c1', '甲');
    take('add').fail(
      new ApiError('已有内容相同的记忆', 409, undefined, { code: 'duplicate', ref: 'a1' }),
    );
    expect(await p).toEqual({ ok: false, message: '已有内容相同的记忆 #a1' });
    expect(memory.get().addDrafts.c1).toBe('甲');
    const q = addMemory('c1', '乙');
    take('add').fail(new ApiError('满了', 409, undefined, { code: 'full' }));
    expect(await q).toEqual({ ok: false, message: '此会话的记忆已达上限（3 条）' });
  });

  it('连不上、核心服务出错：「未保存：核心服务未响应」', async () => {
    await open([]);
    const p = addMemory('c1', '甲');
    take('add').fail(new ApiError('与核心服务的连接中断', 0));
    expect(await p).toEqual({ ok: false, message: '未保存：核心服务未响应' });
    const q = addMemory('c1', '甲');
    take('add').fail(new ApiError('内部错误', 500));
    expect(await q).toEqual({ ok: false, message: '未保存：核心服务未响应' });
  });

  it('核心服务连接中断时不发，也不悄悄什么都不做：各个操作都按没响应报错，要写在行上的记在那一项上', async () => {
    await open([mem('a1', '甲')], [backup(5, 'delete', mem('b2', '乙'))]);
    link.set({ phase: 'down' });
    expect(await addMemory('c1', '乙')).toEqual({ ok: false, message: '未保存：核心服务未响应' });
    startEdit('c1', 'a1', '甲');
    expect(await updateMemory('c1', 'a1', '甲改')).toEqual({
      ok: false,
      message: '未保存：核心服务未响应',
    });
    expect(await deleteMemory('c1', 'a1')).toEqual({
      ok: false,
      message: '未删除：核心服务未响应',
    });
    expect(await restoreMemory('c1', 5)).toEqual({ ok: false, message: '未恢复：核心服务未响应' });
    expect(await clearMemories('c1')).toEqual({ ok: false, message: '未清空：核心服务未响应' });
    expect(await undoMemories('c1', 'tok')).toEqual({
      ok: false,
      message: '未撤销：核心服务未响应',
    });
    expect(calls).toEqual([]);
    // 有「行」的记在那一项上（删除、恢复写在行下面），清空、撤销没有行，不记
    const errors = memory.get().errors;
    expect(errors[opKey('c1', 'delete', 'a1')]).toBe('未删除：核心服务未响应');
    expect(errors[opKey('c1', 'restore', 5)]).toBe('未恢复：核心服务未响应');
    expect(errors[opKey('c1', 'clear')]).toBeUndefined();
    expect(errors[opKey('c1', 'undo', 'tok')]).toBeUndefined();
    // 没有发出去，列表原样
    expect(list().memories.map((m) => m.ref)).toEqual(['a1']);
  });
});

describe('修改', () => {
  it('成功后这一条换成新的，修改和草稿去掉；内容没变等于放弃，不发请求', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '甲改');
    const p = updateMemory('c1', 'a1', '甲改');
    const call = take('update');
    expect(call.args).toEqual(['c1', 'a1', '甲改']);
    call.ok({
      memory: mem('a1', '甲改', { updatedBy: 'panel', updatedAt: '2026-11-22T01:00:00.000Z' }),
    });
    await p;
    expect(list().memories.map((m) => m.content)).toEqual(['甲改', '乙']);
    expect(memory.get().editing.c1).toBeUndefined();
    expect(memory.get().editDrafts.c1).toEqual({});

    startEdit('c1', 'a2', '乙');
    expect(await updateMemory('c1', 'a2', ' 乙 ')).toEqual({ ok: true, value: null });
    expect(calls.filter((c) => c.name === 'update')).toHaveLength(0);
    expect(memory.get().editing.c1).toBeUndefined();
  });

  it('没收：红字留在这一条上，草稿和修改都留着', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '丙');
    const p = updateMemory('c1', 'a1', '丙');
    take('update').fail(new ApiError('没有这一条', 404, undefined, { code: 'missing' }));
    await p;
    expect(memory.get().errors[opKey('c1', 'update', 'a1')]).toBe('此记忆已不存在');
    expect(memory.get().editing.c1).toBe('a1');
    expect(memory.get().editDrafts.c1).toEqual({ a1: { text: '丙', base: '甲' } });
  });

  it('同时只改一条：点别的条的「修改」，上一条的草稿留着，再点回来接着用', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '甲改了一半');
    startEdit('c1', 'a2', '乙');
    expect(memory.get().editing.c1).toBe('a2');
    expect(memory.get().editDrafts.c1).toEqual({
      a1: { text: '甲改了一半', base: '甲' },
      a2: { text: '乙', base: '乙' },
    });
    startEdit('c1', 'a1', '甲');
    expect(memory.get().editDrafts.c1!.a1!.text).toBe('甲改了一半');
  });

  it('放弃：草稿丢掉；只是停下（失焦、换成别的条）草稿留着', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '改');
    stopEdit('c1', 'a1', false);
    expect(memory.get().editing.c1).toBeUndefined();
    expect(memory.get().editDrafts.c1).toEqual({ a1: { text: '改', base: '甲' } });
    stopEdit('c1', 'a1', true);
    expect(memory.get().editDrafts.c1).toEqual({});
  });
});

describe('删除、清空、撤销', () => {
  it('删除：成功后去掉这一条，给撤销的凭据；没成功留在列表里，原因记在这一条上', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    const p = deleteMemory('c1', 'a1');
    expect(list().memories).toHaveLength(2);
    expect(memory.get().busy[opKey('c1', 'delete', 'a1')]).toBe(true);
    take('delete').ok({ deleted: mem('a1', '甲'), undo: 'tok1' });
    expect(await p).toEqual({ ok: true, value: { undo: 'tok1' } });
    expect(list().memories.map((m) => m.ref)).toEqual(['a2']);

    const q = deleteMemory('c1', 'a2');
    take('delete').fail(new ApiError('内部错误', 503));
    expect(await q).toEqual({ ok: false, message: '未删除：核心服务未响应' });
    expect(list().memories.map((m) => m.ref)).toEqual(['a2']);
    expect(memory.get().errors[opKey('c1', 'delete', 'a2')]).toBe('未删除：核心服务未响应');
  });

  it('清空：成功后列表清空、修改和草稿一起去掉，给条数和撤销的凭据；一条都没有时没有凭据', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    const p = clearMemories('c1');
    take('clear').ok({ deleted: [mem('a1', '甲'), mem('a2', '乙')], undo: 'tok2' });
    expect(await p).toEqual({ ok: true, value: { count: 2, digest: false, undo: 'tok2' } });
    expect(list().memories).toEqual([]);
    expect(memory.get().editing.c1).toBeUndefined();
    const q = clearMemories('c1');
    take('clear').ok({ deleted: [] });
    expect(await q).toEqual({ ok: true, value: { count: 0, digest: false } });
  });

  it('撤销：放回来的几条按新增的先后并进列表；凭据失效、编号被占、已满各有说法，不记在行上', async () => {
    await open([mem('a2', '乙', { createdAt: '2026-11-21T06:00:00.000Z' })]);
    const p = undoMemories('c1', 'tok');
    take('undo').ok({ memories: [mem('a1', '甲')] });
    await p;
    expect(list().memories.map((m) => m.ref)).toEqual(['a1', 'a2']);

    const cases: Array<[string, string]> = [
      ['undo-expired', '已无法撤销'],
      ['ref-taken', '编号已被占用，无法撤销'],
      ['full', '撤销后将超过上限（3 条），请先删除几条'],
    ];
    for (const [code, text] of cases) {
      const q = undoMemories('c1', 'tok');
      take('undo').fail(new ApiError('x', 409, undefined, { code: code as 'full' }));
      expect(await q).toEqual({ ok: false, message: text });
    }
    expect(memory.get().errors).toEqual({});
  });
});

describe('恢复留底', () => {
  it('删除的留底：恢复后记忆放回、这一条留底消失；更新的留底：换回更新前的内容', async () => {
    const gone = mem('b2', '乙');
    const old = mem('a1', '甲旧');
    await open([mem('a1', '甲新')], [backup(5, 'delete', gone), backup(4, 'update', old)]);
    const p = restoreMemory('c1', 5);
    expect(list().backups).toHaveLength(2);
    take('restore').ok({ memory: gone });
    await p;
    expect(list().backups.map((b) => b.id)).toEqual([4]);
    expect(
      list()
        .memories.map((m) => m.ref)
        .sort(),
    ).toEqual(['a1', 'b2']);

    const q = restoreMemory('c1', 4);
    take('restore').ok({ memory: old });
    await q;
    expect(list().backups).toEqual([]);
    expect(list().memories.find((m) => m.ref === 'a1')!.content).toBe('甲旧');
  });

  it('没恢复成：这一条留底下面写原因，留底还在；已满、记忆不在了、编号被占、留底没了各有说法', async () => {
    await open([], [backup(5, 'delete', mem('b2', '乙'))]);
    const cases: Array<[string, string]> = [
      ['full', '此会话的记忆已达上限（3 条），请先删除几条'],
      ['memory-missing', '此记忆已被删除，无法恢复'],
      ['ref-taken', '编号已被占用，无法恢复'],
      ['backup-missing', '此改动已不存在'],
    ];
    for (const [code, text] of cases) {
      const p = restoreMemory('c1', 5);
      take('restore').fail(new ApiError('x', 409, undefined, { code: code as 'full' }));
      expect(await p).toEqual({ ok: false, message: text });
      expect(memory.get().errors[opKey('c1', 'restore', 5)]).toBe(text);
    }
    expect(list().backups).toHaveLength(1);
    const q = restoreMemory('c1', 5);
    take('restore').fail(new ApiError('与核心服务的连接中断', 0));
    expect((await q)!.ok).toBe(false);
    expect(memory.get().errors[opKey('c1', 'restore', 5)]).toBe('未恢复：核心服务未响应');
  });
});

describe('出错的字', () => {
  it('不认得的代号写接口给的一句；没有代号的 4xx 也是；不是接口的错当作没响应', () => {
    expect(
      failureText(
        'add',
        new ApiError('新来的原因', 409, undefined, { code: 'brand-new' as 'full' }),
        DEFAULT_LIMITS,
      ),
    ).toBe('新来的原因');
    expect(failureText('add', new ApiError('请求体过大', 413), DEFAULT_LIMITS)).toBe('请求体过大');
    expect(failureText('delete', new Error('boom'), DEFAULT_LIMITS)).toBe('未删除：核心服务未响应');
  });
});

describe('往事', () => {
  it('取列表：往事单独放，不混进普通的记忆；字数上限用接口给的；没有往事时是没有', async () => {
    await open([mem('a1', '甲')], [], past('十一月：聚会了两次'));
    expect(list().digest).toEqual(past('十一月：聚会了两次'));
    expect(list().memories.map((m) => m.ref)).toEqual(['a1']);
    expect(list().limits.digestMaxChars).toBe(100);
    applyMemoryEvent('c1', 1);
    take('memories').ok(listOf([mem('a1', '甲')]));
    await tick();
    expect(list().digest).toBeUndefined();
  });

  it('核心服务没给往事的字数上限（旧的）：按默认的 1500 字算', async () => {
    watchMemories('c1');
    take('memories').ok({
      memories: [],
      backups: [],
      limits: { perConversation: 3, maxChars: 20, backupDays: 30 },
    } as unknown as MemoriesResponse);
    await tick();
    expect(list().limits.digestMaxChars).toBe(1500);
  });

  it('取回来时正在修改的往事已经不在了（被删了）：修改和草稿一起去掉', async () => {
    await open([mem('a1', '甲')], [], past('旧'));
    startEdit('c1', 'd1', '旧');
    setEditDraft('c1', 'd1', '旧改');
    applyMemoryEvent('c1', 1);
    take('memories').ok(listOf([mem('a1', '甲')]));
    await tick();
    expect(memory.get().editing.c1).toBeUndefined();
    expect(memory.get().editDrafts.c1).toEqual({});
  });

  it('修改往事：上限是往事的（普通的 20 字，往事 100 字），不送出超过的；成功后换掉往事，不动普通的记忆', async () => {
    await open([mem('a1', '甲')], [], past('旧'));
    startEdit('c1', 'd1', '旧');
    expect(await updateMemory('c1', 'd1', '字'.repeat(101))).toEqual({
      ok: false,
      message: '记忆内容超过 100 字',
    });
    expect(calls).toEqual([]);
    const p = updateMemory('c1', 'd1', '字'.repeat(50));
    const call = take('update');
    expect(call.args).toEqual(['c1', 'd1', '字'.repeat(50)]);
    call.ok({ memory: past('字'.repeat(50), { updatedBy: 'panel' }) });
    await p;
    expect(list().digest).toMatchObject({ content: '字'.repeat(50), updatedBy: 'panel' });
    expect(list().memories.map((m) => m.content)).toEqual(['甲']);
    expect(memory.get().editing.c1).toBeUndefined();
  });

  it('修改往事：内容没变等于放弃，不发请求；核心服务说超过上限时写的也是往事的数', async () => {
    await open([], [], past('旧'));
    startEdit('c1', 'd1', '旧');
    expect(await updateMemory('c1', 'd1', ' 旧 ')).toEqual({ ok: true, value: null });
    expect(calls).toEqual([]);
    startEdit('c1', 'd1', '旧');
    const p = updateMemory('c1', 'd1', '新');
    take('update').fail(new ApiError('x', 400, undefined, { code: 'too-long', chars: 120 }));
    expect(await p).toEqual({ ok: false, message: '记忆内容超过 100 字' });
  });

  it('删除往事：成功后往事去掉、普通的记忆不动，给撤销的凭据', async () => {
    await open([mem('a1', '甲')], [], past('旧'));
    const p = deleteMemory('c1', 'd1');
    expect(list().digest).toBeDefined();
    take('delete').ok({ deleted: past('旧'), undo: 'tok9' });
    expect(await p).toEqual({ ok: true, value: { undo: 'tok9' } });
    expect(list().digest).toBeUndefined();
    expect(list().memories.map((m) => m.ref)).toEqual(['a1']);
  });

  it('清空连往事一起清：条数只数普通的，往事清了写在 digest 里；只有往事时条数是 0', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')], [], past('旧'));
    startEdit('c1', 'd1', '旧');
    const p = clearMemories('c1');
    take('clear').ok({
      deleted: [mem('a1', '甲'), mem('a2', '乙'), past('旧')],
      undo: 'tok3',
    });
    expect(await p).toEqual({ ok: true, value: { count: 2, digest: true, undo: 'tok3' } });
    expect(list().memories).toEqual([]);
    expect(list().digest).toBeUndefined();
    expect(memory.get().editing.c1).toBeUndefined();

    // 撤销以后只剩往事（落地以后悄悄对的那一次取回来）
    take('memories').ok(listOf([], [], past('旧')));
    await tick();
    const q = clearMemories('c1');
    take('clear').ok({ deleted: [past('旧')], undo: 'tok4' });
    expect(await q).toEqual({ ok: true, value: { count: 0, digest: true, undo: 'tok4' } });
  });

  it('撤销：放回来的往事放回 digest，普通的并进列表', async () => {
    await open([mem('a2', '乙', { createdAt: '2026-11-21T06:00:00.000Z' })]);
    const p = undoMemories('c1', 'tok');
    take('undo').ok({ memories: [mem('a1', '甲'), past('旧')] });
    await p;
    expect(list().memories.map((m) => m.ref)).toEqual(['a1', 'a2']);
    expect(list().digest).toEqual(past('旧'));
  });

  it('恢复往事的留底：删除的放回往事，更新的换回更新前的内容；留底消失，不动普通的记忆', async () => {
    const was = past('旧版', { updatedAt: '2026-12-01T20:00:00.000Z' });
    await open(
      [mem('a1', '甲')],
      [backup(7, 'update', was), backup(6, 'delete', past('删前'))],
      past('新版'),
    );
    const p = restoreMemory('c1', 7);
    take('restore').ok({ memory: was });
    await p;
    expect(list().digest).toEqual(was);
    expect(list().backups.map((b) => b.id)).toEqual([6]);
    expect(list().memories.map((m) => m.ref)).toEqual(['a1']);

    applyMemoryEvent('c1', 1);
    take('memories').ok(listOf([mem('a1', '甲')], [backup(6, 'delete', past('删前'))]));
    await tick();
    expect(list().digest).toBeUndefined();
    const q = restoreMemory('c1', 6);
    take('restore').ok({ memory: past('删前') });
    await q;
    expect(list().digest).toEqual(past('删前'));
  });
});

describe('合并往事', () => {
  /** 记下发出来的 memory:merged（本页点的那一次做完了）；每个用例结束时取消 */
  let merged: Array<{ convId: string; result: MemoryMergeResult }> = [];
  let off = () => {};
  beforeEach(() => {
    merged = [];
    off = bus.on('memory:merged', (ev) => merged.push(ev));
  });
  afterEach(() => off());

  const started = (convId: string, by: 'panel' | 'schedule' = 'panel') =>
    applyMergeStart({ conversationId: convId, by });
  const ended = (convId: string, result: MemoryMergeResult, by: 'panel' | 'schedule' = 'panel') =>
    applyMergeEnd({ conversationId: convId, by, ...result });
  const isMerging = (id: string) => !!memory.get().merging[id];

  it('点了发请求（期间 busy，按会话记）；回了「已开始」以后这个会话在合并、是本页点的；不自己取列表，也还没有结果', async () => {
    await open([mem('a1', '甲')]);
    const p = mergeMemories('c1');
    expect(memory.get().busy[opKey('c1', 'merge')]).toBe(true);
    expect(memory.get().busy[opKey('c2', 'merge')]).toBeUndefined();
    const call = take('merge');
    expect(call.args).toEqual(['c1']);
    call.ok({ result: 'started' });
    expect(await p).toEqual({ ok: true, value: { result: 'started' } });
    expect(memory.get().busy).toEqual({});
    expect(isMerging('c1')).toBe(true);
    expect(isMerging('c2')).toBe(false);
    expect(memory.get().mine).toEqual({ c1: true });
    expect(merged).toEqual([]);
    // 列表靠 memory 事件刷新，不自己再取
    expect(calls).toEqual([]);
  });

  it('请求在路上时不重复发', async () => {
    await open([]);
    const p = mergeMemories('c1');
    expect(await mergeMemories('c1')).toBeUndefined();
    take('merge').ok({ result: 'started' });
    await p;
    expect(calls).toEqual([]);
  });

  it('merge_end 到了：按钮恢复，本页点的那一次发结果（合并了、不用合并、失败），之后又能点', async () => {
    await open([]);
    const results: MemoryMergeResult[] = [
      { result: 'merged', digest: true, updated: 2, deleted: 5 },
      { result: 'nothing', reason: 'declined' },
      { result: 'failed', reason: 'conflict' },
    ];
    for (const result of results) {
      const p = mergeMemories('c1');
      take('merge').ok({ result: 'started' });
      await p;
      started('c1');
      expect(isMerging('c1')).toBe(true);
      ended('c1', result);
      expect(isMerging('c1')).toBe(false);
      expect(memory.get().mine).toEqual({});
    }
    expect(merged).toEqual(results.map((result) => ({ convId: 'c1', result })));
  });

  it('换会话、关掉记忆页再回来：没有开着列表也一样，结果到了照样发', async () => {
    const p = mergeMemories('c1');
    take('merge').ok({ result: 'started' });
    await p;
    started('c1');
    // 这时没有人开着 c1 的记忆列表（没取过）
    ended('c1', { result: 'merged', digest: false, updated: 1, deleted: 0 });
    expect(merged).toEqual([
      { convId: 'c1', result: { result: 'merged', digest: false, updated: 1, deleted: 0 } },
    ]);
    expect(calls).toEqual([]);
  });

  it('定时的合并：按钮跟着变，做完不发结果', () => {
    started('c1', 'schedule');
    expect(isMerging('c1')).toBe(true);
    expect(isMerging('c2')).toBe(false);
    ended('c1', { result: 'merged', digest: true, updated: 0, deleted: 3 }, 'schedule');
    expect(isMerging('c1')).toBe(false);
    expect(merged).toEqual([]);
  });

  it('别处点的合并往事做完：本页没点过，不发结果', () => {
    started('c1');
    expect(isMerging('c1')).toBe(true);
    ended('c1', { result: 'nothing', reason: 'unchanged' });
    expect(isMerging('c1')).toBe(false);
    expect(merged).toEqual([]);
  });

  it('接口回 409（定时的、别处点的在合并）：照服务说的记为在合并，写「正在合并往事，请稍后」，不是本页点的', async () => {
    await open([]);
    const p = mergeMemories('c1');
    take('merge').fail(new ApiError('正在合并往事，请稍后', 409, undefined, { code: 'merging' }));
    expect(await p).toEqual({ ok: false, message: '正在合并往事，请稍后' });
    expect(isMerging('c1')).toBe(true);
    expect(memory.get().mine).toEqual({});
    expect(memory.get().busy).toEqual({});
    ended('c1', { result: 'nothing', reason: 'unchanged' }, 'schedule');
    expect(isMerging('c1')).toBe(false);
    expect(merged).toEqual([]);
  });

  it('请求没发出去、没回来（连不上、5xx）：写「未合并往事：核心服务未响应」，不在合并，不记哪一行', async () => {
    await open([]);
    const cases: Array<[ApiError, string]> = [
      [new ApiError('与核心服务的连接中断', 0), '未合并往事：核心服务未响应'],
      [new ApiError('内部错误', 500), '未合并往事：核心服务未响应'],
    ];
    for (const [err, text] of cases) {
      const p = mergeMemories('c1');
      take('merge').fail(err);
      expect(await p).toEqual({ ok: false, message: text });
      expect(memory.get().busy).toEqual({});
      expect(isMerging('c1')).toBe(false);
      expect(memory.get().mine).toEqual({});
    }
    expect(memory.get().errors).toEqual({});
  });

  it('核心服务连接中断时不发，报没响应', async () => {
    await open([]);
    link.set({ phase: 'down' });
    expect(await mergeMemories('c1')).toEqual({ ok: false, message: '未合并往事：核心服务未响应' });
    expect(calls).toEqual([]);
    expect(memory.get().busy).toEqual({});
    expect(isMerging('c1')).toBe(false);
  });

  it('合并秒完（没有够格的记忆）时事件比回应先到：回应到了补发结果，不留在合并里', async () => {
    await open([]);
    const p = mergeMemories('c1');
    const call = take('merge');
    started('c1');
    ended('c1', { result: 'nothing', reason: 'no-candidates' });
    // 回应还没到：不是本页的结果，先不发
    expect(merged).toEqual([]);
    call.ok({ result: 'started' });
    await p;
    expect(merged).toEqual([
      { convId: 'c1', result: { result: 'nothing', reason: 'no-candidates' } },
    ]);
    expect(isMerging('c1')).toBe(false);
    expect(memory.get().mine).toEqual({});
  });

  it('回应先到、事件后到（含秒完的）也是同一个结果', async () => {
    await open([]);
    const p = mergeMemories('c1');
    take('merge').ok({ result: 'started' });
    await p;
    started('c1');
    ended('c1', { result: 'nothing', reason: 'no-candidates' });
    expect(merged).toEqual([
      { convId: 'c1', result: { result: 'nothing', reason: 'no-candidates' } },
    ]);
    expect(isMerging('c1')).toBe(false);
  });

  it('merge_start 比回应先到（合并还在跑）：先到的那条已经进了合并中，回应到了不弄乱，结束时照样发结果', async () => {
    await open([]);
    const p = mergeMemories('c1');
    const call = take('merge');
    started('c1');
    expect(isMerging('c1')).toBe(true);
    call.ok({ result: 'started' });
    await p;
    expect(isMerging('c1')).toBe(true);
    expect(memory.get().mine).toEqual({ c1: true });
    expect(memory.get().busy).toEqual({});
    expect(merged).toEqual([]);
    ended('c1', { result: 'merged', digest: true, updated: 1, deleted: 0 });
    expect(isMerging('c1')).toBe(false);
    expect(merged).toHaveLength(1);
  });

  it('核心服务退出时进行中的合并被中止（merge_end 失败、aborted）：本页点的那次照失败发结果，按钮恢复', async () => {
    const p = mergeMemories('c1');
    take('merge').ok({ result: 'started' });
    await p;
    started('c1');
    ended('c1', { result: 'failed', reason: 'aborted' });
    expect(isMerging('c1')).toBe(false);
    expect(merged).toEqual([{ convId: 'c1', result: { result: 'failed', reason: 'aborted' } }]);
  });

  it('请求在路上时碰上别人的合并做完：不当成这一次的结果', async () => {
    await open([]);
    const p = mergeMemories('c1');
    const call = take('merge');
    // 别处的合并在这一次的请求发出以后才结束，这一次的开始还没到
    ended('c1', { result: 'nothing', reason: 'unchanged' });
    call.ok({ result: 'started' });
    await p;
    expect(merged).toEqual([]);
    expect(isMerging('c1')).toBe(true);
    started('c1');
    ended('c1', { result: 'merged', digest: true, updated: 1, deleted: 1 });
    expect(merged).toHaveLength(1);
    expect(isMerging('c1')).toBe(false);
  });

  it('本页点的合并还没完，定时的合并开始了：之前「是我点的」不再作数', async () => {
    const p = mergeMemories('c1');
    take('merge').ok({ result: 'started' });
    await p;
    expect(memory.get().mine).toEqual({ c1: true });
    started('c1', 'schedule');
    expect(memory.get().mine).toEqual({});
    ended('c1', { result: 'nothing', reason: 'unchanged' }, 'schedule');
    expect(merged).toEqual([]);
  });

  it('合并着的时候这个会话的列表照常能改：别的操作不受影响', async () => {
    await open([mem('a1', '甲')]);
    const p = mergeMemories('c1');
    take('merge').ok({ result: 'started' });
    await p;
    const q = deleteMemory('c1', 'a1');
    take('delete').ok({ deleted: mem('a1', '甲'), undo: 'tok' });
    await q;
    expect(list().memories).toEqual([]);
    expect(isMerging('c1')).toBe(true);
  });

  describe('列出记忆时带的「正在合并」', () => {
    const merging = (res: MemoriesResponse): MemoriesResponse => ({ ...res, merging: true });

    it('刷新页面以后打开：列表带着「正在合并」就是在合并（定时的、别处点的也一样）；不是本页点的，结束时不发结果', async () => {
      const off = watchMemories('c1');
      take('memories').ok(merging(listOf([mem('a1', '甲')])));
      await tick();
      expect(isMerging('c1')).toBe(true);
      expect(memory.get().mine).toEqual({});
      ended('c1', { result: 'merged', digest: true, updated: 1, deleted: 0 });
      expect(isMerging('c1')).toBe(false);
      expect(merged).toEqual([]);
      off();
    });

    it('再取到的列表没带了：合并做完了，按钮恢复（比如断线期间错过了结束）', async () => {
      started('c1', 'schedule');
      const off = await open([mem('a1', '甲')]);
      expect(isMerging('c1')).toBe(false);
      off();
    });

    it('取回来的列表说没在合并：这个会话的「是我点的」一并清掉（断线期间错过了结束），以后别处点的合并做完不出结果', async () => {
      const p = mergeMemories('c1');
      take('merge').ok({ result: 'started' });
      await p;
      expect(memory.get().mine).toEqual({ c1: true });
      // 断线期间合并做完了，merge_end 没收到；重新连上取回来的列表没带「正在合并」
      resyncMemories();
      take('memories').ok(listOf([]));
      await tick();
      expect(isMerging('c1')).toBe(false);
      expect(memory.get().mine).toEqual({});
      // 之后别的标签页点的合并做完：不是本页点的，不出
      started('c1');
      ended('c1', { result: 'merged', digest: true, updated: 1, deleted: 0 });
      expect(merged).toEqual([]);
    });

    it('回应到之前就发出去的列表请求，取回来说没在合并（旧的）：不采用，按钮和「是我点的」都留着', async () => {
      const off = await open([]);
      applyMemoryEvent('c1', 0);
      const stale = take('memories');
      const p = mergeMemories('c1');
      take('merge').ok({ result: 'started' });
      await p;
      stale.ok(listOf([]));
      await tick();
      expect(isMerging('c1')).toBe(true);
      expect(memory.get().mine).toEqual({ c1: true });
      started('c1');
      ended('c1', { result: 'nothing', reason: 'unchanged' });
      expect(merged).toHaveLength(1);
      off();
    });

    it('取列表的期间来过合并的事件：事件比这份列表新，以事件为准', async () => {
      const off = watchMemories('c1');
      const call = take('memories');
      // 服务取列表时这个会话还没开始合并，回来之前 merge_start 先到了
      started('c1', 'schedule');
      call.ok(listOf([]));
      await tick();
      expect(isMerging('c1')).toBe(true);
      off();
    });

    it('合并做完又来一次 memory 事件让列表重新取，取回来的不带「正在合并」：按钮保持恢复', async () => {
      const off = await open([mem('a1', '甲')]);
      started('c1', 'schedule');
      applyMemoryEvent('c1', 0);
      take('memories').ok(merging(listOf([])));
      await tick();
      expect(isMerging('c1')).toBe(true);
      ended('c1', { result: 'merged', digest: true, updated: 0, deleted: 1 }, 'schedule');
      applyMemoryEvent('c1', 0);
      take('memories').ok(listOf([]));
      await tick();
      expect(isMerging('c1')).toBe(false);
      off();
    });

    it('重新连上核心服务：记着在合并的会话不论开没开着都重新取一次，按列表改过来', async () => {
      started('c1', 'schedule');
      resyncMemories();
      expect(take('memories').args).toEqual(['c1']);
      // 断线期间合并做完了：取回来的不带「正在合并」
      expect(isMerging('c1')).toBe(true);
    });

    it('重新连上核心服务：取回来的不带「正在合并」时按钮恢复；没在合并的、没开着的不取', async () => {
      started('c1', 'schedule');
      resyncMemories();
      take('memories').ok(listOf([]));
      await tick();
      expect(isMerging('c1')).toBe(false);
      resyncMemories();
      expect(calls).toEqual([]);
    });
  });
});

describe('合并后的那份', () => {
  const sharedList = (memories: Memory[]): MemoriesResponse => ({
    ...listOf(memories),
    shared: true,
  });
  const shareBoth = () => {
    for (const id of ['c1', 'c2']) db.upsert({ ...db.conv(id)!, sharedMemory: true });
  };

  it('换一个用它的会话直接有，不显示加载中；一个 memory 事件两边的条数都改，列表只取一次', async () => {
    shareBoth();
    const off = watchMemories('c1');
    take('memories').ok(sharedList([mem('a1', '甲')]));
    await tick();
    off();
    watchMemories('c2');
    expect(memory.get().lists[listKey(memory.get(), 'c2')]!.load).toBe('ready');
    take('memories').ok(sharedList([mem('a1', '甲')]));
    await tick();

    applyMemoryEvent('c1', 7, true);
    expect([db.conv('c1')!.memories, db.conv('c2')!.memories]).toEqual([7, 7]);
    take('memories').ok(sharedList([mem('a1', '甲'), mem('a2', '乙')]));
    await tick();
    expect(calls).toEqual([]);
    expect(memory.get().lists[SHARED_KEY]!.memories).toHaveLength(2);
  });

  it('撤销合并以后开着的会话换回自己那一份，取回来之前是加载中，之前在路上的结果不要', async () => {
    shareBoth();
    watchMemories('c1');
    take('memories').ok(sharedList([mem('a1', '甲')]));
    await tick();
    applyMemoryEvent('c1', 1, true);
    const stale = take('memories');

    const own = { ...db.conv('c1')! };
    delete own.sharedMemory;
    db.upsert(own);
    bus.emit('memory:update', { convId: 'c1' });
    memorySharingChanged();
    expect(memory.get().lists.c1!.load).toBe('loading');
    stale.ok(sharedList([mem('a1', '甲')]));
    await tick();
    expect(memory.get().lists.c1!.load).toBe('loading');
    // 换过去那一次取的期间又来了整批变化的通知，回来以后再取一次
    for (let i = 0; i < 2; i++) {
      take('memories').ok(listOf([mem('b1', '自己的')]));
      await tick();
    }
    expect(calls).toEqual([]);
    expect(memory.get().lists.c1!.memories.map((m) => m.ref)).toEqual(['b1']);
  });

  it('群里的记忆改了、群改了名：合并后那份有人开着就重新取，没开着只标过期', async () => {
    shareBoth();
    db.upsert({ ...conv('g1'), title: '读书会' });
    bus.emit('data:reset', {});
    const off = watchMemories('c1');
    take('memories').ok(sharedList([mem('a1', '甲')]));
    await tick();
    const group = { conversationId: 'g1', title: '读书会', content: '丙', updatedAt: '' };
    for (const change of [
      () => applyMemoryEvent('g1', 1),
      () => bus.emit('conv:rename', { id: 'g1' }),
    ]) {
      change();
      take('memories').ok({ ...sharedList([mem('a1', '甲')]), groups: [group] });
      await tick();
      expect(list(SHARED_KEY).groups).toEqual([group]);
    }
    off();
    applyMemoryEvent('g1', 2);
    expect(calls).toEqual([]);
    expect(list(SHARED_KEY).stale).toBe(true);
  });

  it('合并往事的开始、结束带 shared 时，用它的会话都算正在合并', () => {
    shareBoth();
    bus.emit('data:reset', {});
    applyMergeStart({ conversationId: 'c1', by: 'panel', shared: true });
    expect(memory.get().merging[listKey(memory.get(), 'c2')]).toBe(true);
    applyMergeEnd({
      conversationId: 'c1',
      by: 'panel',
      shared: true,
      result: 'nothing',
      reason: 'declined',
    });
    expect(memory.get().merging).toEqual({});
  });
});

describe('修改的草稿和别处的更新', () => {
  /** 修改框里此刻的字，和要不要提醒「已在别处更新」 */
  const box = (ref: string, id = 'c1') => {
    const l = memory.get().lists[listKey(memory.get(), id)]!;
    const m = [...l.memories, ...(l.digest ? [l.digest] : [])].find((x) => x.ref === ref)!;
    return editorOf(memory.get().editDrafts[id]?.[ref], m);
  };
  /** 别处改了记忆：来一个事件，开着的列表重新取到这些 */
  async function changed(memories: Memory[], digest?: Memory) {
    applyMemoryEvent('c1', memories.length);
    take('memories').ok(listOf(memories, [], digest));
    await tick();
  }

  it('没改过字的草稿（只多了首尾空白也算没改）：切去改另一条时丢掉，再点「修改」是现在的内容', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', ' 甲 ');
    startEdit('c1', 'a2', '乙');
    expect(memory.get().editDrafts.c1).not.toHaveProperty('a1');
    await changed([mem('a1', '新'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '新');
    expect(box('a1')).toEqual({ text: '新', outdated: false });
  });

  it('修改框开着时那一条在别处变了：没改过字的换成新的，保存等于放弃、不发请求', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    await changed([mem('a1', '新')]);
    expect(box('a1')).toEqual({ text: '新', outdated: false });
    expect(await updateMemory('c1', 'a1', box('a1').text)).toEqual({ ok: true, value: null });
    expect(calls).toEqual([]);
  });

  it('改过字的草稿照旧留着并提醒；改回和新内容一样的不提醒；放弃再修改看到新内容', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '甲改');
    expect(box('a1')).toEqual({ text: '甲改', outdated: false });
    await changed([mem('a1', '新'), mem('a2', '乙')]);
    expect(box('a1')).toEqual({ text: '甲改', outdated: true });
    // 切走再回来还在
    startEdit('c1', 'a2', '乙');
    startEdit('c1', 'a1', '新');
    expect(box('a1')).toEqual({ text: '甲改', outdated: true });
    setEditDraft('c1', 'a1', ' 新 ');
    expect(box('a1')).toEqual({ text: ' 新 ', outdated: false });
    // 改回改起时的内容：保存仍会盖掉新的，照样提醒
    setEditDraft('c1', 'a1', '甲');
    expect(box('a1')).toEqual({ text: '甲', outdated: true });
    stopEdit('c1', 'a1', true);
    startEdit('c1', 'a1', '新');
    expect(box('a1')).toEqual({ text: '新', outdated: false });
  });

  it('自己这次保存引起的列表更新（事件比回应先到）不算别处更新', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', ' 丙 ');
    const p = updateMemory('c1', 'a1', ' 丙 ');
    await changed([mem('a1', '丙')]);
    expect(box('a1')).toEqual({ text: ' 丙 ', outdated: false });
    take('update').ok({ memory: mem('a1', '丙') });
    await p;
    expect(memory.get().editing.c1).toBeUndefined();
  });

  it('保存在路上时那一条在别处变了、保存又没成：草稿留着，原因和提醒都在', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '丙');
    const p = updateMemory('c1', 'a1', '丙');
    await changed([mem('a1', '新')]);
    take('update').fail(new ApiError('内部错误', 500));
    await p;
    expect(box('a1')).toEqual({ text: '丙', outdated: true });
    expect(memory.get().errors[opKey('c1', 'update', 'a1')]).toBe('未保存：核心服务未响应');
  });

  it('往事一样', async () => {
    await open([mem('a1', '甲')], [], past('旧'));
    startEdit('c1', 'd1', '旧');
    await changed([mem('a1', '甲')], past('新往事'));
    expect(box('d1')).toEqual({ text: '新往事', outdated: false });
    setEditDraft('c1', 'd1', '改过');
    await changed([mem('a1', '甲')], past('更新的往事'));
    expect(box('d1')).toEqual({ text: '改过', outdated: true });
  });

  it('重连以后、切到别的会话再回来：整个重取到的内容同样算', async () => {
    const off = await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    resyncMemories();
    take('memories').ok(listOf([mem('a1', '重连后'), mem('a2', '乙')]));
    await tick();
    expect(box('a1')).toEqual({ text: '重连后', outdated: false });
    // 关着的时候变了：下次打开取到才换
    off();
    applyMemoryEvent('c1', 2);
    watchMemories('c1');
    take('memories').ok(listOf([mem('a1', '回来后'), mem('a2', '乙')]));
    await tick();
    expect(box('a1')).toEqual({ text: '回来后', outdated: false });
  });

  it('合并后的那份：几个会话的草稿各记各的，一个会话里存了，别的会话没改过的换新、改过的提醒', async () => {
    for (const id of ['c1', 'c2']) db.upsert({ ...db.conv(id)!, sharedMemory: true });
    bus.emit('data:reset', {});
    const shared = (memories: Memory[]) => ({ ...listOf(memories), shared: true });
    watchMemories('c1');
    take('memories').ok(shared([mem('a1', '甲'), mem('a2', '乙')]));
    await tick();
    startEdit('c1', 'a1', '甲');
    startEdit('c2', 'a1', '甲');
    startEdit('c2', 'a2', '乙');
    setEditDraft('c2', 'a2', '乙改');
    startEdit('c2', 'a1', '甲');
    const p = updateMemory('c1', 'a1', '丙');
    take('update').ok({ memory: mem('a1', '丙') });
    await p;
    // 列表还没重新取回来，本地已经照结果改了：另一个会话的框跟着换
    expect(box('a1', 'c2')).toEqual({ text: '丙', outdated: false });
    take('memories').ok(shared([mem('a1', '丙'), mem('a2', '别处')]));
    await tick();
    expect(box('a2', 'c2')).toEqual({ text: '乙改', outdated: true });
  });
});
