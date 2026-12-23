import { ApiError } from '../model/api';
import { convNameOf } from '../model/conv-kind';
import { applySharingEvent, bindSharingApi } from '../model/memory-sharing';
import type { SharingApi } from '../model/memory-sharing';
import type {
  GroupMemory,
  Memory,
  MemorySharingPlace,
  MemorySharingPreview,
  MemorySharingResponse,
} from '../../server/types';
import { delay } from './delay';
import { MOCK_SHARED } from './mock-memory';
import { mockServer as server } from './mock-server';

/* 模拟的「合并记忆」（开发模式，ADR-0042）：四个接口照 src/server/types.ts 的 MemorySharingResponse 一节。
   合并着时网页、CLI、所有者的私聊用同一份（记在 mock-memory.ts 的 MOCK_SHARED 下），模拟服务的会话行、记忆接口、
   工具说明和事件在 installMockSharing 里接上。在面板上点了合并以后「整理」几秒。比真的简单：撤销就是回到合并前的样子，合并以后的改动不留。 */

const LATENCY = 200;
const DAY = 864e5;
const BACKUP_DAYS = 30;
const DEMO_OWNER = '50001002';
const ORDER = ['private', 'web', 'cli'] as const;
const TIDY_MS = 6000;
/** 和下面种子里「小雨不喝咖啡。」意思相同、字不同的一条：内容相同的合并时就去掉了，这一条整理时才删 */
const SAME_AS = '小雨喝不了咖啡。';

interface Join {
  id: number;
  at: number;
  onlyPrivate: boolean;
  places: MemorySharingPlace[];
  duplicates: number;
  total: number;
  /** 撤销时放回去的 */
  before: { convs: [string, Memory[]][]; shared: Memory[]; privateOwner: string | undefined };
}

let joins: Join[] = [];
let joinSeq = 0;
/** 私聊在用合并后那份的所有者 */
let privateOwner: string | undefined;
/** 合并时填过的所有者：分得出「换了人」和「才填上」 */
let joinedOwner: string | undefined;
let lastOwner: string | undefined;
/** 正在整理；timer 为空时停着不结束（演示控制里的「正在整理」） */
let tidying: { timer?: ReturnType<typeof setTimeout> } | undefined;

function stopTidy() {
  clearTimeout(tidying?.timer);
  tidying = undefined;
}
function startTidy(end: boolean) {
  stopTidy();
  const job: NonNullable<typeof tidying> = {};
  tidying = job;
  if (!end) return;
  job.timer = setTimeout(() => {
    tidying = undefined;
    server.memoryMock.dropSame(MOCK_SHARED, SAME_AS);
    applySharingEvent();
  }, TIDY_MS);
}

const itemValue = (name: string): unknown => {
  const item = server.settingsMock.items().find((x) => x.name === name);
  return item && 'value' in item ? item.value : undefined;
};
const ownerNow = (): string | undefined => {
  const v = itemValue('LUOLI_TELEGRAM_OWNER');
  return typeof v === 'string' && v ? v : undefined;
};
const memoryOff = () => itemValue('LUOLI_MEMORY') === false;

const privateOf = (userId: string | undefined) =>
  userId === undefined
    ? undefined
    : server.all().find((c) => c.kind === 'private' && c.platformConversationId === userId);
const titleOf = (userId: string) => {
  const c = privateOf(userId);
  return c?.title ? convNameOf(c.title, 'private') : undefined;
};

function isShared(convId: string): boolean {
  if (!joins.length) return false;
  const c = server.conv(convId);
  if (!c) return false;
  if (c.kind === 'web' || c.kind === 'cli') return true;
  return (
    c.kind === 'private' && privateOwner !== undefined && c.platformConversationId === privateOwner
  );
}

/** 这个会话的记忆此刻记在哪个键下 */
export const sharingKey = (convId: string): string => (isShared(convId) ? MOCK_SHARED : convId);

