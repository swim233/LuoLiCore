import { ApiError } from './api';
import type { Api } from './api';
import { bus } from './bus';
import { db, defaultTitle } from './db';
import type { MsgInfo } from './db';
import { messageOf } from './store-util';
import { taskFx } from './task-fx';
import type { Conversation, MessageEvent, MsgRow, Segment, TaskRow, TodaySummary } from './types';
import type { ConversationRow } from '../../server/types';

/* 服务给的数据怎么放进 db、再变成总线事件：正式构建（live-source.ts）和开发模式（dev/mock-source.ts）共用这一份。
   - apply*：服务推来的、或接口返回的数据放进 db，发部件在听的事件；
   - openConversation、loadOlder、markRead：按需取数据，用 bindApi 绑定的那个接口。 */

let api: Api | null = null;
/** 数据源启动时绑定它的接口 */
export function bindApi(a: Api) {
  api = a;
}
/** 绑定好的接口（设置的读、改用，见 settings.ts）；数据源还没启动时抛错 */
export function boundApi(): Api {
  if (!api) throw new Error('数据源还没有设置');
  return api;
}
/** 每次整批重置加一：之前发出的请求回来时发现换了批次就丢掉 */
let epoch = 0;
let tokenSeq = 0;
/** 一次最多取多少条消息（和服务的上限一致） */
const maxPage = 1000;

const toConv = (row: ConversationRow): Conversation => ({
  ...row,
  title: row.title || defaultTitle(row.kind),
});

/** 这一批会话是一起放进列表的：800 毫秒内不放进场动画 */
function markBulk(ids: Iterable<string>) {
  const bulk = new Set(ids);
  db.bulk = bulk;
  setTimeout(() => bulk.clear(), 800);
}

/** 会话列表与数据统计整批换掉（第一次连上、开发模式切换数据；任务清空，取到了另外放，见 applyTasks）。preloaded：同时放进去的会话消息 */
export function applyReset(
  rows: ConversationRow[],
  today: TodaySummary,
  preloaded: { id: string; rows: MsgRow[]; segs: Segment[] }[] = [],
) {
  epoch++;
  db.reset();
  db.setConversations(rows.map(toConv));
  db.today = today;
  for (const p of preloaded) preload(p.id, p.rows, p.segs);
  markBulk(rows.map((r) => r.id));
  bus.emit('data:reset', {});
  historyAsked = '';
  ensureHistory();
  bus.emit('today:update');
  taskFx.asReplay(() => bus.emit('tasks:update'));
}

/** 这一行比 db 里已有的旧：最后一条消息更靠前，或者最后一条一样但已读位置、消息数、段数更小 */
function isStale(prev: Conversation, row: ConversationRow): boolean {
  const a = prev.last?.seq ?? 0;
  const b = row.last?.seq ?? 0;
  if (a !== b) return b < a;
  return row.readSeq < prev.readSeq || row.messages < prev.messages || row.segments < prev.segments;
}

/** 正看着某个会话的时间线（Timeline.tsx 挂着时登记）：这一行带来的新消息，是不是一来就算读过了 */
type Watcher = (row: ConversationRow) => boolean;
const watchers = new Set<Watcher>();
export function watchRead(watcher: Watcher): () => void {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}

/**
 * 会话列表里的一行变了（新建、改名、切段、新消息、已读……）：整行替换。
 * 接口返回的行（标已读的响应、打开会话时的详情）可能比之后经 SSE 推来的行更晚到，所以比已有的旧的不收；
 * force：就是要换成这一行（标已读失败，还原）。
 * 原来没有未读、正看着的会话来了新消息：直接按读过的放进去，未读数不会先冒出来、等时间线推到底再清掉
 */
export function applyRow(row: ConversationRow, force = false) {
  const prev = db.conv(row.id);
  if (prev && !force && isStale(prev, row)) return;
  const seen =
    !force && prev?.unread === 0 && row.unread > 0 && [...watchers].some((w) => w(row))
      ? row.last?.seq
      : undefined;
  if (seen !== undefined) saveRead(toConv(row), seen);
  const conv = toConv(seen === undefined ? row : { ...row, readSeq: seen, unread: 0 });
  db.upsert(conv);
  if (!prev) {
    bus.emit('conv:add', { conv });
    return;
  }
  bus.emit('conv:update', { id: conv.id });
  if (prev.title !== conv.title) bus.emit('conv:rename', { id: conv.id });
  if (prev.unread !== conv.unread) bus.emit('unread', { convId: conv.id });
  if (prev.memories !== conv.memories || prev.sharedMemory !== conv.sharedMemory) {
    bus.emit('memory:update', { convId: conv.id });
  }
  // 切了新段：段不单独推，打开着的会话重新取一次
  if (prev.segments !== conv.segments && db.msgInfo.has(conv.id)) void refreshSegments(conv.id);
}

