import { createStore, useStore } from '@luoli/ui/store';
import { toast } from '@luoli/ui/overlay';
import type {
  MemorySharingJoinRequest,
  MemorySharingPreview,
  MemorySharingResponse,
  MemorySharingUndoRequest,
} from '../../server/types';
import { request } from './api';
import { isDown } from './link';
import { groupMemoriesChanged, memorySharingChanged } from './memory';
import { STATE_CHANGED, sharingChanged } from './memory-sharing-rules';
import { loadSettings, settings } from './settings';
import { messageOf } from './store-util';
import { refreshMemoryRows } from './sync';

/* 「合并记忆」的状态和操作（ADR-0042）：设置里「记忆」一组的「合并」一节和记忆页用。
   - 确认框开着的内容是打开那一刻的快照，合并带的 owner、撤销带的 id 取自快照，不在点下去时再取；
   - 框开着时别处合并、撤销过，或者所有者、总开关变了：关框、提示一句。memory_sharing 不带内容，整理开始、结束也推它，
     所以看重新取到的状态和打开框那一刻的有没有真的不同（memory-sharing-rules.ts 的 sharingChanged）；取不到时框留着，
     点下去由核心服务把关。所有者变了不等取状态，马上关。自己这次操作引起的不算（busy 期间的事件只用来刷新）；
   - 接口默认走核心服务，开发模式换成模拟的（bindSharingApi） */

export interface SharingApi {
  state(): Promise<MemorySharingResponse>;
  preview(): Promise<MemorySharingPreview>;
  join(body: MemorySharingJoinRequest): Promise<MemorySharingResponse>;
  undo(body: MemorySharingUndoRequest): Promise<MemorySharingResponse>;
}

const post = (body: object): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

const httpSharing: SharingApi = {
  state: () => request('/api/memory-sharing'),
  preview: () => request('/api/memory-sharing/preview'),
  join: (body) => request('/api/memory-sharing/join', post(body)),
  undo: (body) => request('/api/memory-sharing/undo', post(body)),
};

let api: SharingApi = httpSharing;
export function bindSharingApi(next: SharingApi) {
  api = next;
}

/** asked：打开框那一刻的状态，之后取到的和它比 */
export type SharingDialog = { asked: MemorySharingResponse; onlyPrivate: boolean } & (
  { kind: 'join'; preview: MemorySharingPreview } | { kind: 'undo'; id: number; until: string }
);

interface SharingState {
  /** idle：没有人看过；error 只在从来没取到时 */
  load: 'idle' | 'loading' | 'ready' | 'error';
  status: MemorySharingResponse | undefined;
  dialog: SharingDialog | null;
  /** 先算、合并、撤销进行中 */
  busy: boolean;
}

const initial = (): SharingState => ({
  load: 'idle',
  status: undefined,
  dialog: null,
  busy: false,
});
export const sharing = createStore<SharingState>(initial());
export function useSharing<R>(selector: (s: SharingState) => R): R {
  return useStore(sharing, selector);
}

/** 状态可能变了几次：先算期间变过的结果不用，重算 */
let gen = 0;
let fetching: { again: boolean } | undefined;
/** 确认框关过几次（离开「合并」一节也算）：在路上的那次先算，这之后回来的作废 */
let closes = 0;

export async function refreshSharing(): Promise<void> {
  if (fetching) {
    fetching.again = true;
    return;
  }
  const job = { again: false };
  fetching = job;
  try {
    do {
      job.again = false;
      try {
        const status = await api.state();
        sharing.set({ load: 'ready', status });
        // 后面还要再取一次时这一份可能是旧的，等最后那一份
        const { dialog } = sharing.get();
        if (!job.again && dialog && sharingChanged(dialog.asked, status)) dropDialog();
      } catch {
        if (sharing.get().load !== 'ready') sharing.set({ load: 'error' });
      }
    } while (job.again);
  } finally {
    fetching = undefined;
  }
}

/** 看得到合并状态的地方挂上时调：取一次（手上有的先显示着） */
export function watchSharing() {
  if (sharing.get().load !== 'ready') sharing.set({ load: 'loading' });
  void refreshSharing();
}

/** 重新连上核心服务：断开期间的事件没收到 */
export function resyncSharing() {
  gen++;
  if (sharing.get().load !== 'idle') void refreshSharing();
}

