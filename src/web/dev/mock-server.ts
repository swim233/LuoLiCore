import { WEB_AUTHOR } from './demo-state';
import { pad2, startOfDay, uid } from '@luoli/ui/util';
import { mockWorkers, rowOf } from './mock-worker-store';
import { ApiError } from '../model/api';
import type { Api } from '../model/api';
import { defaultTitle } from '../model/db';
import { textOf } from '../model/parts';
import type { NewCall, NewMessage } from '../model/source';
import type {
  ApiSegment,
  ConvKind,
  ImagePart,
  ImageInfo,
  MessageEvent,
  ModelCall,
  MsgRow,
  TaskBrief,
  TaskMonitor,
  TaskRow,
  TodaySummary,
} from '../model/types';
import type {
  AvatarEvent,
  AvatarsResponse,
  ConversationRow,
  EmbeddingTestResponse,
  GroupCard,
  HistoryStatusResponse,
  ImageDetail,
  PersonCard,
  MemoriesResponse,
  Memory,
  MemoryClearResponse,
  MemoryDeleteResponse,
  MemoryEvent,
  MemoryMergeEndEvent,
  MemoryMergeStartEvent,
  MemoryMergeStartResponse,
  MemoryUndoResponse,
  PromptItem,
  PromptsResponse,
  SettingValue,
  ModelSourcesStatus,
  SettingsEvent,
  SettingsKeptDeleteResponse,
  SettingsPatchResponse,
  SettingsProbeRequest,
  SettingsProbeResponse,
  SettingsResponse,
  LogsQuery,
  TelegramGroupsResponse,
  TelegramUsersResponse,
  WorkerRow,
} from '../../server/types';
import { devUi } from './demo-state';
import { MockDetail } from './mock-detail';
import { queryLogs } from './mock-logs';
import { MockMemory } from './mock-memory';
import { MockPrompts } from './mock-prompts';
import { MockSettings } from './mock-settings';
import { picName } from './mock-pics';
import { lateAvatars, mockTelegramGroups, mockTelegramUsers } from './mock-users';
import { applyTodayPreset } from './today-preset';
import { historyParam, mockHistory, skewHistory, skewParam, skewToday } from './stats-preset';

/* 模拟的洛璃服务：开发模式里「服务端」的数据都在这里，结构和接口返回的一样（ConversationRow、ApiMessage、ApiSegment、TodaySummary）。
   实现和真实的服务同一个 Api 接口，所以客户端取数据、翻页、标记已读走的是和正式构建同一份代码；
   写入（演示的模拟 bot、种子数据、网页对话）之后，像真实的服务那样把变化推给客户端（hooks）。
   消息分批取、未读按已读位置算（见 countsUnread）、数据统计按本机今天算，都和服务一致。 */

interface MockConv {
  id: string;
  platform: string;
  kind: ConvKind;
  title?: string;
  platformConversationId?: string;
  createdAt: string;
  msgs: MsgRow[];
  segs: ApiSegment[];
  nextSeq: number;
  readSeq: number;
}
interface MockHooks {
  worker(row: WorkerRow): void;
  conversation(row: ConversationRow): void;
  message(ev: MessageEvent): void;
  today(t: TodaySummary): void;
  task(row: TaskRow): void;
  removed(id: string): void;
  settings(ev: SettingsEvent): void;
  modelSources(ev: ModelSourcesStatus): void;
  prompts(item: PromptItem): void;
  memory(ev: MemoryEvent): void;
  mergeStart(ev: MemoryMergeStartEvent): void;
  mergeEnd(ev: MemoryMergeEndEvent): void;
  avatar(ev: AvatarEvent): void;
}

/** 模拟的网络延迟：能看到「加载中」 */
const LATENCY = 160;
const delay = (ms = LATENCY) => new Promise<void>((res) => setTimeout(res, ms));
const PREVIEW_CHARS = 80;

/** 开发模式里的图：现画的 SVG，地址和真的一样是 /api/files/<名字>（取文件的模拟接口在 files-plugin.ts，名字里带着画什么，见 mock-pics.ts） */
export function svgImage(img: ImagePart): ImageInfo {
  const d = img.demo ?? { h1: 230, h2: 40, label: '图片', w: 1280, h: 960 };
  const name = picName({
    kind: d.kind ?? 'grad',
    h1: d.h1,
    h2: d.h2,
    w: d.w,
    h: d.h,
    label: d.label,
  });
  return { src: `/api/files/${name}`, width: d.w, height: d.h };
}

/** 工具结果的文字：开头是摘要，补到大约 chars 个字符 */
export function toolBody(summary: string, chars: number): string {
  const filler =
    '页面正文的一段内容，这里是模拟的工具结果，用来看长结果在时间线里怎么折叠、怎么截短。';
  let s = summary + '\n\n';
  while (s.length < chars) s += filler;
  return s.slice(0, Math.max(chars, summary.length));
}