/**
 * 服务刚建好的网页会话（对话的响应里先告诉了），列表还没有这一行（SSE 还没推来，不通、被缓冲时更不会来）：
 * 先放一行占位，对话好立刻切过去。消息、段、完整的这一行由 openConversation 取；SSE 推来的行、取到的行都整行换掉它。
 * title 是临时标题：已经有这一行时不动它，不会把生成好的标题换回去
 */
export function ensureConversation(id: string, title?: string) {
  if (db.conv(id)) return;
  const now = new Date().toISOString();
  applyRow({
    id,
    platform: 'web',
    kind: 'web',
    title,
    createdAt: now,
    lastAt: now,
    messages: 0,
    segments: 0,
    unread: 0,
    readSeq: 0,
    memories: 0,
  });
}

/**
 * SSE 的 memory 事件（一个会话的记忆变了，count 是此刻的条数）：只改这个会话行里的条数，发 memory:update。
 * 不走 applyRow：条数变了不该让列表放「会话有变化」的动画；记忆列表另由 memory.ts 管
 */
export function applyMemoryCount(convId: string, count: number) {
  const prev = db.conv(convId);
  if (!prev || prev.memories === count) return;
  db.upsert({ ...prev, memories: count });
  bus.emit('memory:update', { convId });
}

/**
 * 哪些会话用合并后的那份记忆变了（ADR-0042）：事件不带内容，也不另推会话行。只换各行的条数和 sharedMemory，
 * 不走 applyRow（列表不放「会话有变化」的动画）；取不到就算了，下次重连补上
 */
export async function refreshMemoryRows() {
  if (!api) return;
  const myEpoch = epoch;
  let rows: ConversationRow[];
  try {
    rows = (await api.conversations()).conversations;
  } catch {
    return;
  }
  if (myEpoch !== epoch) return;
  for (const row of rows) {
    const prev = db.conv(row.id);
    if (!prev) continue;
    if (prev.memories === row.memories && prev.sharedMemory === row.sharedMemory) continue;
    const next = { ...prev, memories: row.memories };
    if (row.sharedMemory) next.sharedMemory = true;
    else delete next.sharedMemory;
    db.upsert(next);
    bus.emit('memory:update', { convId: row.id });
  }
}

const sameRow = (a: Conversation, b: ConversationRow) =>
  a.title === (b.title || defaultTitle(b.kind)) &&
  a.kind === b.kind &&
  a.lastAt === b.lastAt &&
  a.messages === b.messages &&
  a.segments === b.segments &&
  a.unread === b.unread &&
  a.readSeq === b.readSeq &&
  a.memories === b.memories &&
  a.sharedMemory === b.sharedMemory &&
  a.last?.seq === b.last?.seq &&
  // 最后一条没换、它的样子变了（编辑过、事件的标题生成好了），或换了头像
  a.last?.text === b.last?.text &&
  a.last?.author === b.last?.author &&
  a.last?.title === b.last?.title &&
  a.avatar === b.avatar;

/**
 * 连上了（每次 hello，这时这条连接的实时事件一个还没处理）：记下取到过消息的各个会话手上最后一条的序号，补取按它算缺多少。
 * 之后实时推来的消息接在末尾，补取那一刻的最后一条已经在缺的那一段后面了。上一次还没补上的，仍按上一次的算
 */
export function markGaps() {
  for (const [convId, info] of db.msgInfo) {
    if (info.state !== 'ready') continue;
    info.gap = { from: info.gap?.from ?? db.msgs(convId).at(-1)?.seq ?? 0 };
  }
}

/**
 * 断线后重新连上：会话列表与数据统计换成服务现在的，但已经取到的消息、段和打开着的时间线都留着（阅读位置不丢）：
 * - 会话行逐行比，变了的才发事件；服务里没有了的会话拿掉；
 * - 取过消息的会话补取：断线期间新来的消息按序号并进去，最近一页里被编辑过的消息就地更新；
 *   缺的消息太多（超过 1000 条）接不上时，丢掉重新取
 */
