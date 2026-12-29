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
  listKey,
  memory,
  mergeMemories,
  opKey,
  resetMemory,
  resyncMemories,
  restoreMemory,
  setAddDraft,
  setEditDraft,
  startEdit,
  stopEdit,
  undoMemories,
  updateMemory,
  watchMemories,
} from './memory';
import { editorOf } from './memory-rules';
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

  it('重连以后：开着的重新取，关着的标过期', async () => {
    await open([mem('a1', '甲')]);
    const off2 = await open([mem('b1', '乙')], [], undefined, 'c2');
    off2();
    resyncMemories();
    expect(calls.map((c) => c.name)).toEqual(['memories']);
    expect(list('c2').stale).toBe(true);
    expect(list('c1').stale).toBe(false);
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
  const ended = (convId: string, result: MemoryMergeResult) =>
    applyMergeEnd({ conversationId: convId, by: 'panel', ...result });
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
});

describe('修改的草稿和别处的更新', () => {
  /** 修改框里此刻的字，和要不要提醒「已在别处更新」 */
  const box = (ref: string, id = 'c1') => {
    const l = memory.get().lists[listKey(memory.get(), id)]!;
    const m = [...l.memories, ...(l.digest ? [l.digest] : [])].find((x) => x.ref === ref)!;
    return editorOf(memory.get().editDrafts[id]?.[ref], m);
  };
  /** 别处改了记忆：来一个事件，开着的列表重新取到这些 */
  async function changed(memories: Memory[]) {
    applyMemoryEvent('c1', memories.length);
    take('memories').ok(listOf(memories));
    await tick();
  }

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