/* ---------- 任务：和服务的 describeSchedule、nextDue 同一种说法（时间按这台机器的时区，开发模式里它就是「服务器」） ---------- */
/** 模拟的任务编号（ADR-0019）：`#` 加 6 位小写十六进制，由 id 算出来，同一个 id 每次一样 */
function mockRef(id: number): string {
  return `#${((Math.imul(id, 0x9e3779b1) >>> 8) & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** 事件的 metadata 里存的编号不带 #（同真实的服务），任务一行里的 ref 带 # */
const rawRef = (ref: string) => ref.replace(/^#/, '');

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const mdOf = (d: Date) => `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const stampOf = (ms: number) =>
  `${mdOf(new Date(ms))} ${pad2(new Date(ms).getHours())}:${pad2(new Date(ms).getMinutes())}`;
/** 定时任务处理方式为自行决定时的那几个字（服务里是 modeText('decide')，TaskRow 的 modeText 带它；监听任务的在 monitor.facts 里） */
export const DECIDE_TEXT = '自行决定';
function describeSchedule(s: TaskRow['schedule']): string {
  if (s.kind === 'once') return '一次性';
  // 监听任务：真实的服务给的是带服务、接口名称的一行（monitor.line）；addTask 用它，这里只是没有它时的说法
  if (s.kind === 'monitor') return '监听任务';
  const base =
    s.kind === 'daily'
      ? `每天 ${s.time}`
      : s.kind === 'weekdays'
        ? `每个工作日 ${s.time}`
        : s.kind === 'weekly'
          ? `每周${WEEK[s.weekday % 7]} ${s.time}`
          : `每月 ${s.day} 号 ${s.time}`;
  return s.until ? `${base}，到 ${mdOf(new Date(s.until))} 为止` : base;
}
/** 在 after 之后第一次到点；一次性的 at 已经过了、周期的过了截止时没有 */
function nextDue(s: TaskRow['schedule'], after: number): number | undefined {
  if (s.kind === 'once') return Date.parse(s.at) > after ? Date.parse(s.at) : undefined;
  if (s.kind === 'monitor') return undefined;
  const [hh, mm] = s.time.split(':').map(Number);
  const until = s.until ? Date.parse(s.until) : Infinity;
  const base = new Date(after);
  for (let i = 0; i <= 400; i++) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
    const wd = day.getDay() === 0 ? 7 : day.getDay();
    const last = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
    const hit =
      s.kind === 'daily' ||
      (s.kind === 'weekdays' && wd <= 5) ||
      (s.kind === 'weekly' && wd === s.weekday) ||
      (s.kind === 'monthly' && day.getDate() === Math.min(s.day, last));
    if (!hit) continue;
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hh, mm).getTime();
    if (t <= after) continue;
    return t > until ? undefined : t;
  }
  return undefined;
}
interface NewMockTask {
  convId: string;
  action: string;
  /** 生成的标题；任务内容本来就短的不给 */
  title?: string;
  schedule: TaskRow['schedule'];
  by: { id?: string; name: string };
  createdAt?: number;
  /** 不给时按 schedule 算下次到点；给了就是这个状态（种子数据里已经结束的任务） */
  state?: Partial<Pick<TaskRow, 'status' | 'nextDueAt' | 'lastDueAt' | 'dueCount' | 'endedAt'>>;
  /** 监听任务：服务给的描述、写成人话的行与几行、检查的状态（schedule 写 { kind: 'monitor', monitor: 描述 }） */
  monitor?: TaskMonitor;
}
const THIRTY_DAYS = 30 * 864e5;

class MockServer implements Api {
  private convs = new Map<string, MockConv>();
  private taskMap = new Map<number, TaskRow>();
  private taskSeq = 0;
  private calls: ModelCall[] = [];
  hooks: MockHooks | null = null;
  /** true：写入不推事件（灌种子数据时） */
  silent = false;
  private queue: (() => void)[] | null = null;
  private queuedRows = new Set<string>();
  private unreadPlan = new Map<string, number>();
  /** 头像：平台 → 平台里的 id → 地址（演示里是现画的 data: 地址）；会话的头像按它和 platformConversationId 对出来 */
  private avatarMap: Record<string, Record<string, string>> = {};

  constructor() {
    mockWorkers.onPush = (row) => this.fire(() => this.hooks!.worker(row));
  }

  /* ---------- 推事件 ---------- */
  private fire(fn: () => void) {
    if (this.silent || !this.hooks) return;
    if (this.queue) this.queue.push(fn);
    else fn();
  }
  /** 里面的写入攒着，结束时一次推出去（同一个会话的行只推最后一次）：一个会话刚建出来时带着段，别推半成品 */
  batch(fn: () => void) {
    if (this.queue) return fn();
    this.queue = [];
    this.queuedRows.clear();
    try {
      fn();
    } finally {
      const q = this.queue;
      this.queue = null;
      this.queuedRows.clear();
      for (const f of q) f();
    }
  }
  private pushRow(id: string) {
    if (this.queue) {
      if (this.queuedRows.has(id)) return;
      this.queuedRows.add(id);
    }
    this.fire(() => {
      if (this.convs.has(id)) this.hooks!.conversation(this.rowOf(id));
    });
  }