export function applyResync(rows: ConversationRow[], today: TodaySummary) {
  const ids = new Set(rows.map((r) => r.id));
  for (const c of [...db.conversations]) if (!ids.has(c.id)) applyRemoved(c.id);
  // 列表在连不上时是收起的，连上后各行一起回来，不放进场动画
  markBulk(ids);
  for (const row of rows) {
    const prev = db.conv(row.id);
    if (!prev || !sameRow(prev, row)) applyRow(row);
  }
  historyAsked = '';
  putToday(today);
  for (const id of [...db.msgInfo.keys()]) void catchUp(id);
}

/** 丢掉一个会话已取到的消息，让打开着的时间线重新取 */
function dropMessages(convId: string) {
  db.msgInfo.delete(convId);
  db.messages.delete(convId);
  bus.emit('conv:messages', { convId });
}

/** 重新连上之后，补取一个会话断线期间的变化（见 applyResync） */
async function catchUp(convId: string) {
  const info = db.msgInfo.get(convId);
  const conv = db.conv(convId);
  if (!api || !info || !conv) return;
  if (info.state === 'error') {
    // 断线时取失败的：丢掉，时间线重新取
    dropMessages(convId);
    return;
  }
  if (info.state !== 'ready') return;
  const { gap } = info;
  const lastKnown = gap?.from ?? db.msgs(convId).at(-1)?.seq ?? 0;
  const need = (conv.last?.seq ?? 0) - lastKnown;
  if (need > maxPage) {
    dropMessages(convId);
    return;
  }
  const myEpoch = epoch;
  try {
    const page = await api.messages(convId, { limit: Math.max(200, need) });
    if (myEpoch !== epoch || db.msgInfo.get(convId) !== info) return;
    for (const m of page.messages) upsertRow(convId, m);
    if (info.gap === gap) delete info.gap;
    bus.emit('conv:messages', { convId });
  } catch {
    /* 下次重连再补；已取到的照常显示 */
  }
}

/** 一条消息写入（按序号插入）或被编辑（就地更新） */
export function applyMessage({ conversationId: id, message, edited }: MessageEvent) {
  const info = db.msgInfo.get(id);
  let changed = false;
  if (info?.state === 'loading') info.pending.push(message);
  else if (info?.state === 'ready') changed = upsertRow(id, message);
  if (!edited) bus.emit('message', { convId: id, row: message, trigger: message.role === 'user' });
  else if (changed) bus.emit('conv:messages', { convId: id });
}

/* ---------- 今天的汇总 ----------
   没有序号可比，按先后判断：推来的按收到的时候排，接口取的按发请求的时候排，排在前面的不盖掉后面的。
   接口那份可能是那次调用记完以前算的，盖掉之后推来的那份，数会往回退 */
let todayOrder = 0;
let newestToday: { order: number; value: TodaySummary } | null = null;
/** 记下排在最后的那份，返回它 */
function latestToday(order: number, value: TodaySummary): TodaySummary {
  if (!newestToday || order > newestToday.order) newestToday = { order, value };
  return newestToday.value;
}
/**
 * 向接口取「今天」的请求发出以前调用。返回的函数在要用取到的那份时调用（不是在它到的时候：之后还可能有推来的），
 * 给出该用的那份：发请求以后推来过、或后发的请求已经用上了，就是那一份
 */
export function beginTodayRequest(): (fetched: TodaySummary) => TodaySummary {
  const order = ++todayOrder;
  return (fetched) => latestToday(order, fetched);
}
function putToday(t: TodaySummary) {
  db.today = t;
  bus.emit('today:update');
  ensureHistory();
}
/** 服务推来的「今天」 */
export function applyToday(t: TodaySummary) {
  putToday(latestToday(++todayOrder, t));
}

/* ---------- 过去各天的汇总 ----------
   连上以后取一次；今天那份的日期、时区、0 点以前的调用次数和手上的历史对不上时重新取，新的到之前旧的照用。
   同一组对不上的值只试一次，取失败了等重试、重连，或者这组值又变了。请求在路上时重连过的，它失败不算数，马上再取 */
let historyAsked = '';
let historyLoading = false;
const historyKey = (t: { date: string; timeZone: string; callsBeforeToday: number }) =>
  `${t.date}|${t.timeZone}|${t.callsBeforeToday}`;
function ensureHistory() {
  const t = db.today;
  if (!api || !t || historyLoading) return;
  const want = historyKey(t);
  if (db.history && !db.historyFailed && historyKey(db.history) === want) return;
  if (want === historyAsked) return;
  void loadHistory();
}