/* 主用户的几个会话没有种子记忆时补几条，先算的结果才有数 */
const SEEDS: Record<string, string[]> = {
  'c-dm': ['小雨晚上 22:30 前睡觉。', '小雨不喝咖啡。', '小雨在学日语，每周二、四晚上上课。'],
  'c-cli': ['备份脚本放在 ~/scripts/backup.sh，改完须重新添加执行权限。', '小雨不喝咖啡。'],
  'c-cli-titled': ['日志按天切分，保留 7 天。'],
  'c-web1': ['喜欢硬科幻，已经读过《三体》和《火星救援》。'],
  'c-web2': ['周报每周五下班前发，里面要附上周的遗留问题。', SAME_AS],
};
function ensureSeed() {
  if (joins.length) return;
  let n = 0;
  for (const [convId, contents] of Object.entries(SEEDS)) {
    if (!server.has(convId) || server.memoryMock.count(convId)) continue;
    server.memoryMock.seed(
      convId,
      contents.map((content) => {
        const at = new Date(Date.now() - ++n * DAY).toISOString();
        return {
          ref: (0xa10000 + n).toString(16),
          content,
          createdAt: at,
          updatedAt: at,
          createdBy: 'assistant' as const,
          updatedBy: 'assistant' as const,
        };
      }),
    );
  }
  /* 私聊里放一条和网页、CLI 里内容相同的，看得到「去除内容相同的」那句 */
  const mine = server.memoryMock.list('c-dm');
  const other = server
    .all()
    .filter((c) => c.kind === 'web' || c.kind === 'cli')
    .flatMap((c) => server.memoryMock.list(c.id))[0];
  if (server.has('c-dm') && other && !mine.some((m) => m.content === other.content)) {
    server.memoryMock.seed('c-dm', [...mine, { ...other, ref: 'd00d01' }]);
  }
}

/* 群聊记忆里算作「和所有者（小雨）有关」的几条：[会话, 编号]。在那个群的记忆页删掉、改了，这里跟着 */
const ABOUT_OWNER: [string, string][] = [
  ['c-book', '9d3f47'],
  ['c-ball', '5e2f81'],
];
function groupsNow(): GroupMemory[] {
  return ABOUT_OWNER.flatMap(([conversationId, ref]) => {
    const m = server.memoryMock.list(conversationId).find((x) => x.ref === ref);
    const title = server.conv(conversationId)?.title;
    return m && title
      ? [{ conversationId, title, content: m.content, updatedAt: m.updatedAt }]
      : [];
  }).sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
}

/** 现在合并的话要加进来的会话 */
function joining(): string[] {
  const owner = ownerNow();
  const priv = owner !== privateOwner ? privateOf(owner) : undefined;
  const mine = joins.length ? [] : server.all().filter((c) => c.kind === 'web' || c.kind === 'cli');
  return [...(priv ? [priv] : []), ...mine].map((c) => c.id);
}

function placesOf(ids: string[]): MemorySharingPlace[] {
  const owner = ownerNow();
  const count = (list: string[]) => list.reduce((n, id) => n + server.memoryMock.count(id), 0);
  return ORDER.flatMap((place): MemorySharingPlace[] => {
    const of = ids.filter((id) => server.conv(id)?.kind === place);
    if (!of.length) return [];
    const base = { conversations: of.length, memories: count(of) };
    if (place !== 'private') return [{ place, ...base }];
    const title = titleOf(owner!);
    return [{ place, ...base, userId: owner!, ...(title ? { title } : {}) }];
  });
}

/** 并成一份：内容相同的只留一条 */
function combine(ids: string[]) {
  const existing = joins.length ? server.memoryMock.list(MOCK_SHARED) : [];
  const seen = new Set(existing.map((m) => m.content));
  const all = [...existing];
  let duplicates = 0;
  for (const id of ids) {
    for (const m of server.memoryMock.list(id)) {
      if (seen.has(m.content)) {
        duplicates++;
        continue;
      }
      seen.add(m.content);
      all.push({ ...m, origin: id });
    }
  }
  all.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return { all, existing: existing.length, duplicates };
}

const blockedNow = (): 'memory-off' | 'joined' | undefined => {
  if (memoryOff()) return 'memory-off';
  const owner = ownerNow();
  return joins.length && (!owner || owner === privateOwner) ? 'joined' : undefined;
};