  /* ---------- 写入 ---------- */
  has(id: string) {
    return this.convs.has(id);
  }
  conv(id: string) {
    return this.convs.get(id);
  }
  all() {
    return [...this.convs.values()];
  }
  addConv({
    platform,
    kind,
    title,
    chatId,
    at = Date.now(),
    id,
  }: {
    platform: string;
    kind: ConvKind;
    title?: string;
    chatId?: string;
    at?: number;
    id?: string;
  }) {
    const c: MockConv = {
      id: id || uid('conv'),
      platform,
      kind,
      title,
      platformConversationId: chatId,
      createdAt: new Date(at).toISOString(),
      msgs: [],
      segs: [],
      nextSeq: 1,
      readSeq: 0,
    };
    this.convs.set(c.id, c);
    this.pushRow(c.id);
    return c;
  }
  removeConv(id: string) {
    if (!this.convs.delete(id)) return;
    this.fire(() => this.hooks!.removed(id));
  }
  setTitle(id: string, title: string) {
    const c = this.convs.get(id);
    if (!c) return;
    c.title = title;
    this.pushRow(id);
  }
  addSeg(
    convId: string,
    reason: ApiSegment['startReason'],
    at: number,
    summary: string | null,
    startedBy?: ApiSegment['startedBy'],
  ): ApiSegment {
    const c = this.convs.get(convId)!;
    const seg: ApiSegment = {
      startSeq: c.nextSeq,
      startReason: reason,
      conversationTitle: c.title,
      ...(summary ? { priorSummary: summary } : {}),
      ...(startedBy ? { startedBy } : {}),
      createdAt: new Date(at).toISOString(),
    };
    c.segs.push(seg);
    this.pushRow(convId);
    return seg;
  }
  /** 预留一个序号（回复开始时，和 core 一样）：回复写入时用它，生成期间写入的消息排在回复后面 */
  reserve(convId: string): number {
    return this.convs.get(convId)!.nextSeq++;
  }
  addMsg(convId: string, m: NewMessage & { workerRef?: string }, seq?: number): MsgRow | null {
    const c = this.convs.get(convId);
    if (!c) return null;
    const id = m.id ?? uid('msg');
    const createdAt = new Date(m.at ?? Date.now()).toISOString();
    const message = {
      id,
      role: m.role,
      parts: m.parts,
      metadata: {
        createdAt,
        ...(m.role === 'user' && m.author ? { author: m.author } : {}),
        ...(m.event ? { event: m.event } : {}),
        ...(m.meta?.aborted ? { aborted: true as const } : {}),
        ...(m.meta?.failed ? { failed: true as const } : {}),
        ...(m.meta?.usage ? { usage: m.meta.usage } : {}),
        ...(m.meta?.reasoningMs ? { reasoningMs: m.meta.reasoningMs } : {}),
        ...(m.meta?.forward ? { forward: m.meta.forward } : {}),
        ...(m.meta?.replyTo ? { replyTo: m.meta.replyTo } : {}),
        ...(m.meta?.stickers ? { stickers: m.meta.stickers } : {}),
      },
    } as MsgRow['message'];
    const row: MsgRow = {
      seq: seq ?? c.nextSeq++,
      id,
      role: m.role,
      createdAt,
      message,
      tools: m.tools ?? {},
      images: m.images ?? {},
      ...(m.event && 'taskId' in m.event && this.taskMap.has(m.event.taskId)
        ? { task: this.briefOf(this.taskMap.get(m.event.taskId)!) }
        : {}),
      ...(m.workerRef ? { workerRef: m.workerRef } : {}),
      ...(m.workerRef && mockWorkers.get(m.workerRef)?.title
        ? { workerTitle: mockWorkers.get(m.workerRef)!.title }
        : {}),
    };
    // 按序号插入（预留过序号的回复比后来写入的消息序号小）
    let pos = c.msgs.length;
    while (pos > 0 && c.msgs[pos - 1].seq > row.seq) pos--;
    c.msgs.splice(pos, 0, row);
    this.fire(() => {
      this.hooks!.message({ conversationId: convId, message: row, edited: false });
      this.hooks!.conversation(this.rowOf(convId));
    });
    return row;
  }
  /** 把一个会话的最后一条消息移出上下文，已经移出的恢复（演示用）；返回移出以后是不是带着标记 */
  toggleDismissed(convId: string): boolean | undefined {
    const c = this.convs.get(convId);
    const i = c?.msgs.findLastIndex((m) => !m.message.metadata?.event) ?? -1;
    if (!c || i < 0) return undefined;
    const old = c.msgs[i];
    const { dismissed, ...meta } = old.message.metadata!;
    const row = {
      ...old,
      message: {
        ...old.message,
        metadata: dismissed
          ? meta
          : { ...meta, dismissed: { at: new Date().toISOString(), by: { name: WEB_AUTHOR } } },
      },
    } as MsgRow;
    c.msgs[i] = row as (typeof c.msgs)[number];
    this.fire(() => this.hooks!.message({ conversationId: convId, message: row, edited: true }));
    return !dismissed;
  }
  /** 数据统计换了数据档位：按现在的档位把汇总推给客户端（卡片、全屏跟着变） */
  pushToday() {
    this.fire(() => this.hooks!.today(this.todayNow()));
  }
  addCall(row: NewCall) {
    this.calls.push(
      Object.assign({ id: this.calls.length + 1, purpose: 'reply', model: '' }, row) as ModelCall,
    );
    this.fire(() => this.hooks!.today(this.todayNow()));
  }
  /** 算不算未读（和服务一样）：群、私聊是人发的（事件不算），网页会话是洛璃说的，CLI 没有 */
  private countsUnread(c: MockConv, m: MockConv['msgs'][number]) {
    if (c.kind === 'web') return m.role === 'assistant';
    return (
      (c.kind === 'group' || c.kind === 'private') &&
      m.role === 'user' &&
      !m.message.metadata?.event
    );
  }
  /** 灌完种子数据后调用 settle 时，让这个会话最后 n 条是未读（只数算未读的） */
  setUnread(convId: string, n: number) {
    this.unreadPlan.set(convId, n);
  }
  /** 种子数据灌完：现有的每个会话都算看完了（和服务第一次打开 web.db 一样），再按 setUnread 留下几个未读 */
  settle() {
    for (const c of this.convs.values()) {
      c.readSeq = c.msgs.at(-1)?.seq ?? 0;
      const n = this.unreadPlan.get(c.id);
      if (n === undefined || n <= 0) continue;
      const firstUnread = c.msgs.filter((m) => this.countsUnread(c, m)).at(-n);
      if (firstUnread) c.readSeq = firstUnread.seq - 1;
    }
    this.unreadPlan.clear();
  }
  reset() {
    this.convs.clear();
    this.taskMap.clear();
    this.taskSeq = 0;
    this.calls = [];
    this.unreadPlan.clear();
    this.memoryMock.reset();
    mockWorkers.clear();
    this.avatarMap = {};
  }