/** 取历史（读取失败时的「重试」也走这里） */
export async function loadHistory() {
  if (!api || !db.today || historyLoading) return;
  historyAsked = historyKey(db.today);
  historyLoading = true;
  if (db.historyFailed) {
    /* 重试：旧的不再拿来垫，读到新的以前照「正在取」画 */
    db.historyFailed = false;
    db.history = null;
    bus.emit('history:update');
  }
  const myEpoch = epoch;
  let ok = false;
  try {
    const h = await api.statsHistory();
    if (myEpoch !== epoch) return;
    db.history = h;
    ok = true;
  } catch {
    if (myEpoch !== epoch) return;
    /* historyAsked 空了：请求在路上时重连过（applyResync 清的它，那时还在取、没有重取），下面照重连再取 */
    if (historyAsked !== '') db.historyFailed = true;
  } finally {
    historyLoading = false;
    /* 中途整批换过数据：这一次的结果不要，按新的数据再取 */
    if (myEpoch !== epoch) ensureHistory();
  }
  bus.emit('history:update');
  /* 取的时候今天那份又变了、或重连过：再对一次 */
  if (ok || historyAsked === '') ensureHistory();
}

/** 这一行比 db 里已有的旧：接口返回的和 SSE 推来的先后不一定。结束了的不会回到进行中，到点次数只增不减 */
function isStaleTask(prev: TaskRow, row: TaskRow): boolean {
  if (prev.status !== 'active') return row.status === 'active';
  return row.status === 'active' && row.dueCount < prev.dueCount;
}
/** 整批换成这些任务：每行比已有的旧就不收；取任务的期间刚建好的（事件先到了）、还没在这批里的进行中的任务留着 */
function putTasks(rows: TaskRow[]) {
  const next = new Map<number, TaskRow>();
  for (const row of rows) {
    const prev = db.tasks.get(row.id);
    next.set(row.id, prev && isStaleTask(prev, row) ? prev : row);
  }
  for (const [id, t] of db.tasks) if (!next.has(id) && t.status === 'active') next.set(id, t);
  db.tasks = next;
}
/** 任务整批换了（连上、重连后重新取到的）：取任务的状态也成了「取到了」 */
export function applyTasks(rows: TaskRow[]) {
  putTasks(rows);
  db.taskLoad = { state: 'ready' };
  // 整批换的变化算按现场补发的：「任务」卡片不为它放换字的动画（model/task-fx.ts）
  taskFx.asReplay(() => bus.emit('tasks:update'));
}
/** 取任务失败：只有任务部件和全屏会话头部的任务数受影响（见 Db.taskLoad）。已经取到的任务留在 db 里，但界面不再显示它们 */
export function applyTasksError(e: unknown) {
  db.taskLoad = {
    state: 'error',
    status: e instanceof ApiError ? e.status : 0,
    message: messageOf(e),
  };
  bus.emit('tasks:update');
}
/** 一个任务新建了或变了（到点、完成、取消）：整行替换；接口返回的行可能比 SSE 推来的晚到，旧的不收。
    上次取任务失败了（版本旧、没取到），来了任务事件说明服务能给了：再取一次 */
export function applyTask(row: TaskRow) {
  if (db.taskLoad.state === 'error') {
    void refreshTasks();
    return;
  }
  const prev = db.tasks.get(row.id);
  if (prev && isStaleTask(prev, row)) return;
  db.tasks.set(row.id, row);
  bus.emit('tasks:update');
}

/** 重新取任务。失败时：silent 就留着已经取到的，不改状态（取消碰上 409 时顺带刷新）；否则标成取任务失败 */
export async function refreshTasks(silent = false) {
  if (!api) return;
  const myEpoch = epoch;
  try {
    const { tasks } = await api.tasks();
    if (myEpoch === epoch) applyTasks(tasks);
  } catch (e) {
    if (myEpoch === epoch && !silent) applyTasksError(e);
  }
}

/** 取消一个任务：成功了这一行换成取消后的样子（SSE 的 task 事件也会推一次，同样的行不要紧）；失败时抛错，说明原因。
    已经结束了（409）、没有这个任务（404）说明这边的数据旧了，重新取一次 */
export async function cancelTask(id: number) {
  if (!api) throw new Error('数据源还没有设置');
  try {
    applyTask(await api.cancelTask(id));
  } catch (e) {
    if (e instanceof ApiError && (e.status === 409 || e.status === 404)) void refreshTasks(true);
    throw e;
  }
}

