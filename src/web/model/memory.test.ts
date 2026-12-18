import { beforeEach, describe, expect, it } from 'vitest';
import type { MemoriesResponse, Memory, MemoryBackup } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { db } from './db';
import { link } from './link';
import {
  addMemory,
  applyMemoryEvent,
  clearMemories,
  deleteMemory,
  failureText,
  memory,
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
import { DEFAULT_LIMITS } from './memory-rules';
import { bindApi } from './sync';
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
const backup = (id: number, kind: 'delete' | 'update', m: Memory): MemoryBackup => ({
  id,
  kind,
  changedAt: '2026-12-03T06:00:00.000Z',
  changedBy: 'assistant',
  memory: m,
});
const listOf = (memories: Memory[], backups: MemoryBackup[] = []): MemoriesResponse => ({
  memories,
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
} as unknown as Api;
/** 取走最早一个还没回的某种调用 */
const take = (name: string) => {
  const i = calls.findIndex((c) => c.name === name);
  expect(i, `没有 ${name} 的调用`).toBeGreaterThanOrEqual(0);
  return calls.splice(i, 1)[0]!;
};
const tick = () => new Promise<void>((res) => setTimeout(res, 0));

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
async function open(memories: Memory[], backups: MemoryBackup[] = [], id = 'c1') {
  const off = watchMemories(id);
  take('memories').ok(listOf(memories, backups));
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
    const off2 = await open([mem('b1', '乙')], [], 'c2');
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
    expect(memory.get().editDrafts.c1).toEqual({ a2: '乙改' });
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
    expect(memory.get().editDrafts.c1).toEqual({ a1: '丙' });
  });

  it('同时只改一条：点别的条的「修改」，上一条的草稿留着，再点回来接着用', async () => {
    await open([mem('a1', '甲'), mem('a2', '乙')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '甲改了一半');
    startEdit('c1', 'a2', '乙');
    expect(memory.get().editing.c1).toBe('a2');
    expect(memory.get().editDrafts.c1).toEqual({ a1: '甲改了一半', a2: '乙' });
    startEdit('c1', 'a1', '甲');
    expect(memory.get().editDrafts.c1!.a1).toBe('甲改了一半');
  });

  it('放弃：草稿丢掉；只是停下（失焦、换成别的条）草稿留着', async () => {
    await open([mem('a1', '甲')]);
    startEdit('c1', 'a1', '甲');
    setEditDraft('c1', 'a1', '改');
    stopEdit('c1', 'a1', false);
    expect(memory.get().editing.c1).toBeUndefined();
    expect(memory.get().editDrafts.c1).toEqual({ a1: '改' });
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
    expect(await p).toEqual({ ok: true, value: { count: 2, undo: 'tok2' } });
    expect(list().memories).toEqual([]);
    expect(memory.get().editing.c1).toBeUndefined();
    const q = clearMemories('c1');
    take('clear').ok({ deleted: [] });
    expect(await q).toEqual({ ok: true, value: { count: 0 } });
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