  /* ---------- 任务 ---------- */
  briefOf(t: TaskRow): TaskBrief {
    return {
      id: t.id,
      ref: t.ref,
      action: t.action,
      ...(t.title ? { title: t.title } : {}),
      scheduleText: t.scheduleText,
    };
  }
  task(id: number) {
    return this.taskMap.get(id);
  }
  /** 这个会话进行中的任务 */
  activeTasks(convId: string) {
    return [...this.taskMap.values()].filter(
      (t) => t.status === 'active' && t.conversation.id === convId,
    );
  }
  /** 接口返回的：进行中的，加上最近 30 天里结束的，按 id 排 */
  taskRows(): TaskRow[] {
    const since = Date.now() - THIRTY_DAYS;
    return [...this.taskMap.values()]
      .filter((t) => t.status === 'active' || Date.parse(t.endedAt ?? '') >= since)
      .sort((a, b) => a.id - b.id);
  }
  private putTask(row: TaskRow) {
    this.taskMap.set(row.id, row);
    this.fire(() => this.hooks!.task(row));
  }
  /** 新建一个任务（工具 create_task 的结果）：进行中，推 task 事件 */
  addTask(n: NewMockTask): TaskRow {
    const c = this.convs.get(n.convId)!;
    const id = ++this.taskSeq;
    const created = n.createdAt ?? Date.now();
    const status = n.state?.status ?? 'active';
    const next =
      status === 'active' ? nextDue(n.schedule, Math.max(created, Date.now())) : undefined;
    const row: TaskRow = {
      id,
      ref: mockRef(id),
      action: n.action,
      ...(n.title ? { title: n.title } : {}),
      scheduleText: n.monitor?.line ?? describeSchedule(n.schedule),
      conversation: {
        id: c.id,
        platform: c.platform,
        kind: c.kind,
        ...(c.title ? { title: c.title } : {}),
      },
      schedule: n.schedule,
      status,
      ...(status === 'active'
        ? { nextDueAt: n.state?.nextDueAt ?? (next ? new Date(next).toISOString() : undefined) }
        : {}),
      // 和真的服务一样：只有处理方式为自行决定的定时任务带这一项，触发回复的、监听任务都没有
      ...(n.schedule.kind !== 'monitor' && n.schedule.mode === 'decide'
        ? { modeText: DECIDE_TEXT }
        : {}),
      ...(n.state?.lastDueAt ? { lastDueAt: n.state.lastDueAt } : {}),
      dueCount: n.state?.dueCount ?? 0,
      requestedBy: n.by,
      createdAt: new Date(created).toISOString(),
      ...(n.state?.endedAt ? { endedAt: n.state.endedAt } : {}),
      ...(n.monitor ? { monitor: n.monitor } : {}),
    };
    this.putTask(row);
    return row;
  }
  /** 事件消息：没有发言人的用户消息，正文是写给模型看的完整句子（只写消息，不改任务）。监听的两种事件正文由调用方给（text） */
  addEvent(
    convId: string,
    taskId: number,
    type: 'task' | 'task-missed' | 'monitor' | 'monitor-failed',
    at = Date.now(),
    text?: string,
  ) {
    const t = this.taskMap.get(taskId);
    if (!t) return null;
    if (type === 'monitor' || type === 'monitor-failed') {
      return this.addMsg(convId, {
        role: 'user',
        parts: [
          {
            type: 'text',
            text: text ?? `${type === 'monitor' ? '监听触发' : '监听失败'}：${t.action}`,
          },
        ],
        event: { type, taskId, ref: rawRef(t.ref) },
        at,
      });
    }
    const who = t.requestedBy.id
      ? `${t.requestedBy.name}（uid ${t.requestedBy.id}）`
      : t.requestedBy.name;
    const kind = t.schedule.kind === 'once' ? '一次性任务' : `周期任务（${t.scheduleText}）`;
    const due = t.lastDueAt ? stampOf(Date.parse(t.lastDueAt)) : stampOf(at);
    // 周期任务超时以后：还有下一次就写下次触发的时间，已经过了截止日期就写任务结束
    const nextAt = nextDue(t.schedule, at);
    const after = nextAt ? `下次触发的时间是 ${stampOf(nextAt)}。` : '已过截止日期，任务已结束。';
    const body =
      type === 'task'
        ? `任务触发：${t.action}。由${who}于 ${stampOf(Date.parse(t.createdAt))} 创建，${kind}。`
        : t.schedule.kind === 'once'
          ? `任务超时：${t.action}（原定 ${due} 触发，当时核心服务未运行）。此一次性任务已结束。`
          : `任务超时：${t.action}（${t.scheduleText}；原定 ${due} 触发，当时核心服务未运行）。${after}`;
    return this.addMsg(convId, {
      role: 'user',
      parts: [{ type: 'text', text: body }],
      event: { type, taskId, ref: rawRef(t.ref) },
      at,
    });
  }
  /**
   * 到点（task）：写事件消息，改任务（一次性的完成；周期的下次到点往后挪，到点的次数加一），推 task 事件。
   * 返回事件消息。顺序同真实的服务：事件消息先写，任务的新样子接着推。
   * 监听任务：monitor（查到了新的）写事件，到点的次数加一、上次检查和上次查通换成现在、不再是查不到。
   * 监听任务没有下次到点，一直进行中
   */
  fireTask(taskId: number, type: 'task' | 'monitor', text?: string): MsgRow | null {
    const t = this.taskMap.get(taskId);
    if (!t || t.status !== 'active') return null;
    const now = Date.now();
    if (type === 'monitor') {
      const row = this.addEvent(t.conversation.id, taskId, type, now, text);
      if (t.monitor) {
        const iso = new Date(now).toISOString();
        const monitor: TaskMonitor = { ...t.monitor, lastCheckedAt: iso, lastSuccessAt: iso };
        delete monitor.failing;
        this.putTask({ ...t, dueCount: t.dueCount + 1, lastDueAt: iso, monitor });
      }
      return row;
    }
    const due = t.nextDueAt ?? new Date(now).toISOString();
    const row = this.addEvent(t.conversation.id, taskId, type, now);
    const next = nextDue(t.schedule, now);
    const upd: TaskRow = { ...t, dueCount: t.dueCount + 1, lastDueAt: due };
    if (next) upd.nextDueAt = new Date(next).toISOString();
    else {
      upd.status = 'done';
      upd.endedAt = new Date(now).toISOString();
      delete upd.nextDueAt;
    }
    this.putTask(upd);
    return row;
  }
  /** 最近一条助手消息所在的会话与时间（模拟「上次回复」的初始值） */
  lastAssistant(): { conversationId: string; at: string } | undefined {
    let best: { conversationId: string; at: string } | undefined;
    for (const c of this.convs.values())
      for (const m of c.msgs)
        if (
          m.role === 'assistant' &&
          !m.message.metadata?.failed &&
          !m.message.metadata?.aborted &&
          (!best || Date.parse(m.createdAt) > Date.parse(best.at))
        )
          best = { conversationId: c.id, at: m.createdAt };
    return best;
  }