/** 会话没了（开发模式的演示里换成无网页对话的数据；断线重连后对账，发现服务里已经没有这个会话） */
export function applyRemoved(id: string) {
  db.remove(id);
  bus.emit('conv:remove', { id });
}

/** 直接放进一个会话的全部消息（开发模式里网页会话的历史，网页会话一建好就要读） */
function preload(convId: string, rows: MsgRow[], segs: Segment[]) {
  db.messages.set(convId, [...rows]);
  db.segments.set(convId, segs);
  db.msgInfo.set(convId, {
    state: 'ready',
    hasMore: false,
    older: 'idle',
    pending: [],
    token: ++tokenSeq,
  });
}

/**
 * 按序号放进已取到的消息：同一条（id 相同）就地替换，新的按序号插进去。手上的必须是连着的一段：比最早那条还早、
 * 更早的又没取完的不放（放进去它就成了最早那条，往上翻从它往前取，中间那段就缺了），翻到时取到的就是改过的。
 * 往上翻的那一批正在路上时，没放的记下：那一批可能是改动前读的。返回放没放进来
 */
function upsertRow(convId: string, message: MsgRow): boolean {
  const info = db.msgInfo.get(convId);
  let rows = db.messages.get(convId);
  if (!rows) db.messages.set(convId, (rows = []));
  const i = rows.findIndex((r) => r.id === message.id);
  if (i >= 0) {
    rows[i] = message;
    return true;
  }
  if (info?.hasMore && rows[0] && message.seq < rows[0].seq) {
    if (info.older === 'loading') info.pending.push(message);
    return false;
  }
  let pos = rows.length;
  while (pos > 0 && rows[pos - 1].seq > message.seq) pos--;
  rows.splice(pos, 0, message);
  return true;
}

/** 在路上时记下的，取到的那一批放好以后逐条放进去 */
function putPending(convId: string, info: MsgInfo) {
  for (const m of info.pending.splice(0)) upsertRow(convId, m);
}

/** 打开一个会话：取最近一批消息和全部段；有未读时一次取到已读位置之后的第一条消息（最多 1000 条）。已经取到或在取就什么也不做 */
export async function openConversation(convId: string) {
  const conv = db.conv(convId);
  if (!api || !conv) return;
  const cur = db.msgInfo.get(convId);
  if (cur && (cur.state === 'ready' || cur.state === 'loading')) {
    // 取到的最早一条已经在已读位置之后，说明已读位置之后的第一条消息还在更早的地方；
    // 一次能取到它（不超过上限）才重新取，超过上限的重新取也没用
    const first = db.msgs(convId)[0];
    const need = (conv.last?.seq ?? 0) - conv.readSeq + 1;
    const farUnread =
      cur.state === 'ready' &&
      cur.hasMore &&
      conv.unread > 0 &&
      first !== undefined &&
      first.seq > conv.readSeq &&
      need <= maxPage;
    if (!farUnread) return;
    db.messages.delete(convId);
  }
  const info: MsgInfo = {
    state: 'loading',
    hasMore: false,
    older: 'idle',
    pending: [],
    token: ++tokenSeq,
  };
  db.msgInfo.set(convId, info);
  bus.emit('conv:messages', { convId });
  const myEpoch = epoch;
  try {
    const last = conv.last?.seq ?? 0;
    const need = conv.unread > 0 ? last - conv.readSeq + 1 : 0;
    const limit = Math.min(maxPage, Math.max(200, need));
    const [detail, page] = await Promise.all([
      api.conversation(convId),
      api.messages(convId, { limit }),
    ]);
    if (myEpoch !== epoch || db.msgInfo.get(convId) !== info) return;
    db.messages.set(convId, [...page.messages]);
    db.segments.set(convId, detail.segments);
    info.hasMore = page.hasMore;
    info.state = 'ready';
    putPending(convId, info);
    applyRow(detail.conversation);
  } catch (e) {
    if (myEpoch !== epoch || db.msgInfo.get(convId) !== info) return;
    info.state = 'error';
    info.error = messageOf(e);
    info.pending = [];
  }
  bus.emit('conv:messages', { convId });
}

