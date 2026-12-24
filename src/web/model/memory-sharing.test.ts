import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemorySharingResponse } from '../../server/types';
import { link } from './link';
import {
  applySharingEvent,
  bindSharingApi,
  closeSharingDialog,
  confirmSharing,
  openJoin,
  openUndo,
  refreshSharing,
  resetSharing,
  sharing,
} from './memory-sharing';
import type { SharingApi } from './memory-sharing';
import { STATE_CHANGED } from './memory-sharing-rules';
import { settings } from './settings';
import { tick } from './test-kit';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@luoli/ui/overlay', () => ({ toast }));

/* 接口换成假的，每次调用由测试决定什么时候回、回什么 */
interface Call {
  name: keyof SharingApi;
  ok(v: unknown): void;
  fail(e: unknown): void;
}
let calls: Call[] = [];
const ask = (name: keyof SharingApi) => () =>
  new Promise<never>((ok, fail) => calls.push({ name, ok: ok as Call['ok'], fail }));
const take = (name: keyof SharingApi) => {
  const i = calls.findIndex((c) => c.name === name);
  expect(i, `没有 ${name} 的调用`).toBeGreaterThanOrEqual(0);
  return calls.splice(i, 1)[0]!;
};

const merged: MemorySharingResponse = {
  joined: {
    at: '2026-01-01T00:00:00.000Z',
    places: [],
    undo: { id: 1, until: '2026-01-31T00:00:00.000Z' },
  },
  owner: { userId: '6161', joined: true },
};
const tidying: MemorySharingResponse = { ...merged, tidying: true };
const undone: MemorySharingResponse = { owner: { userId: '6161', joined: false } };

/** 合并着、撤销的确认框开着 */
function openDialog() {
  sharing.set({ load: 'ready', status: merged, dialog: null });
  openUndo();
}

beforeEach(() => {
  resetSharing();
  calls = [];
  toast.mockClear();
  link.set({ phase: 'ready' });
  bindSharingApi({
    state: ask('state'),
    preview: ask('preview'),
    join: ask('join'),
    undo: ask('undo'),
  });
});

describe('确认框开着时来了事件', () => {
  it('只是整理开始、结束或者取不到状态时框留着；真的变了关框、提示一次', async () => {
    openDialog();
    for (const status of [tidying, merged]) {
      applySharingEvent();
      take('state').ok(status);
      await tick();
      expect(sharing.get()).toMatchObject({ status, dialog: { kind: 'undo' } });
    }
    applySharingEvent();
    take('state').fail(new Error('断了'));
    await tick();
    expect(sharing.get().dialog).not.toBeNull();
    expect(toast).not.toHaveBeenCalled();

    applySharingEvent();
    take('state').ok(undone);
    await tick();
    applySharingEvent();
    take('state').ok(undone);
    await tick();
    expect(sharing.get()).toMatchObject({ status: undone, dialog: null });
    expect(toast.mock.calls).toEqual([[STATE_CHANGED]]);
  });

  it('后面还排着一次重取时旧的回应不关框；所有者变了不等状态马上关', async () => {
    openDialog();
    void refreshSharing();
    applySharingEvent();
    take('state').ok(undone);
    await tick();
    expect(sharing.get().dialog).not.toBeNull();
    take('state').ok(merged);
    await tick();
    expect(sharing.get().dialog).not.toBeNull();
    expect(toast).not.toHaveBeenCalled();

    const owner = (value: string) =>
      settings.set({ load: 'ready', items: { LUOLI_TELEGRAM_OWNER: { value } as never } });
    owner('6161');
    owner('7171');
    expect(sharing.get().dialog).toBeNull();
    expect(toast.mock.calls).toEqual([[STATE_CHANGED]]);
    settings.set({ load: 'loading', items: {} });
  });
});

describe('合并、撤销的回应晚到', () => {
  it('请求期间来过事件：写入回应以后再取一次，以它为准', async () => {
    for (const kind of ['join', 'undo'] as const) {
      sharing.set({ load: 'ready', status: merged });
      const dialog =
        kind === 'join'
          ? { kind, asked: merged, onlyPrivate: true, preview: { places: [] } as never }
          : { kind, asked: merged, onlyPrivate: false, id: 1, until: '' };
      const done = confirmSharing(dialog);
      applySharingEvent();
      take('state').ok(merged);
      await tick();
      take(kind).ok(tidying);
      await tick();
      take('state').ok(merged);
      await done;
      expect(sharing.get().status).toEqual(merged);
      expect(sharing.get().busy).toBe(false);
      expect(calls).toEqual([]);
    }
  });
});

describe('连接中断、离开那一栏', () => {
  it('确认框开着时断线，点确认：框关掉、不发请求，红色提示「核心服务未响应」', async () => {
    openDialog();
    link.set({ phase: 'down' });
    await confirmSharing(sharing.get().dialog!);
    expect(sharing.get()).toMatchObject({ dialog: null, busy: false });
    expect(calls).toEqual([]);
    expect(toast.mock.calls).toEqual([['核心服务未响应', { tone: 'danger' }]]);
  });

  it('先算的结果还没回来就离开：不打开确认框，之后状态变了也不提示；回来再点照常', async () => {
    const answer = async (status: MemorySharingResponse) => {
      take('preview').ok({ places: [] });
      take('state').ok(status);
      await tick();
    };
    sharing.set({ load: 'ready', status: undone });
    void openJoin();
    closeSharingDialog(); // 「合并」一节卸掉
    await answer(undone);
    expect(sharing.get()).toMatchObject({ dialog: null, busy: false });
    expect(calls).toEqual([]);
    applySharingEvent();
    take('state').ok(merged);
    await tick();
    expect(toast).not.toHaveBeenCalled();

    // 离开以后期间又来过事件的：也不再重算
    void openJoin();
    closeSharingDialog();
    applySharingEvent();
    take('state').ok(merged); // openJoin 的
    take('preview').ok({ places: [] });
    take('state').ok(merged); // 事件引起的
    await tick();
    expect(calls).toEqual([]);
    expect(sharing.get()).toMatchObject({ dialog: null, busy: false });

    void openJoin();
    await answer(merged);
    expect(sharing.get().dialog).toMatchObject({ kind: 'join' });
  });
});