  /* ---------- 读：和服务的接口一样 ---------- */
  private preview(m: MsgRow): ConversationRow['last'] {
    const event = m.message.metadata?.event?.type;
    const title = m.task?.title ?? m.workerTitle;
    // 和服务一样（server/views.ts 的 preview）：去掉首尾空白、按字数截短，换行留着（压成一行由面板做，洛璃的回复先去掉 Markdown 的符号再压）；
    // 事件只取正文的第一行，空白压成一个空格（监听事件第二行起是查到的数据、失败的原因，压成一行会接在第一句后面）
    const whole = textOf(m).trim();
    let text = event ? whole.split(/\r?\n/, 1)[0]!.replace(/\s+/g, ' ').trim() : whole;
    if (text.length > PREVIEW_CHARS) {
      // 不把一个代理对（表情等）截成两半
      const end = /[\uD800-\uDBFF]/.test(text[PREVIEW_CHARS - 1] ?? '')
        ? PREVIEW_CHARS - 1
        : PREVIEW_CHARS;
      text = text.slice(0, end);
    }
    const files = m.message.parts.filter((p) => p.type === 'file');
    if (!text && files.length) {
      const sticker =
        files.length === 1
          ? m.message.metadata?.stickers?.find((s) => s.url === files[0]!.url)
          : undefined;
      text = sticker ? (sticker.emoji ? `[贴纸 ${sticker.emoji}]` : '[贴纸]') : '[图片]';
    }
    return {
      seq: m.seq,
      createdAt: m.createdAt,
      role: m.role,
      ...(m.role === 'user' && m.message.metadata?.author && !event
        ? { author: m.message.metadata.author.name }
        : {}),
      ...(event ? { event } : {}),
      ...(event && title ? { title } : {}),
      text,
    };
  }
  rowOf(id: string): ConversationRow {
    const c = this.convs.get(id)!;
    const last = c.msgs.at(-1);
    const unread = c.msgs.filter((m) => m.seq > c.readSeq && this.countsUnread(c, m)).length;
    return {
      id: c.id,
      platform: c.platform,
      kind: c.kind,
      ...(c.title ? { title: c.title } : {}),
      ...(c.platformConversationId ? { platformConversationId: c.platformConversationId } : {}),
      createdAt: c.createdAt,
      lastAt: last?.createdAt ?? c.createdAt,
      ...(last ? { last: this.preview(last) } : {}),
      messages: c.msgs.length,
      segments: c.segs.length,
      unread,
      readSeq: c.readSeq,
      // 记忆的条数（ADR-0019）
      memories: this.memoryMock.count(id),
      ...this.avatarOfConv(c),
    };
  }
  /** 会话那一行的头像：群自己、私聊的对方（平台里的会话编号就是它的 id）；网页、CLI 没有 */
  private avatarOfConv(c: MockConv): { avatar?: string } {
    const src = c.platformConversationId
      ? this.avatarMap[c.platform]?.[c.platformConversationId]
      : undefined;
    return src ? { avatar: src } : {};
  }
  /** 一个对象的头像：推 avatar 事件，对得上某个会话的再推那个会话的整行（和真实的服务一样） */
  setAvatar(platform: string, id: string, src: string) {
    this.avatarMap = { ...this.avatarMap, [platform]: { ...this.avatarMap[platform], [id]: src } };
    this.fire(() => this.hooks!.avatar({ platform, id, src }));
    for (const c of this.convs.values())
      if (c.platform === platform && c.platformConversationId === id) this.pushRow(c.id);
  }
  /** GET /api/telegram/users */
  async telegramUsers(): Promise<TelegramUsersResponse> {
    await delay();
    const id = (title: string) => [...this.convs.values()].find((c) => c.title === title)?.id;
    const users = mockTelegramUsers(id);
    this.fetchLater(lateAvatars.users());
    return { users };
  }
  /** GET /api/telegram/groups */
  async telegramGroups(): Promise<TelegramGroupsResponse> {
    await delay();
    const convs = this.rows().flatMap((c) =>
      c.platform === 'telegram' && c.kind === 'group' && c.platformConversationId
        ? [{ id: c.id, chatId: c.platformConversationId, title: c.title, lastAt: c.lastAt }]
        : [],
    );
    const groups = mockTelegramGroups(convs);
    this.fetchLater(lateAvatars.groups());
    return { groups };
  }
  /** 名单给出去以后才取到的头像：过一会儿一个个推（已经推过的不再推） */
  private fetchLater(list: [string, string][]) {
    list.forEach(([id, src], i) => {
      if (this.avatarMap.telegram?.[id]) return;
      setTimeout(() => this.setAvatar('telegram', id, src), 600 + 300 * i);
    });
  }
  /** GET /api/avatars：只列有头像的 */
  async avatars(): Promise<AvatarsResponse> {
    await delay();
    return {
      avatars: Object.fromEntries(
        Object.entries(this.avatarMap).filter(([, m]) => Object.keys(m).length > 0),
      ),
    };
  }
  rows(): ConversationRow[] {
    return [...this.convs.keys()]
      .map((id) => this.rowOf(id))
      .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
  }
  todayNow(): TodaySummary {
    const t0 = startOfDay(Date.now());
    let replies = 0,
      failed = 0,
      input = 0,
      cache = 0,
      output = 0;
    // 各会话的回复数和 token：token 是全部调用的，只有 token、没有回复的会话也在里面
    const per = new Map<string, { replies: number } & TodaySummary['tokenHours'][number]>();
    // 每 5 分钟的回复数（288 段），按浏览器本地的钟面分（模拟里浏览器的时区就是「服务器」的时区）
    const slots = Array.from({ length: 288 }, () => 0);
    // token 按用途分（和服务一样：七种都给，加起来等于总数），回复的耗时只算正常完成的回复
    const zeroTokens = () => ({ inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
    const tokensByPurpose = {
      reply: zeroTokens(),
      summary: zeroTokens(),
      curate: zeroTokens(),
      caption: zeroTokens(),
      merge: zeroTokens(),
      worker: zeroTokens(),
      title: zeroTokens(),
    };
    // 每个钟点的 token：全部调用，按开始时刻的钟点分，加起来等于总数
    const tokenHours = Array.from({ length: 24 }, zeroTokens);
    const timing = {
      replies: 0,
      totalMs: 0,
      maxMs: 0,
      firstOutputReplies: 0,
      firstOutputTotalMs: 0,
    };
    let callsBeforeToday = 0;
    for (const c of this.calls) {
      if (Date.parse(c.started_at) < t0) {
        callsBeforeToday++;
        continue;
      }
      input += c.input_tokens || 0;
      cache += c.cache_read_tokens || 0;
      output += c.output_tokens || 0;
      const by =
        tokensByPurpose[
          c.purpose === 'summary' ||
          c.purpose === 'curate' ||
          c.purpose === 'caption' ||
          c.purpose === 'merge' ||
          c.purpose === 'worker' ||
          c.purpose === 'title'
            ? c.purpose
            : 'reply'
        ];
      const at = new Date(c.started_at);
      const own = per.get(c.conversation_id) ?? { replies: 0, ...zeroTokens() };
      per.set(c.conversation_id, own);
      for (const totals of [by, tokenHours[at.getHours()]!, own]) {
        totals.inputTokens += c.input_tokens || 0;
        totals.cacheReadTokens += c.cache_read_tokens || 0;
        totals.outputTokens += c.output_tokens || 0;
      }
      if (c.purpose !== 'reply') continue;
      if (c.outcome === 'completed') {
        replies++;
        own.replies++;
        const slot = at.getHours() * 12 + Math.floor(at.getMinutes() / 5);
        slots[slot] = (slots[slot] ?? 0) + 1;
        timing.replies++;
        timing.totalMs += c.duration_ms;
        timing.maxMs = Math.max(timing.maxMs, c.duration_ms);
        if (c.first_output_ms !== undefined) {
          timing.firstOutputReplies++;
          timing.firstOutputTotalMs += c.first_output_ms;
        }
      }
      if (c.outcome === 'failed') failed++;
    }
    const d = new Date(t0);
    const pad = (n: number) => String(n).padStart(2, '0');
    const actual: TodaySummary = {
      date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      since: d.toISOString(),
      replies,
      failedReplies: failed,
      inputTokens: input,
      cacheReadTokens: cache,
      outputTokens: output,
      tokensByPurpose,
      ...(replies ? { replyTiming: timing } : {}),
      conversations: [...per]
        .filter(([id, own]) => this.convs.has(id) && (own.replies || own.inputTokens))
        .map(([id, own]) => {
          const c = this.convs.get(id)!;
          return { id, title: c.title ?? defaultTitle(c.kind), ...own };
        })
        .sort((a, b) => b.replies - a.replies),
      slots,
      tokenHours,
      callsBeforeToday,
    };
    // 演示面板选了固定的数据档位（示例、无回复）时，每 5 分钟的回复数和每小时的 token 用档位的
    // （token 另造，总数和按用途的六项跟着改），「实际」原样
    const shown = applyTodayPreset(actual, devUi.get().today);
    if (!skewParam()) return shown;
    return skewToday(
      shown,
      this.rows()
        .slice(0, 2)
        .map((c) => c.id),
    );
  }

  async conversations() {
    await delay(40);
    return { conversations: this.rows() };
  }
  async conversation(id: string) {
    await delay();
    const c = this.convs.get(id);
    if (!c) throw new Error('没有这个会话');
    return { conversation: this.rowOf(id), segments: [...c.segs] };
  }
  async messages(id: string, { before, limit = 200 }: { before?: number; limit?: number }) {
    await delay();
    const c = this.convs.get(id);
    if (!c) throw new Error('没有这个会话');
    const pool = before === undefined ? c.msgs : c.msgs.filter((m) => m.seq < before);
    const messages = pool.slice(Math.max(0, pool.length - limit));
    return { messages, hasMore: pool.length > limit };
  }
  async markRead(id: string, seq: number) {
    await delay(60);
    const c = this.convs.get(id);
    if (!c) throw new Error('没有这个会话');
    const last = c.msgs.at(-1)?.seq ?? 0;
    c.readSeq = Math.max(c.readSeq, Math.min(seq, last));
    const row = this.rowOf(id);
    this.fire(() => this.hooks!.conversation(row));
    return row;
  }
  async logs(q: LogsQuery) {
    await delay(60);
    return queryLogs(q, () =>
      [...this.convs.entries()].map(([id, c]) => ({
        id,
        web: c.platform === 'web',
        replies: c.msgs
          .filter((m) => m.role === 'assistant')
          .map((m) => ({
            id: m.id,
            at: Date.parse(m.createdAt),
            failed: !!m.message.metadata?.failed,
          })),
      })),
    );
  }

  async today() {
    await delay(40);
    return this.todayNow();
  }
  async statsHistory() {
    await delay(120);
    const kind = historyParam();
    if (kind === 'fail') throw new ApiError('请求失败（HTTP 500）', 500);
    const history = mockHistory(this.todayNow(), this.rows(), kind);
    return skewParam() ? skewHistory(history) : history;
  }
  async tasks() {
    await delay(60);
    return { tasks: this.taskRows() };
  }
  async cancelTask(id: number) {
    await delay(300);
    const t = this.taskMap.get(id);
    if (!t) throw new ApiError('没有这个任务', 404);
    if (t.status !== 'active') throw new ApiError('任务已经结束了', 409);
    const row: TaskRow = { ...t, status: 'cancelled', endedAt: new Date().toISOString() };
    delete row.nextDueAt;
    this.putTask(row);
    return row;
  }

  /* ---------- worker（mock-worker-store.ts） ---------- */
  async worker(ref: string) {
    await delay(120);
    return mockWorkers.detail(ref);
  }
  async stopWorker(ref: string) {
    await delay(250);
    const d = mockWorkers.get(ref);
    if (!d) throw new ApiError('未找到此 worker', 404);
    if (d.status !== 'running' && d.status !== 'background')
      throw new ApiError('此 worker 已结束', 409);
    const background = d.status === 'background';
    mockWorkers.finish(d, 'aborted');
    // 在后台做的被中止了：会话里写一条事件，同真实的服务
    if (background && this.has(d.conversationId))
      this.addMsg(d.conversationId, {
        role: 'user',
        parts: [
          {
            type: 'text',
            text: `以下 worker 已在面板上被中止，不会有结论。\n\nworker ${d.ref}\n工作说明：${d.instructions}`,
          },
        ],
        images: {},
        event: { type: 'worker-stopped' },
      });
    // 中止那一刻、收尾完各推一次
    setTimeout(() => mockWorkers.push(d), 400);
    return rowOf(d);
  }

  /* ---------- 点开看详情（mock-detail.ts） ---------- */
  readonly detailMock = new MockDetail({
    convs: () => this.convs.values(),
    conv: (id) => this.convs.get(id),
  });
  imageDetail(name: string): Promise<ImageDetail> {
    return this.detailMock.imageDetail(name);
  }
  person(convId: string, personId: string): Promise<PersonCard> {
    return this.detailMock.person(convId, personId);
  }
  personByUsername(convId: string, username: string): Promise<PersonCard> {
    return this.detailMock.personByUsername(convId, username);
  }
  groupCard(convId: string): Promise<GroupCard> {
    return this.detailMock.groupCard(convId);
  }

  /* ---------- 设置（mock-settings.ts） ---------- */
  readonly settingsMock = new MockSettings();
  settings(): Promise<SettingsResponse> {
    return this.settingsMock.read();
  }
  patchSettings(values: Record<string, SettingValue | null>): Promise<SettingsPatchResponse> {
    return this.settingsMock.patch(values, (ev) => this.fire(() => this.hooks!.settings(ev)));
  }
  readonly modelSources = this.settingsMock.sourcesApi((ev) =>
    this.fire(() => this.hooks!.settings(ev)),
  );
  /** 演示：第一个模型来源连不上、暂停一阵；返回换来源的那一句（只有一个来源时没有） */
  pauseFirstSource() {
    return this.settingsMock.models.pauseFirst((ev) =>
      this.fire(() => this.hooks!.modelSources(ev)),
    );
  }
  probeSettings(req: SettingsProbeRequest): Promise<SettingsProbeResponse> {
    return this.settingsMock.probe(req);
  }
  historyStatus(): Promise<HistoryStatusResponse> {
    return this.settingsMock.historyStatus();
  }
  testHistory(values: Record<string, SettingValue | null>): Promise<EmbeddingTestResponse> {
    return this.settingsMock.testHistory(values);
  }
  /** 演示的设置里没有留着的设置：任何一处都是「没有这一处」 */
  async deleteKept(): Promise<SettingsKeptDeleteResponse> {
    throw new ApiError('未找到这项保留的设置', 404);
  }
  /** 演示：另一个标签页把模型改成了别的 */
  externalModel() {
    this.settingsMock.externalModel('demo-chat-other', (ev) =>
      this.fire(() => this.hooks!.settings(ev)),
    );
  }

  /* ---------- 提示词（mock-prompts.ts） ---------- */
  readonly promptsMock = new MockPrompts();
  prompts(): Promise<PromptsResponse> {
    return this.promptsMock.read();
  }
  savePrompt(id: string, text: string): Promise<PromptItem> {
    return this.promptsMock.save(id, text, (item) => this.fire(() => this.hooks!.prompts(item)));
  }
  restorePrompt(id: string): Promise<PromptItem> {
    return this.promptsMock.restore(id, (item) => this.fire(() => this.hooks!.prompts(item)));
  }

  /* ---------- 记忆（mock-memory.ts） ---------- */
  readonly memoryMock = new MockMemory(
    (id) => this.convs.has(id),
    (conversationId, count) =>
      this.fire(() => {
        this.hooks!.memory({ conversationId, count });
        // 真的服务也会推这个会话的更新（行上带记忆的条数），右栏标签上的「记忆 N」靠它变
        if (this.convs.has(conversationId)) this.hooks!.conversation(this.rowOf(conversationId));
      }),
    {
      start: (ev) => this.fire(() => this.hooks!.mergeStart(ev)),
      end: (ev) => this.fire(() => this.hooks!.mergeEnd(ev)),
    },
  );
  memories(convId: string): Promise<MemoriesResponse> {
    return this.memoryMock.memories(convId);
  }
  addMemory(convId: string, content: string): Promise<{ memory: Memory }> {
    return this.memoryMock.add(convId, content);
  }
  updateMemory(convId: string, ref: string, content: string): Promise<{ memory: Memory }> {
    return this.memoryMock.update(convId, ref, content);
  }
  deleteMemory(convId: string, ref: string): Promise<MemoryDeleteResponse> {
    return this.memoryMock.delete(convId, ref);
  }
  clearMemories(convId: string): Promise<MemoryClearResponse> {
    return this.memoryMock.clear(convId);
  }
  undoMemories(convId: string, undo: string): Promise<MemoryUndoResponse> {
    return this.memoryMock.undo(convId, undo);
  }
  mergeMemories(convId: string): Promise<MemoryMergeStartResponse> {
    return this.memoryMock.merge(convId);
  }
  restoreMemory(convId: string, backupId: number): Promise<{ memory: Memory }> {
    return this.memoryMock.restore(convId, backupId);
  }
}

export const mockServer = new MockServer();