export function closeSharingDialog() {
  closes++;
  sharing.set({ dialog: null });
}

/** 框开着时事情变了：关框、提示。自己的操作进行中不算 */
function dropDialog() {
  const s = sharing.get();
  if (!s.dialog || s.busy) return;
  sharing.set({ dialog: null });
  toast(STATE_CHANGED);
}

/** SSE 的 memory_sharing：哪些会话用合并后的那份变了，或者整理开始、结束了 */
export function applySharingEvent() {
  gen++;
  if (sharing.get().load !== 'idle') void refreshSharing();
  // 工具发给模型的说明跟着变
  if (settings.get().load === 'ready') void loadSettings();
  // 会话行（sharedMemory、条数）和记忆列表
  void refreshMemoryRows().finally(memorySharingChanged);
}

/* 填写所有者、拨记忆的总开关只推 settings 事件，这时也要重新取合并的状态。
   所有者、「允许的群」变了，「来自群聊」的几条跟着变，也没有别的事件 */
let seen: { owner: unknown; on: unknown; chats: string } | undefined;
const valueOfItem = (item: object | undefined) => (item as { value?: unknown } | undefined)?.value;
settings.subscribe(() => {
  const s = settings.get();
  if (s.load !== 'ready') return;
  const now = {
    owner: valueOfItem(s.items.LUOLI_TELEGRAM_OWNER),
    on: valueOfItem(s.items.LUOLI_MEMORY),
    chats: JSON.stringify(valueOfItem(s.items.LUOLI_TELEGRAM_CHATS)),
  };
  const before = seen;
  seen = now;
  if (!before) return;
  if (before.owner !== now.owner || before.chats !== now.chats) groupMemoriesChanged();
  if (before.owner === now.owner && before.on === now.on) return;
  gen++;
  if (before.owner !== now.owner) dropDialog();
  if (sharing.get().load !== 'idle') void refreshSharing();
});

/** 一次读写：出错时用提示条写原因（核心服务给的那句话），关框，重新取状态 */
async function run(work: () => Promise<void>): Promise<void> {
  if (sharing.get().busy) return;
  // 连不上核心服务：不发。确认框这时已经关了，不说一声会以为做完了
  if (isDown()) {
    toast('核心服务未响应', { tone: 'danger' });
    return;
  }
  sharing.set({ busy: true });
  try {
    await work();
  } catch (e) {
    sharing.set({ dialog: null });
    toast(messageOf(e), { tone: 'danger' });
    await refreshSharing();
  } finally {
    sharing.set({ busy: false });
  }
}

/** 点「合并」：先算一遍，打开确认框 */
export function openJoin(): Promise<void> {
  return run(async () => {
    const asked = closes;
    for (;;) {
      const at = gen;
      const [preview, status] = await Promise.all([api.preview(), api.state()]);
      // 回来以前离开了那一栏：不打开框
      if (asked !== closes) return;
      if (at !== gen) continue;
      sharing.set({
        load: 'ready',
        status,
        dialog: { kind: 'join', preview, asked: status, onlyPrivate: !!status.joined },
      });
      return;
    }
  });
}

/** 点「撤销」：撤的是屏幕上这一行说的那一次 */
export function openUndo() {
  const s = sharing.get();
  const undo = s.status?.joined?.undo;
  if (s.busy || !s.status || !undo) return;
  sharing.set({
    dialog: {
      kind: 'undo',
      id: undo.id,
      until: undo.until,
      asked: s.status,
      onlyPrivate: !!undo.private,
    },
  });
}

/** 确认框里点了「合并」「撤销」：带的是打开框时的那一份 */
export function confirmSharing(dialog: SharingDialog): Promise<void> {
  sharing.set({ dialog: null });
  return run(async () => {
    const at = gen;
    const status =
      dialog.kind === 'join'
        ? await api.join({ owner: dialog.preview.owner?.userId ?? null })
        : await api.undo({ id: dialog.id });
    // 请求期间来过事件（整理结束可能比回应先到）：回应可能比事件取到的旧，写入以后再取一次
    const missed = at !== gen;
    gen++;
    sharing.set({ load: 'ready', status });
    if (missed) await refreshSharing();
  });
}

/** 测试用 */
export function resetSharing() {
  gen = 0;
  fetching = undefined;
  seen = undefined;
  api = httpSharing;
  sharing.set(initial());
}