function statusNow(): MemorySharingResponse {
  const owner = ownerNow();
  const last = joins.at(-1);
  const blocked = blockedNow();
  const joined = !!joins.length && owner !== undefined && owner === privateOwner;
  const title = owner ? titleOf(owner) : undefined;
  // 照真接口的先后：私聊、网页、CLI
  const places = joins
    .flatMap((j) => j.places.filter((p) => p.place !== 'private' || p.userId === privateOwner))
    .sort((a, b) => ORDER.indexOf(a.place) - ORDER.indexOf(b.place));
  const sum = places.reduce((n, p) => n + p.memories, 0);
  const adds = joins.length === 1 && sum === last!.total + last!.duplicates;
  return {
    ...(last
      ? {
          joined: {
            at: new Date(last.at).toISOString(),
            places,
            ...(adds ? { duplicates: last.duplicates, total: last.total } : {}),
            undo: {
              id: last.id,
              until: new Date(last.at + BACKUP_DAYS * DAY).toISOString(),
              ...(last.onlyPrivate ? { private: true as const } : {}),
            },
          },
        }
      : {}),
    ...(owner
      ? {
          owner: {
            userId: owner,
            ...(title ? { title } : {}),
            joined,
            ...(joins.length && !joined && joinedOwner ? { replaced: true as const } : {}),
          },
        }
      : {}),
    ...(blocked ? { blocked } : {}),
    ...(tidying ? { tidying: true as const } : {}),
  };
}

const REFUSALS = {
  'memory-off': '记忆功能已关闭，无法合并记忆',
  joined: '没有需要合并的记忆',
  none: '没有可撤销的记忆合并',
  changed: '记忆合并的状态已变化，请重新确认',
} as const;
const refuse = (code: keyof typeof REFUSALS) =>
  new ApiError(REFUSALS[code], 409, undefined, { code } as never);

function previewNow(): MemorySharingPreview {
  const blocked = blockedNow();
  if (blocked) throw refuse(blocked);
  ensureSeed();
  const ids = joining();
  const { all, existing, duplicates } = combine(ids);
  const owner = ownerNow();
  const title = owner ? titleOf(owner) : undefined;
  const groups = owner ? groupsNow() : [];
  return {
    ...(groups.length
      ? {
          fromGroups: {
            groups: new Set(groups.map((g) => g.conversationId)).size,
            memories: groups.length,
          },
        }
      : {}),
    ...(owner
      ? { owner: { userId: owner, ...(title ? { title } : {}), chat: !!privateOf(owner) } }
      : {}),
    places: placesOf(ids),
    existing,
    duplicates,
    total: all.length,
  };
}

function joinNow(owner: string | null) {
  if (owner !== (ownerNow() ?? null)) throw refuse('changed');
  const blocked = blockedNow();
  if (blocked) throw refuse(blocked);
  ensureSeed();
  const ids = joining();
  const places = placesOf(ids);
  const { all, duplicates } = combine(ids);
  joins.push({
    duplicates,
    total: all.length,
    id: ++joinSeq,
    at: Date.now(),
    onlyPrivate: joins.length > 0,
    places,
    before: {
      convs: ids.map((id) => [id, server.memoryMock.list(id)]),
      shared: joins.length ? server.memoryMock.list(MOCK_SHARED) : [],
      privateOwner,
    },
  });
  privateOwner = ownerNow();
  joinedOwner ??= privateOwner;
  server.memoryMock.seed(MOCK_SHARED, all);
}

function undoNow() {
  const last = joins.pop();
  if (!last) throw refuse('none');
  for (const [id, list] of last.before.convs) server.memoryMock.seed(id, list);
  server.memoryMock.seed(MOCK_SHARED, last.before.shared);
  const owner = ownerNow();
  privateOwner = last.before.privateOwner === owner ? owner : undefined;
}

const api: SharingApi = {
  async state() {
    await delay(LATENCY);
    return statusNow();
  },
  async preview() {
    await delay(LATENCY);
    return previewNow();
  },
  async join({ owner }) {
    await delay(LATENCY);
    joinNow(owner);
    startTidy(true);
    applySharingEvent();
    return statusNow();
  },
  async undo({ id }) {
    await delay(LATENCY);
    if (!joins.length) throw refuse('none');
    if (joins.at(-1)!.id !== id) throw refuse('changed');
    stopTidy();
    undoNow();
    applySharingEvent();
    return statusNow();
  },
};