/** 往上翻：取比已经取到的最早一条更早的一批（200 条），插在上面。manual：用户点了重试 */
export async function loadOlder(convId: string, manual = false) {
  const info = db.msgInfo.get(convId);
  const first = db.msgs(convId)[0];
  if (!api || !info || info.state !== 'ready' || !info.hasMore || !first) return;
  if (info.older === 'loading' || (info.older === 'error' && !manual)) return;
  info.older = 'loading';
  bus.emit('conv:messages', { convId });
  const myEpoch = epoch;
  try {
    const page = await api.messages(convId, { before: first.seq, limit: 200 });
    if (myEpoch !== epoch || db.msgInfo.get(convId) !== info) return;
    const rows = db.msgs(convId);
    const have = new Set(rows.map((r) => r.id));
    db.messages.set(convId, [...page.messages.filter((m) => !have.has(m.id)), ...rows]);
    info.hasMore = page.hasMore;
    info.older = 'idle';
    putPending(convId, info);
  } catch {
    if (myEpoch !== epoch || db.msgInfo.get(convId) !== info) return;
    info.older = 'error';
    // 重试时取到的就是新的
    info.pending = [];
  }
  bus.emit('conv:messages', { convId });
}

/** 重新取一个会话的全部段（会话行里的段数变了） */
async function refreshSegments(convId: string) {
  if (!api) return;
  const myEpoch = epoch;
  try {
    const detail = await api.conversation(convId);
    if (myEpoch !== epoch || !db.conv(convId)) return;
    db.segments.set(convId, detail.segments);
    bus.emit('conv:messages', { convId });
  } catch {
    /* 下次打开时会重新取 */
  }
}

/** 标已读失败以后隔这么久再试 */
const READ_RETRY_MS = 3000;
/** 正在标（或刚失败、还没到再试的时候）的：会话 id → 标到第几条 */
const marking = new Map<string, number>();
/** 已经看到了这个会话的第 seq 条：先在本地清零，再告诉服务 */
export function markRead(convId: string, seq: number) {
  const conv = db.conv(convId);
  if (!api || !conv) return;
  if (seq <= conv.readSeq || (marking.get(convId) ?? -1) >= seq) return;
  saveRead(conv, seq);
  if (seq >= (conv.last?.seq ?? 0)) applyRow({ ...conv, readSeq: seq, unread: 0 });
}

/** 把已读位置告诉服务；服务返回的行是准的。失败就把这一行还原成 before（标已读以前的样子），隔一会儿让时间线再查一次：
    还原本身就会让时间线重画、再来标，马上放行的话会不停地重发，未读数跟着闪 */
function saveRead(before: Conversation, seq: number) {
  if (!api) return;
  const convId = before.id;
  marking.set(convId, seq);
  const release = () => {
    if (marking.get(convId) === seq) marking.delete(convId);
  };
  api
    .markRead(convId, seq)
    .then((row) => {
      release();
      applyRow(row);
    })
    .catch(() => {
      const now = db.conv(convId);
      if (now && now.readSeq === seq) applyRow(before, true);
      setTimeout(() => {
        release();
        bus.emit('conv:messages', { convId });
      }, READ_RETRY_MS);
    });
}

/** 页面里已经取到的这个会话最近的 n 条消息（同步读，不向服务取）；这个会话的消息还没取到过时返回 null */
export function cachedRecentMessages(convId: string, n: number): MsgRow[] | null {
  return db.msgInfo.get(convId)?.state === 'ready' ? db.msgs(convId).slice(-n) : null;
}

/** 一个会话最近的 n 条消息（「此刻」里一个会话开头的几行）：已经取到的直接用，没有就向服务取；取不到是空的。
    fresh：一定向服务取（断开期间可能有新消息，已经取到的不是最新的）。
    要在页面里已经有缓存时马上拿到（不等一个微任务），先调 cachedRecentMessages */
export async function recentMessages(convId: string, n: number, fresh = false): Promise<MsgRow[]> {
  const cached = cachedRecentMessages(convId, n);
  if (cached && !fresh) return cached;
  return (await fetchRecentMessages(convId, n)) ?? cached ?? [];
}

/** 向服务取这个会话最近的 n 条消息；取不到是 null */
export async function fetchRecentMessages(convId: string, n: number): Promise<MsgRow[] | null> {
  if (!api) return null;
  try {
    return (await api.messages(convId, { limit: n })).messages;
  } catch {
    return null;
  }
}

/** 重新取数据统计 */
export async function refreshToday() {
  if (!api) return;
  const myEpoch = epoch;
  const settle = beginTodayRequest();
  try {
    const t = await api.today();
    if (myEpoch === epoch) putToday(settle(t));
  } catch {
    /* 连不上时由数据源的连接状态提示 */
  }
}