/** 演示控制里的四个状态 */
export async function showSharing(state: 'joined' | 'tidying' | 'undone' | 'noowner') {
  stopTidy();
  while (joins.length) undoNow();
  privateOwner = joinedOwner = undefined;
  await server.patchSettings({
    LUOLI_TELEGRAM_OWNER: state === 'noowner' ? '' : DEMO_OWNER,
  });
  if (state !== 'noowner') {
    joinNow(ownerNow() ?? null);
    if (state === 'undone') undoNow();
    if (state === 'tidying') startTidy(false);
  }
  applySharingEvent();
}

/** 所有者换了人：原来的私聊马上不再用合并后的那份 */
function followOwner() {
  const owner = ownerNow();
  if (owner === lastOwner) return;
  lastOwner = owner;
  if (privateOwner === undefined || privateOwner === owner) return;
  privateOwner = undefined;
  applySharingEvent();
}

let wrapped = false;
/** 模拟数据源启动时调（server.hooks 接好以后）：把合并后的那一份接进模拟服务 */
export function installMockSharing() {
  bindSharingApi(api);
  lastOwner = ownerNow();
  const hooks = server.hooks;
  if (hooks) {
    /* 合并后那一份的事件记到用它的一个会话名下，带 shared */
    const of = <E extends { conversationId: string }>(ev: E) =>
      ev.conversationId === MOCK_SHARED
        ? {
            ...ev,
            conversationId: server.all().find((c) => isShared(c.id))?.id ?? MOCK_SHARED,
            shared: true as const,
          }
        : ev;
    server.hooks = {
      ...hooks,
      memory: (ev) => hooks.memory(of(ev)),
      mergeStart: (ev) => hooks.mergeStart(of(ev)),
      mergeEnd: (ev) => hooks.mergeEnd(of(ev)),
      settings: (ev) => {
        hooks.settings(ev);
        followOwner();
      },
    };
  }
  if (wrapped) return;
  wrapped = true;

  const reset = server.reset.bind(server);
  server.reset = () => {
    stopTidy();
    joins = [];
    privateOwner = joinedOwner = undefined;
    reset();
  };
  const rowOf = server.rowOf.bind(server);
  server.rowOf = (id) =>
    isShared(id)
      ? { ...rowOf(id), sharedMemory: true, memories: server.memoryMock.count(MOCK_SHARED) }
      : rowOf(id);

  const memories = server.memories.bind(server);
  server.memories = async (c) => {
    const res = await memories(sharingKey(c));
    if (!isShared(c)) return res;
    // 和真的一样：所有者的私聊在用合并后的那份时才附
    const groups = ownerNow() && ownerNow() === privateOwner ? groupsNow() : [];
    return {
      ...res,
      shared: true,
      ...(tidying ? { merging: true as const } : {}),
      ...(groups.length ? { groups } : {}),
      limits: { ...res.limits, perConversation: 200 },
    };
  };
  const add = server.addMemory.bind(server);
  server.addMemory = async (c, content) => {
    const res = await add(sharingKey(c), content);
    if (isShared(c)) res.memory.origin = c;
    return res;
  };
  const update = server.updateMemory.bind(server);
  server.updateMemory = (c, ref, content) => update(sharingKey(c), ref, content);
  const del = server.deleteMemory.bind(server);
  server.deleteMemory = (c, ref) => del(sharingKey(c), ref);
  const clear = server.clearMemories.bind(server);
  server.clearMemories = (c) => clear(sharingKey(c));
  const undo = server.undoMemories.bind(server);
  server.undoMemories = (c, token) => undo(sharingKey(c), token);
  const restore = server.restoreMemory.bind(server);
  server.restoreMemory = (c, id) => restore(sharingKey(c), id);
  const merge = server.mergeMemories.bind(server);
  server.mergeMemories = (c) => merge(sharingKey(c));

  const settings = server.settings.bind(server);
  server.settings = async () => {
    const res = await settings();
    if (!joins.length) return res;
    return {
      ...res,
      tools: res.tools.map((t) =>
        SHARED_DESCRIPTIONS[t.name] ? { ...t, sharedDescription: SHARED_DESCRIPTIONS[t.name] } : t,
      ),
    };
  };
}

const SHARED_DESCRIPTIONS: Record<string, string> = {
  add_memory:
    '此工具用于新增一条记忆。记忆由此用户的私聊、网页、命令行会话共用，在其中任一会话新增后，其他会话同样可见。',
  update_memory: '此工具用于更新一条记忆，新内容整体替换原内容。',
  delete_memory: '此工具用于删除记忆，一次可删除多条。',
};
